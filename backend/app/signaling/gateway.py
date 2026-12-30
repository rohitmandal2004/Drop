from __future__ import annotations

import asyncio
import contextlib
import ipaddress
import uuid
from typing import Any

import structlog
from fastapi import APIRouter, HTTPException, Query, WebSocket, WebSocketDisconnect, status

from app.core.config import get_settings
from app.core.repository import utc_iso
from app.core.security import verify_supabase_jwt

logger = structlog.get_logger(__name__)
signaling_router = APIRouter(tags=["signaling"])

INSTANCE_ID = str(uuid.uuid4())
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
    forwarded = websocket.headers.get("x-forwarded-for", "").split(",")[0].strip()
    raw_host = forwarded or (websocket.client.host if websocket.client else "127.0.0.1")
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
    for recipient in members:
        rid = str(recipient["deviceId"])
        others = [m for m in members if str(m["deviceId"]) != rid]
        await redis_store.publish_device_signal(
            rid,
            {
                "type": "nearby_devices",
                "messageId": str(uuid.uuid4()),
                "timestamp": utc_iso(),
                "payload": {"devices": others},
            },
        )


async def _relay_to_peer(
    websocket: WebSocket,
    device_id: str,
    user_id: str,
    msg: dict[str, Any],
) -> None:
    msg_type = msg.get("type")
    repo = websocket.app.state.repo
    redis_store = websocket.app.state.redis

    if msg_type == "heartbeat":
        await redis_store.set_device_online(device_id, user_id, INSTANCE_ID, ttl_seconds=90)
        await websocket.send_json(
            {
                "type": "heartbeat_ack",
                "messageId": str(uuid.uuid4()),
                "timestamp": utc_iso(),
                "payload": {"deviceId": device_id},
            }
        )
        return

    if msg_type not in ALLOWED_RELAY_TYPES:
        await websocket.send_json(
            {
                "type": "error",
                "messageId": str(uuid.uuid4()),
                "timestamp": utc_iso(),
                "payload": {"code": "UNSUPPORTED_SIGNAL", "message": f"Unsupported type: {msg_type}"},
            }
        )
        return

    session_id = msg.get("sessionId")
    target_device_id = msg.get("targetDeviceId")
    if not session_id or not target_device_id:
        await websocket.send_json(
            {
                "type": "error",
                "messageId": str(uuid.uuid4()),
                "timestamp": utc_iso(),
                "payload": {
                    "code": "MISSING_ROUTING_FIELDS",
                    "message": "sessionId and targetDeviceId are required",
                },
            }
        )
        return

    session = await repo.get_session(str(session_id))
    if not session:
        await websocket.send_json(
            {
                "type": "error",
                "messageId": str(uuid.uuid4()),
                "timestamp": utc_iso(),
                "payload": {"code": "SESSION_NOT_FOUND", "message": "Invalid session"},
            }
        )
        return

    participants = {session.get("creator_device_id"), session.get("peer_device_id")}
    if device_id not in participants or target_device_id not in participants:
        await websocket.send_json(
            {
                "type": "error",
                "messageId": str(uuid.uuid4()),
                "timestamp": utc_iso(),
                "payload": {
                    "code": "SESSION_MEMBERSHIP_DENIED",
                    "message": "Devices are not authorized members of this session",
                },
            }
        )
        return

    if msg_type in ("sdp_offer", "sdp_answer", "ice_candidate", "transfer_control"):
        if session.get("status") != "paired":
            await websocket.send_json(
                {
                    "type": "error",
                    "messageId": str(uuid.uuid4()),
                    "timestamp": utc_iso(),
                    "payload": {
                        "code": "SESSION_NOT_PAIRED",
                        "message": "Receiver approval is required before WebRTC exchange",
                    },
                }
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
    await redis_store.set_device_online(device_id, user.user_id, INSTANCE_ID, ttl_seconds=90)
    room = _compute_network_room(websocket)
    logger.info("ws.connected", user_id=user.user_id, device_id=device_id, room=room)

    async def forward_outbound() -> None:
        async for payload in redis_store.subscribe_device_signal(device_id):
            await websocket.send_json(payload)

    outbound_task = asyncio.create_task(forward_outbound())
    # Give subscription task a tick to attach before room broadcast
    await asyncio.sleep(0.02)
    members = await redis_store.join_network_room(
        room,
        {
            "deviceId": device_id,
            "name": device["device_name"],
            "platform": device["platform"],
            "online": True,
        },
    )
    await _broadcast_nearby(redis_store, members)

    try:
        while True:
            incoming = await websocket.receive_json()
            if isinstance(incoming, dict):
                await _relay_to_peer(websocket, device_id, user.user_id, incoming)
    except WebSocketDisconnect:
        logger.info("ws.disconnected", device_id=device_id)
    finally:
        outbound_task.cancel()
        with contextlib.suppress(asyncio.CancelledError):
            await outbound_task
        remaining = await redis_store.leave_network_room(room, device_id)
        await _broadcast_nearby(redis_store, remaining)
        await redis_store.set_device_offline(device_id)
