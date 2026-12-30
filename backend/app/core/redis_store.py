from __future__ import annotations

import asyncio
import json
import time
from typing import Any, AsyncIterator

import redis.asyncio as aioredis
import structlog

logger = structlog.get_logger(__name__)


class RedisStore:
    """
    Distributed state store for device presence, atomic single-use pairing invitations,
    rate limiting, and cross-instance WebSocket signaling Pub/Sub.
    """

    def __init__(self, redis_client: aioredis.Redis | None = None) -> None:
        self._redis = redis_client
        self._mem_kv: dict[str, tuple[str, float]] = {}
        self._mem_presence: dict[str, tuple[dict[str, Any], float]] = {}
        self._mem_ratelimit: dict[str, list[float]] = {}
        self._mem_channels: dict[str, set[asyncio.Queue[str]]] = {}
        self._mem_rooms: dict[str, dict[str, dict[str, Any]]] = {}
        self._lock = asyncio.Lock()

    @classmethod
    async def from_url(cls, url: str) -> RedisStore:
        client = aioredis.from_url(url, decode_responses=True)
        try:
            await client.ping()
            logger.info("redis.connected")
            return cls(client)
        except Exception as exc:
            logger.warning("redis.fallback_in_memory", reason=str(exc))
            await client.aclose()
            return cls(None)

    async def close(self) -> None:
        if self._redis is not None:
            await self._redis.aclose()

    # ------------------------------------------------------------------
    # Single-use pairing invitations (anti-replay)
    # ------------------------------------------------------------------
    async def store_pairing_code(
        self, code: str, payload: dict[str, Any], ttl_seconds: int
    ) -> None:
        key = f"pairing:code:{code}"
        raw = json.dumps(payload)
        if self._redis is not None:
            await self._redis.set(key, raw, ex=ttl_seconds)
            return
        async with self._lock:
            self._mem_kv[key] = (raw, time.monotonic() + ttl_seconds)

    async def consume_pairing_code(self, code: str) -> dict[str, Any] | None:
        key = f"pairing:code:{code}"
        if self._redis is not None:
            raw = await self._redis.getdel(key)
            return json.loads(raw) if raw else None
        async with self._lock:
            entry = self._mem_kv.pop(key, None)
            if entry is None:
                return None
            raw, expires_at = entry
            if time.monotonic() > expires_at:
                return None
            return json.loads(raw)

    async def store_qr_token(
        self, token_hash: str, payload: dict[str, Any], ttl_seconds: int
    ) -> None:
        key = f"pairing:qr:{token_hash}"
        raw = json.dumps(payload)
        if self._redis is not None:
            await self._redis.set(key, raw, ex=ttl_seconds)
            return
        async with self._lock:
            self._mem_kv[key] = (raw, time.monotonic() + ttl_seconds)

    async def consume_qr_token(self, token_hash: str) -> dict[str, Any] | None:
        key = f"pairing:qr:{token_hash}"
        if self._redis is not None:
            raw = await self._redis.getdel(key)
            return json.loads(raw) if raw else None
        async with self._lock:
            entry = self._mem_kv.pop(key, None)
            if entry is None:
                return None
            raw, expires_at = entry
            if time.monotonic() > expires_at:
                return None
            return json.loads(raw)

    # ------------------------------------------------------------------
    # Distributed Device Presence
    # ------------------------------------------------------------------
    async def set_device_online(
        self,
        device_id: str,
        user_id: str,
        instance_id: str,
        ttl_seconds: int = 90,
    ) -> None:
        key = f"presence:device:{device_id}"
        data = {
            "device_id": device_id,
            "user_id": user_id,
            "instance_id": instance_id,
            "online": True,
            "updated_at": time.time(),
        }
        if self._redis is not None:
            await self._redis.set(key, json.dumps(data), ex=ttl_seconds)
            return
        async with self._lock:
            self._mem_presence[key] = (data, time.monotonic() + ttl_seconds)

    async def set_device_offline(self, device_id: str) -> None:
        key = f"presence:device:{device_id}"
        if self._redis is not None:
            await self._redis.delete(key)
            return
        async with self._lock:
            self._mem_presence.pop(key, None)

    async def is_device_online(self, device_id: str) -> bool:
        key = f"presence:device:{device_id}"
        if self._redis is not None:
            return bool(await self._redis.exists(key))
        async with self._lock:
            entry = self._mem_presence.get(key)
            if not entry:
                return False
            _, expires_at = entry
            if time.monotonic() > expires_at:
                self._mem_presence.pop(key, None)
                return False
            return True

    # ------------------------------------------------------------------
    # Sliding-window rate limiting
    # ------------------------------------------------------------------
    async def check_rate_limit(
        self, scope: str, identifier: str, limit: int, window_seconds: int = 60
    ) -> bool:
        key = f"ratelimit:{scope}:{identifier}"
        now = time.time()
        cutoff = now - window_seconds

        if self._redis is not None:
            pipe = self._redis.pipeline()
            pipe.zremrangebyscore(key, 0, cutoff)
            pipe.zadd(key, {f"{now}:{time.monotonic_ns()}": now})
            pipe.zcard(key)
            pipe.expire(key, window_seconds)
            _, _, count, _ = await pipe.execute()
            return int(count) <= limit

        async with self._lock:
            timestamps = [ts for ts in self._mem_ratelimit.get(key, []) if ts > cutoff]
            timestamps.append(now)
            self._mem_ratelimit[key] = timestamps
            return len(timestamps) <= limit

    # ------------------------------------------------------------------
    # Cross-instance Signaling Pub/Sub
    # ------------------------------------------------------------------
    async def publish_device_signal(self, target_device_id: str, message: dict[str, Any]) -> None:
        channel = f"signal:device:{target_device_id}"
        raw = json.dumps(message)
        if self._redis is not None:
            await self._redis.publish(channel, raw)
            return
        async with self._lock:
            queues = list(self._mem_channels.get(channel, set()))
        for q in queues:
            await q.put(raw)

    async def subscribe_device_signal(self, device_id: str) -> AsyncIterator[dict[str, Any]]:
        channel = f"signal:device:{device_id}"
        if self._redis is not None:
            pubsub = self._redis.pubsub()
            await pubsub.subscribe(channel)
            try:
                async for item in pubsub.listen():
                    if item["type"] == "message":
                        yield json.loads(item["data"])
            finally:
                await pubsub.unsubscribe(channel)
                await pubsub.aclose()
            return

        queue: asyncio.Queue[str] = asyncio.Queue()
        async with self._lock:
            self._mem_channels.setdefault(channel, set()).add(queue)
        try:
            while True:
                raw = await queue.get()
                yield json.loads(raw)
        finally:
            async with self._lock:
                subs = self._mem_channels.get(channel)
                if subs:
                    subs.discard(queue)
                    if not subs:
                        self._mem_channels.pop(channel, None)

    # ------------------------------------------------------------------
    # Same-Wi-Fi / LAN Room Discovery
    # ------------------------------------------------------------------
    async def join_network_room(
        self, room: str, device_info: dict[str, Any]
    ) -> list[dict[str, Any]]:
        device_id = str(device_info["deviceId"])
        if self._redis is not None:
            key = f"room:members:{room}"
            await self._redis.hset(key, device_id, json.dumps(device_info))
            await self._redis.expire(key, 3600)
            raw_map = await self._redis.hgetall(key)
            return [json.loads(v) for v in raw_map.values()]

        async with self._lock:
            members = self._mem_rooms.setdefault(room, {})
            members[device_id] = device_info
            return list(members.values())

    async def leave_network_room(self, room: str, device_id: str) -> list[dict[str, Any]]:
        if self._redis is not None:
            key = f"room:members:{room}"
            await self._redis.hdel(key, device_id)
            raw_map = await self._redis.hgetall(key)
            return [json.loads(v) for v in raw_map.values()]

        async with self._lock:
            members = self._mem_rooms.get(room)
            if not members:
                return []
            members.pop(device_id, None)
            return list(members.values())
