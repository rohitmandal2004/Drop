from __future__ import annotations

import asyncio
import contextlib
import ipaddress
import json
import re
import socket
import time
import uuid
from functools import lru_cache
from typing import Any

import structlog
from fastapi import APIRouter, HTTPException, Query, WebSocket, WebSocketDisconnect, status

from app.core.config import get_settings
from app.core.repository import utc_iso
from app.core.security import extract_ws_client_ip, verify_supabase_jwt

logger = structlog.get_logger(__name__)
signaling_router = APIRouter(tags=["signaling"])

INSTANCE_ID = str(uuid.uuid4())
MAX_WS_MESSAGE_BYTES = 512 * 1024
WS_RATE_LIMIT_MAX_MSGS = 120
WS_RELAY_RATE_LIMIT_MAX_MSGS = 4000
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


@lru_cache(maxsize=1)
def _get_host_lan_room() -> str | None:
    """Best-effort local /24 LAN room so localhost dev pairs with LAN Wi-Fi phones."""
    try:
        with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as s:
            s.connect(("8.8.8.8", 80))
            local_ip = s.getsockname()[0]
        ip = ipaddress.ip_address(local_ip)
        if isinstance(ip, ipaddress.IPv4Address) and ip.is_private and not ip.is_loopback:
            octets = local_ip.split(".")
            return f"lan:{'.'.join(octets[:3])}"
    except Exception:
        pass
    return None


def _compute_network_rooms(websocket: WebSocket) -> list[str]:
    raw_host = extract_ws_client_ip(websocket)
    if raw_host == "unknown":
        return ["local"]
    try:
        ip = ipaddress.ip_address(raw_host)
        if isinstance(ip, ipaddress.IPv6Address) and ip.ipv4_mapped is not None:
            ip = ip.ipv4_mapped
            raw_host = str(ip)

        if ip.is_loopback:
            rooms = ["local"]
            host_lan = _get_host_lan_room()
            if host_lan:
                rooms.append(host_lan)
            return rooms
        if isinstance(ip, ipaddress.IPv4Address) and ip.is_private:
            octets = raw_host.split(".")
            return [f"lan:{'.'.join(octets[:3])}"]
        if isinstance(ip, ipaddress.IPv6Address):
            prefix = ipaddress.IPv6Network(f"{ip}/64", strict=False).network_address.compressed
            return [f"net6:{prefix}"]
        return [f"net:{raw_host}"]
    except ValueError:
        return ["local"]


def _compute_network_room(websocket: WebSocket) -> str:
    return _compute_network_rooms(websocket)[0]


PUBLIC_ROOM_RE = re.compile(r"^[A-Z0-9_-]{3,16}$")
PAIR_KEY_RE = re.compile(r"^[A-Za-z0-9_-]{16,96}$")
MAX_PAIR_ROOMS_PER_DEVICE = 20


def _validate_public_room_code(raw_code: str) -> str | None:
    cleaned = raw_code.strip().upper().replace(" ", "")
    if not PUBLIC_ROOM_RE.match(cleaned):
        return None
    return f"pub:{cleaned}"


def _validate_pair_key(raw_key: str) -> str | None:
    cleaned = raw_key.strip()
    if not PAIR_KEY_RE.match(cleaned):
        return None
    return f"pair:{cleaned}"


def _validate_public_ipv4_hint(raw_ip: str) -> str | None:
    try:
        ip = ipaddress.ip_address(raw_ip.strip())
        if (
            isinstance(ip, ipaddress.IPv4Address)
            and not ip.is_private
            and not ip.is_loopback
            and not ip.is_link_local
            and not ip.is_multicast
            and not ip.is_reserved
        ):
            return f"net:{ip}"
    except ValueError:
        return None
    return None


async def _broadcast_nearby(redis_store: Any, members: list[dict[str, Any]]) -> None:
    if not members:
        return
    now_iso = utc_iso()

    async def send_to_recipient(recipient: dict[str, Any]) -> None:
        rid = str(recipient["deviceId"])
        others = await redis_store.get_device_nearby_members(rid, members)
        await redis_store.publish_device_signal(
            rid,
            {
                "type": "nearby_devices",
                "messageId": str(uuid.uuid4()),
                "timestamp": now_iso,
                "payload": {"devices": others},
            },
        )

    await asyncio.gather(
        *(send_to_recipient(recipient) for recipient in members),
        return_exceptions=True,
    )


