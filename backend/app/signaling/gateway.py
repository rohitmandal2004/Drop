from __future__ import annotations

import asyncio
import contextlib
import ipaddress
import json
import time
import uuid
from typing import Any

import structlog
from fastapi import APIRouter, HTTPException, Query, WebSocket, WebSocketDisconnect, status

from app.core.config import get_settings
from app.core.repository import utc_iso
from app.core.security import extract_ws_client_ip, verify_supabase_jwt

logger = structlog.get_logger(__name__)
signaling_router = APIRouter(tags=["signaling"])

INSTANCE_ID = str(uuid.uuid4())
MAX_WS_MESSAGE_BYTES = 64 * 1024
WS_RATE_LIMIT_MAX_MSGS = 120
WS_RATE_LIMIT_WINDOW_SEC = 10.0
WS_SEND_TIMEOUT_SEC = 5.0

ALLOWED_RELAY_TYPES = {
    "sdp_offer",
    "sdp_answer",
    "ice_candidate",
    "transfer_control",
    "pairing_request",
    "pairing_approved",
    "pairing_rejected",
}


def _compute_network_room(websocket: WebSocket) -> str:
    raw_host = extract_ws_client_ip(websocket)
    if raw_host == "unknown":
        return "local"
    try:
        ip = ipaddress.ip_address(raw_host)
        if ip.is_loopback:
            return "local"
        if isinstance(ip, ipaddress.IPv4Address) and ip.is_private:
            octets = raw_host.split(".")
            return f"lan:{'.'.join(octets[:3])}"
        return f"net:{raw_host}"
    except ValueError:
        return "local"


async def _broadcast_nearby(redis_store: Any, members: list[dict[str, Any]]) -> None:
    if not members:
        return
    now_iso = utc_iso()
    tasks = []
    for recipient in members:
        rid = str(recipient["deviceId"])
        others = [m for m in members if str(m["deviceId"]) != rid]
        tasks.append(
            redis_store.publish_device_signal(
                rid,
                {
                    "type": "nearby_devices",
                    "messageId": str(uuid.uuid4()),
                    "timestamp": now_iso,
                    "payload": {"devices": others},
                },
            )
        )
    await asyncio.gather(*tasks, return_exceptions=True)


async def _relay_to_peer(
    websocket: WebSocket,
    device_id: str,
    user_id: str,
    room: str,
    room_member_info: dict[str, Any],
    msg: dict[str, Any],
) -> None:
    msg_type = msg.get("type")
    repo = websocket.app.state.repo
    redis_store = websocket.app.state.redis

    if msg_type == "heartbeat":
        await asyncio.gather(
            redis_store.set_device_online(device_id, user_id, INSTANCE_ID, ttl_seconds=90),
            redis_store.touch_network_room(room, room_member_info),
        )
        await asyncio.wait_for(
            websocket.send_json(
                {
                    "type": "heartbeat_ack",
                    "messageId": str(uuid.uuid4()),
                    "timestamp": utc_iso(),
                    "payload": {"deviceId": device_id},
                }
            ),
            timeout=WS_SEND_TIMEOUT_SEC,
        )
        return

    if msg_type not in ALLOWED_RELAY_TYPES:
        await asyncio.wait_for(
            websocket.send_json(
                {
                    "type": "error",
                    "messageId": str(uuid.uuid4()),
                    "timestamp": utc_iso(),
                    "payload": {
                        "code": "UNSUPPORTED_SIGNAL",
                        "message": f"Unsupported type: {msg_type}",
                    },
                }
            ),
            timeout=WS_SEND_TIMEOUT_SEC,
        )
        return

    session_id = msg.get("sessionId")
    target_device_id = msg.get("targetDeviceId")
    if not session_id or not target_device_id:
        await asyncio.wait_for(
            websocket.send_json(
                {
                    "type": "error",
                    "messageId": str(uuid.uuid4()),
                    "timestamp": utc_iso(),
                    "payload": {
                        "code": "MISSING_ROUTING_FIELDS",
                        "message": "sessionId and targetDeviceId are required",
                    },
                }
            ),
            timeout=WS_SEND_TIMEOUT_SEC,
        )
        return

    session = await repo.get_session(str(session_id))
    if not session:
        await asyncio.wait_for(
            websocket.send_json(
                {
                    "type": "error",
                    "messageId": str(uuid.uuid4()),
                    "timestamp": utc_iso(),
                    "payload": {"code": "SESSION_NOT_FOUND", "message": "Invalid session"},
                }
            ),
            timeout=WS_SEND_TIMEOUT_SEC,
        )
        return

    participants = {session.get("creator_device_id"), session.get("peer_device_id")}
    if device_id not in participants or target_device_id not in participants:
        await asyncio.wait_for(
            websocket.send_json(
                {
                    "type": "error",
                    "messageId": str(uuid.uuid4()),
                    "timestamp": utc_iso(),
                    "payload": {
                        "code": "SESSION_MEMBERSHIP_DENIED",
                        "message": "Devices are not authorized members of this session",
                    },
                }
            ),
            timeout=WS_SEND_TIMEOUT_SEC,
        )
        return

    if msg_type in ("sdp_offer", "sdp_answer", "ice_candidate", "transfer_control"):
        if session.get("status") != "paired":
            await asyncio.wait_for(
                websocket.send_json(
                    {
                        "type": "error",
                        "messageId": str(uuid.uuid4()),
                        "timestamp": utc_iso(),
                        "payload": {
                            "code": "SESSION_NOT_PAIRED",
                            "message": "Receiver approval is required before WebRTC exchange",
                        },
                    }
                ),
                timeout=WS_SEND_TIMEOUT_SEC,
            )
            return

    forwarded = {
        "type": msg_type,
        "sessionId": session_id,
        "fromDeviceId": device_id,
        "targetDeviceId": target_device_id,
        "messageId": msg.get("messageId") or str(uuid.uuid4()),
        "timestamp": utc_iso(),
        "payload": msg.get("payload") or {},
    }
    await redis_store.publish_device_signal(str(target_device_id), forwarded)