async def _relay_to_peer(
    websocket: WebSocket,
    device_id: str,
    user_id: str,
    rooms: list[str],
    room_member_info: dict[str, Any],
    msg: dict[str, Any],
) -> None:
    msg_type = msg.get("type")
    repo = websocket.app.state.repo
    redis_store = websocket.app.state.redis

    if msg_type == "heartbeat":
        await asyncio.gather(
            redis_store.set_device_online(device_id, user_id, INSTANCE_ID, ttl_seconds=90),
            *(redis_store.touch_network_room(r, room_member_info) for r in rooms),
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

    if msg_type == "presence_ping":
        await redis_store.set_device_online(device_id, user_id, INSTANCE_ID, ttl_seconds=90)
        room_lists = await asyncio.gather(
            *(redis_store.join_network_room(r, room_member_info) for r in rooms)
        )
        seen: set[str] = set()
        merged_recipients: list[dict[str, Any]] = []
        for members in room_lists:
            for m in members:
                mid = str(m["deviceId"])
                if mid not in seen:
                    seen.add(mid)
                    merged_recipients.append(m)
        await _broadcast_nearby(redis_store, merged_recipients)
        return

    if msg_type == "room_hint":
        payload = msg.get("payload") or {}
        hint_raw = str(payload.get("publicIpv4") or "")
        hint_room = _validate_public_ipv4_hint(hint_raw)
        if hint_room and hint_room not in rooms:
            rooms.append(hint_room)
            members = await redis_store.join_network_room(hint_room, room_member_info)
            await _broadcast_nearby(redis_store, members)
        return

    if msg_type == "join_public_room":
        payload = msg.get("payload") or {}
        pub_room = _validate_public_room_code(str(payload.get("roomCode") or ""))
        if not pub_room:
            return
        # Leave any previous public room so each device belongs to one active public room at a time
        prev_pub_rooms = [r for r in rooms if r.startswith("pub:") and r != pub_room]
        for old_r in prev_pub_rooms:
            rooms.remove(old_r)
            remaining = await redis_store.leave_network_room(old_r, device_id)
            await _broadcast_nearby(redis_store, remaining)
        if pub_room not in rooms:
            rooms.append(pub_room)
        members = await redis_store.join_network_room(pub_room, room_member_info)
        await _broadcast_nearby(redis_store, members)
        return

    if msg_type == "leave_public_room":
        payload = msg.get("payload") or {}
        raw_code = str(payload.get("roomCode") or "")
        target_pub = _validate_public_room_code(raw_code) if raw_code else None
        to_leave = [
            r
            for r in rooms
            if r.startswith("pub:") and (target_pub is None or r == target_pub)
        ]
        for old_r in to_leave:
            rooms.remove(old_r)
            remaining = await redis_store.leave_network_room(old_r, device_id)
            await _broadcast_nearby(redis_store, remaining)
        # Refresh the leaving device's own nearby list immediately
        await _broadcast_nearby(redis_store, [room_member_info])
        return

    if msg_type == "join_pair_rooms":
        payload = msg.get("payload") or {}
        raw_keys = payload.get("pairKeys")
        if not isinstance(raw_keys, list):
            return
        joined_any: list[dict[str, Any]] = []
        seen_ids: set[str] = set()
        current_pair_count = sum(1 for r in rooms if r.startswith("pair:"))
        for item in raw_keys[:MAX_PAIR_ROOMS_PER_DEVICE]:
            pair_room = _validate_pair_key(str(item or ""))
            if not pair_room:
                continue
            if pair_room not in rooms:
                if current_pair_count >= MAX_PAIR_ROOMS_PER_DEVICE:
                    break
                rooms.append(pair_room)
                current_pair_count += 1
            members = await redis_store.join_network_room(pair_room, room_member_info)
            for m in members:
                mid = str(m["deviceId"])
                if mid not in seen_ids:
                    seen_ids.add(mid)
                    joined_any.append(m)
        if joined_any:
            await _broadcast_nearby(redis_store, joined_any)
        return

    if msg_type == "device_rename":
        payload = msg.get("payload") or {}
        new_name = str(payload.get("name") or "").strip()[:100]
        if new_name:
            room_member_info["name"] = new_name
            dev = await repo.get_device(device_id)
            if dev:
                await repo.register_device(
                    user_id,
                    {
                        "device_name": new_name,
                        "platform": dev["platform"],
                        "device_fingerprint": dev["device_fingerprint"],
                        "app_version": dev.get("app_version"),
                        "public_key_jwk": dev.get("public_key_jwk"),
                    },
                )
            room_lists = await asyncio.gather(
                *(redis_store.join_network_room(r, room_member_info) for r in rooms)
            )
            seen_Broadcast: set[str] = set()
            merged_recipients: list[dict[str, Any]] = []
            for members in room_lists:
                for m in members:
                    mid = str(m["deviceId"])
                    if mid not in seen_Broadcast:
                        seen_Broadcast.add(mid)
                        merged_recipients.append(m)
            await _broadcast_nearby(redis_store, merged_recipients)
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
    conn_id = str(uuid.uuid4())
    active_conns: dict[str, tuple[str, WebSocket]] = (
        getattr(websocket.app.state, "active_device_conns", None) or {}
    )
    websocket.app.state.active_device_conns = active_conns
    prev = active_conns.get(device_id)
    active_conns[device_id] = (conn_id, websocket)
    if prev is not None:
        _, prev_ws = prev
        with contextlib.suppress(Exception):
            await prev_ws.close(code=4000, reason="superseded")
    websocket.app.state.active_ws_connections = (
        getattr(websocket.app.state, "active_ws_connections", 0) + 1
    )

    await redis_store.set_device_online(device_id, user.user_id, INSTANCE_ID, ttl_seconds=90)
    rooms = _compute_network_rooms(websocket)
    room_member_info = {
        "deviceId": device_id,
        "name": device["device_name"],
        "platform": device["platform"],
        "online": True,
    }
    logger.info("ws.connected", user_id=user.user_id, device_id=device_id, rooms=rooms)

    ready_event = asyncio.Event()

    async def forward_outbound() -> None:
        try:
            async for payload in redis_store.subscribe_device_signal(device_id, on_ready=ready_event):
                await asyncio.wait_for(
                    websocket.send_json(payload),
                    timeout=WS_SEND_TIMEOUT_SEC,
                )
        except (asyncio.TimeoutError, WebSocketDisconnect, RuntimeError):
            pass

    outbound_task = asyncio.create_task(forward_outbound())
    await asyncio.wait_for(ready_event.wait(), timeout=2.0)

    room_lists = await asyncio.gather(
        *(redis_store.join_network_room(r, room_member_info) for r in rooms)
    )
    seen: set[str] = set()
    initial_members: list[dict[str, Any]] = []
    for members in room_lists:
        for m in members:
            mid = str(m["deviceId"])
            if mid not in seen:
                seen.add(mid)
                initial_members.append(m)
    await _broadcast_nearby(redis_store, initial_members)

    msg_timestamps: list[float] = []
    relay_timestamps: list[float] = []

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
                                "message": "Signaling payload exceeds 512 KiB limit",
                            },
                        }
                    ),
                    timeout=WS_SEND_TIMEOUT_SEC,
                )
                continue

            try:
                incoming = json.loads(raw_text)
            except json.JSONDecodeError:
                continue

            if not isinstance(incoming, dict):
                continue

            now = time.monotonic()
            cutoff = now - WS_RATE_LIMIT_WINDOW_SEC
            if incoming.get("type") == "transfer_control":
                relay_timestamps = [ts for ts in relay_timestamps if ts > cutoff]
                if len(relay_timestamps) >= WS_RELAY_RATE_LIMIT_MAX_MSGS:
                    await asyncio.wait_for(
                        websocket.send_json(
                            {
                                "type": "error",
                                "messageId": str(uuid.uuid4()),
                                "timestamp": utc_iso(),
                                "payload": {
                                    "code": "RATE_LIMITED",
                                    "message": "Transfer relay burst limit exceeded; slow down",
                                },
                            }
                        ),
                        timeout=WS_SEND_TIMEOUT_SEC,
                    )
                    continue
                relay_timestamps.append(now)
            else:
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

            await _relay_to_peer(
                websocket,
                device_id,
                user.user_id,
                rooms,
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
        current = active_conns.get(device_id)
        if current is not None and current[0] == conn_id:
            active_conns.pop(device_id, None)
            remaining_lists = await asyncio.gather(
                *(redis_store.leave_network_room(r, device_id) for r in rooms)
            )
            for remaining in remaining_lists:
                await _broadcast_nearby(redis_store, remaining)
            await redis_store.set_device_offline(device_id)