@signaling_router.websocket("/ws/signaling")
async def signaling_endpoint(
    websocket: WebSocket,
    token: str = Query(...),
    device_id: str = Query(...),
) -> None:
    settings = get_settings()
    try:
        user = verify_supabase_jwt(token, settings)
    except HTTPException:
        await websocket.close(code=status.WS_1008_POLICY_VIOLATION, reason="Unauthorized")
        return

    repo = websocket.app.state.repo
    redis_store = websocket.app.state.redis

    device = await repo.get_device(device_id)
    if not device or device["user_id"] != user.user_id:
        await websocket.close(code=status.WS_1008_POLICY_VIOLATION, reason="Invalid device")
        return

    await websocket.accept()
    websocket.app.state.active_ws_connections = (
        getattr(websocket.app.state, "active_ws_connections", 0) + 1
    )

    await redis_store.set_device_online(device_id, user.user_id, INSTANCE_ID, ttl_seconds=90)
    room = _compute_network_room(websocket)
    room_member_info = {
        "deviceId": device_id,
        "name": device["device_name"],
        "platform": device["platform"],
        "online": True,
    }
    logger.info("ws.connected", user_id=user.user_id, device_id=device_id, room=room)

    async def forward_outbound() -> None:
        try:
            async for payload in redis_store.subscribe_device_signal(device_id):
                await asyncio.wait_for(
                    websocket.send_json(payload),
                    timeout=WS_SEND_TIMEOUT_SEC,
                )
        except (asyncio.TimeoutError, WebSocketDisconnect, RuntimeError):
            pass

    outbound_task = asyncio.create_task(forward_outbound())
    # Give subscription task a tick to attach before room broadcast
    await asyncio.sleep(0.02)
    members = await redis_store.join_network_room(room, room_member_info)
    await _broadcast_nearby(redis_store, members)

    msg_timestamps: list[float] = []

    try:
        while True:
            raw_text = await websocket.receive_text()
            if len(raw_text.encode("utf-8")) > MAX_WS_MESSAGE_BYTES:
                await asyncio.wait_for(
                    websocket.send_json(
                        {
                            "type": "error",
                            "messageId": str(uuid.uuid4()),
                            "timestamp": utc_iso(),
                            "payload": {
                                "code": "FRAME_TOO_LARGE",
                                "message": "Signaling payload exceeds 64 KiB limit",
                            },
                        }
                    ),
                    timeout=WS_SEND_TIMEOUT_SEC,
                )
                continue

            now = time.monotonic()
            cutoff = now - WS_RATE_LIMIT_WINDOW_SEC
            msg_timestamps = [ts for ts in msg_timestamps if ts > cutoff]
            if len(msg_timestamps) >= WS_RATE_LIMIT_MAX_MSGS:
                await asyncio.wait_for(
                    websocket.send_json(
                        {
                            "type": "error",
                            "messageId": str(uuid.uuid4()),
                            "timestamp": utc_iso(),
                            "payload": {
                                "code": "RATE_LIMITED",
                                "message": "Too many signaling messages; slow down",
                            },
                        }
                    ),
                    timeout=WS_SEND_TIMEOUT_SEC,
                )
                continue
            msg_timestamps.append(now)

            try:
                incoming = json.loads(raw_text)
            except json.JSONDecodeError:
                continue

            if isinstance(incoming, dict):
                await _relay_to_peer(
                    websocket,
                    device_id,
                    user.user_id,
                    room,
                    room_member_info,
                    incoming,
                )
    except (WebSocketDisconnect, asyncio.TimeoutError):
        logger.info("ws.disconnected", device_id=device_id)
    finally:
        websocket.app.state.active_ws_connections = max(
            0, getattr(websocket.app.state, "active_ws_connections", 1) - 1
        )
        outbound_task.cancel()
        with contextlib.suppress(asyncio.CancelledError):
            await outbound_task
        remaining = await redis_store.leave_network_room(room, device_id)
        await _broadcast_nearby(redis_store, remaining)
        await redis_store.set_device_offline(device_id)
