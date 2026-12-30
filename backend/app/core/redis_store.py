from __future__ import annotations

import asyncio
import contextlib
import json
import time
from typing import Any, AsyncIterator

import redis.asyncio as aioredis
import structlog

logger = structlog.get_logger(__name__)

SIGNAL_CHANNEL_PREFIX = "signal:device:"
MAX_SUBSCRIBER_QUEUE_SIZE = 1024
MAX_ROOM_MEMBERS_BROADCAST = 50
ROOM_MEMBER_STALE_SECONDS = 45.0
MAX_IN_MEMORY_RATELIMIT_KEYS = 5000


def _enqueue_bounded(queue: asyncio.Queue[str], raw: str) -> None:
    """Enqueue without blocking; drop oldest item if subscriber queue is saturated."""
    if queue.full():
        with contextlib.suppress(asyncio.QueueEmpty):
            queue.get_nowait()
    with contextlib.suppress(asyncio.QueueFull):
        queue.put_nowait(raw)


class RedisStore:
    """
    Distributed state store for device presence, atomic single-use pairing invitations,
    rate limiting, and cross-instance WebSocket signaling Pub/Sub.

    Uses a single shared multiplexed Redis Pub/Sub connection per worker process when
    Redis is available, and bounded queues + TTL sweeping in memory when offline.
    """

    def __init__(self, redis_client: aioredis.Redis | None = None) -> None:
        self._redis = redis_client
        self._mem_kv: dict[str, tuple[str, float]] = {}
        self._mem_presence: dict[str, tuple[dict[str, Any], float]] = {}
        self._mem_ratelimit: dict[str, list[float]] = {}
        self._mem_channels: dict[str, set[asyncio.Queue[str]]] = {}
        self._mem_rooms: dict[str, dict[str, dict[str, Any]]] = {}
        self._mem_device_rooms: dict[str, set[str]] = {}
        self._lock = asyncio.Lock()
        self._broker_task: asyncio.Task[None] | None = None
        self._broker_pubsub: Any = None
        self._broker_lock = asyncio.Lock()

    @property
    def is_redis_connected(self) -> bool:
        return self._redis is not None

    @property
    def redis_client(self) -> aioredis.Redis | None:
        return self._redis

    @classmethod
    async def from_url(cls, url: str) -> RedisStore:
        client = aioredis.from_url(
            url,
            decode_responses=True,
            max_connections=64,
            socket_keepalive=True,
            health_check_interval=30,
        )
        try:
            await client.ping()
            logger.info("redis.connected")
            return cls(client)
        except Exception as exc:
            logger.warning("redis.fallback_in_memory", reason=str(exc))
            await client.aclose()
            return cls(None)

    async def close(self) -> None:
        if self._broker_task is not None:
            self._broker_task.cancel()
            with contextlib.suppress(asyncio.CancelledError):
                await self._broker_task
            self._broker_task = None
        if self._broker_pubsub is not None:
            with contextlib.suppress(Exception):
                await self._broker_pubsub.punsubscribe(f"{SIGNAL_CHANNEL_PREFIX}*")
                await self._broker_pubsub.aclose()
            self._broker_pubsub = None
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
            if len(self._mem_ratelimit) > MAX_IN_MEMORY_RATELIMIT_KEYS:
                stale_keys = [
                    k
                    for k, ts_list in self._mem_ratelimit.items()
                    if not ts_list or ts_list[-1] <= cutoff
                ]
                for k in stale_keys:
                    self._mem_ratelimit.pop(k, None)

            timestamps = [ts for ts in self._mem_ratelimit.get(key, []) if ts > cutoff]
            timestamps.append(now)
            self._mem_ratelimit[key] = timestamps
            return len(timestamps) <= limit

    # ------------------------------------------------------------------
    # Cross-instance Signaling Pub/Sub (Multiplexed over 1 Redis PubSub)
    # ------------------------------------------------------------------
    async def _ensure_redis_broker(self) -> None:
        if self._redis is None:
            return
        async with self._broker_lock:
            if self._broker_task is not None and not self._broker_task.done():
                return
            pubsub = self._redis.pubsub()
            await pubsub.psubscribe(f"{SIGNAL_CHANNEL_PREFIX}*")
            self._broker_pubsub = pubsub
            self._broker_task = asyncio.create_task(self._run_redis_broker(pubsub))

    async def _run_redis_broker(self, pubsub: Any) -> None:
        try:
            async for item in pubsub.listen():
                if item.get("type") != "pmessage":
                    continue
                channel = str(item.get("channel", ""))
                raw = item.get("data")
                if not isinstance(raw, str):
                    continue
                async with self._lock:
                    queues = list(self._mem_channels.get(channel, set()))
                for q in queues:
                    _enqueue_bounded(q, raw)
        except asyncio.CancelledError:
            raise
        except Exception as exc:
            logger.warning("redis.broker_error", error=str(exc))

    async def publish_device_signal(self, target_device_id: str, message: dict[str, Any]) -> None:
        channel = f"{SIGNAL_CHANNEL_PREFIX}{target_device_id}"
        raw = json.dumps(message)
        if self._redis is not None:
            await self._redis.publish(channel, raw)
            return
        async with self._lock:
            queues = list(self._mem_channels.get(channel, set()))
        for q in queues:
            _enqueue_bounded(q, raw)

    async def subscribe_device_signal(
        self,
        device_id: str,
        on_ready: asyncio.Event | None = None,
    ) -> AsyncIterator[dict[str, Any]]:
        channel = f"{SIGNAL_CHANNEL_PREFIX}{device_id}"
        if self._redis is not None:
            await self._ensure_redis_broker()

        queue: asyncio.Queue[str] = asyncio.Queue(maxsize=MAX_SUBSCRIBER_QUEUE_SIZE)
        async with self._lock:
            self._mem_channels.setdefault(channel, set()).add(queue)
        if on_ready is not None:
            on_ready.set()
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
    # Same-Wi-Fi / LAN Room Discovery (Bounded & Stale-Pruned)
    # ------------------------------------------------------------------
    @staticmethod
    def _filter_and_cap_room_members(
        raw_members: list[dict[str, Any]], now_epoch: float
    ) -> tuple[list[dict[str, Any]], list[str]]:
        fresh: list[dict[str, Any]] = []
        stale_ids: list[str] = []
        for entry in raw_members:
            updated_at = float(entry.get("updatedAt") or now_epoch)
            if now_epoch - updated_at > ROOM_MEMBER_STALE_SECONDS:
                stale_ids.append(str(entry.get("deviceId")))
                continue
            fresh.append(entry)

        fresh.sort(key=lambda m: float(m.get("updatedAt") or 0.0), reverse=True)
        capped = fresh[:MAX_ROOM_MEMBERS_BROADCAST]
        # Return public fields cleanly without leaking internal timestamps unnecessarily
        cleaned = [
            {
                "deviceId": m["deviceId"],
                "name": m["name"],
                "platform": m["platform"],
                "online": bool(m.get("online", True)),
                **(
                    {"discoverySource": m["discoverySource"]}
                    if m.get("discoverySource")
                    else {}
                ),
            }
            for m in capped
        ]
        return cleaned, stale_ids

    async def join_network_room(
        self, room: str, device_info: dict[str, Any]
    ) -> list[dict[str, Any]]:
        device_id = str(device_info["deviceId"])
        now_epoch = time.time()
        stamped = {**device_info, "updatedAt": now_epoch}

        if self._redis is not None:
            key = f"room:members:{room}"
            dkey = f"room:device_rooms:{device_id}"
            pipe = self._redis.pipeline()
            pipe.hset(key, device_id, json.dumps(stamped))
            pipe.expire(key, 3600)
            pipe.sadd(dkey, room)
            pipe.expire(dkey, 3600)
            await pipe.execute()
            raw_map = await self._redis.hgetall(key)
            parsed = [json.loads(v) for v in raw_map.values()]
            cleaned, stale_ids = self._filter_and_cap_room_members(parsed, now_epoch)
            if stale_ids:
                await self._redis.hdel(key, *stale_ids)
            return cleaned

        async with self._lock:
            members = self._mem_rooms.setdefault(room, {})
            members[device_id] = stamped
            self._mem_device_rooms.setdefault(device_id, set()).add(room)
            cleaned, stale_ids = self._filter_and_cap_room_members(
                list(members.values()), now_epoch
            )
            for sid in stale_ids:
                members.pop(sid, None)
            return cleaned

    async def touch_network_room(self, room: str, device_info: dict[str, Any]) -> None:
        device_id = str(device_info["deviceId"])
        now_epoch = time.time()
        stamped = {**device_info, "updatedAt": now_epoch}
        if self._redis is not None:
            key = f"room:members:{room}"
            await self._redis.hset(key, device_id, json.dumps(stamped))
            await self._redis.expire(key, 3600)
            return
        async with self._lock:
            members = self._mem_rooms.setdefault(room, {})
            members[device_id] = stamped
            self._mem_device_rooms.setdefault(device_id, set()).add(room)

    async def update_room_member(
        self, room: str, device_info: dict[str, Any]
    ) -> list[dict[str, Any]]:
        return await self.join_network_room(room, device_info)

    @staticmethod
    def _room_discovery_source(room: str) -> str:
        if room.startswith("pair:"):
            return "paired"
        if room.startswith("pub:"):
            return "room"
        return "lan"

    @staticmethod
    def _merge_source_priority(prev_source: str | None, next_source: str) -> str:
        rank = {"lan": 1, "room": 2, "paired": 3}
        if prev_source is None:
            return next_source
        return next_source if rank.get(next_source, 0) > rank.get(prev_source, 0) else prev_source

    async def get_device_nearby_members(
        self, device_id: str, fallback_members: list[dict[str, Any]]
    ) -> list[dict[str, Any]]:
        now_epoch = time.time()
        if self._redis is not None:
            rooms = list(await self._redis.smembers(f"room:device_rooms:{device_id}"))
            if not rooms:
                return [m for m in fallback_members if str(m["deviceId"]) != device_id]
            pipe = self._redis.pipeline()
            for r in rooms:
                pipe.hgetall(f"room:members:{r}")
            maps = await pipe.execute()
            merged: dict[str, dict[str, Any]] = {}
            for r, raw_map in zip(rooms, maps):
                source = self._room_discovery_source(r)
                for raw in (raw_map or {}).values():
                    entry = json.loads(raw)
                    did = str(entry.get("deviceId"))
                    if did == device_id:
                        continue
                    prev = merged.get(did)
                    best_source = self._merge_source_priority(
                        prev.get("discoverySource") if prev else None, source
                    )
                    if prev is None or float(entry.get("updatedAt") or 0.0) > float(
                        prev.get("updatedAt") or 0.0
                    ):
                        merged[did] = {**entry, "discoverySource": best_source}
                    else:
                        prev["discoverySource"] = best_source
            cleaned, _ = self._filter_and_cap_room_members(list(merged.values()), now_epoch)
            return cleaned

        async with self._lock:
            rooms = list(self._mem_device_rooms.get(device_id) or [])
            if not rooms:
                return [m for m in fallback_members if str(m["deviceId"]) != device_id]
            merged = {}
            for r in rooms:
                source = self._room_discovery_source(r)
                for did, entry in (self._mem_rooms.get(r) or {}).items():
                    if did == device_id:
                        continue
                    prev = merged.get(did)
                    best_source = self._merge_source_priority(
                        prev.get("discoverySource") if prev else None, source
                    )
                    if prev is None or float(entry.get("updatedAt") or 0.0) > float(
                        prev.get("updatedAt") or 0.0
                    ):
                        merged[did] = {**entry, "discoverySource": best_source}
                    else:
                        prev["discoverySource"] = best_source
            cleaned, _ = self._filter_and_cap_room_members(list(merged.values()), now_epoch)
            return cleaned

    async def leave_network_room(self, room: str, device_id: str) -> list[dict[str, Any]]:
        now_epoch = time.time()
        if self._redis is not None:
            key = f"room:members:{room}"
            dkey = f"room:device_rooms:{device_id}"
            pipe = self._redis.pipeline()
            pipe.hdel(key, device_id)
            pipe.srem(dkey, room)
            await pipe.execute()
            raw_map = await self._redis.hgetall(key)
            parsed = [json.loads(v) for v in raw_map.values()]
            cleaned, stale_ids = self._filter_and_cap_room_members(parsed, now_epoch)
            if stale_ids:
                await self._redis.hdel(key, *stale_ids)
            return cleaned

        async with self._lock:
            dev_rooms = self._mem_device_rooms.get(device_id)
            if dev_rooms:
                dev_rooms.discard(room)
                if not dev_rooms:
                    self._mem_device_rooms.pop(device_id, None)
            members = self._mem_rooms.get(room)
            if not members:
                return []
            members.pop(device_id, None)
            if not members:
                self._mem_rooms.pop(room, None)
                return []
            cleaned, stale_ids = self._filter_and_cap_room_members(
                list(members.values()), now_epoch
            )
            for sid in stale_ids:
                members.pop(sid, None)
            if not members:
                self._mem_rooms.pop(room, None)
            return cleaned

    # ------------------------------------------------------------------
    # Periodic In-Memory Sweep
    # ------------------------------------------------------------------
    async def purge_expired_memory(self) -> dict[str, int]:
        if self._redis is not None:
            return {"kv": 0, "presence": 0, "ratelimit": 0, "rooms": 0}

        now_mono = time.monotonic()
        now_wall = time.time()
        async with self._lock:
            kv_expired = [k for k, (_, exp) in self._mem_kv.items() if now_mono > exp]
            for k in kv_expired:
                self._mem_kv.pop(k, None)

            pres_expired = [k for k, (_, exp) in self._mem_presence.items() if now_mono > exp]
            for k in pres_expired:
                self._mem_presence.pop(k, None)

            rl_cutoff = now_wall - 120.0
            rl_expired = [
                k
                for k, ts_list in self._mem_ratelimit.items()
                if not ts_list or ts_list[-1] <= rl_cutoff
            ]
            for k in rl_expired:
                self._mem_ratelimit.pop(k, None)

            stale_room_members = 0
            empty_rooms: list[str] = []
            for room_name, members in self._mem_rooms.items():
                stale = [
                    did
                    for did, m in members.items()
                    if now_wall - float(m.get("updatedAt") or now_wall) > ROOM_MEMBER_STALE_SECONDS
                ]
                for did in stale:
                    members.pop(did, None)
                    stale_room_members += 1
                if not members:
                    empty_rooms.append(room_name)
            for r in empty_rooms:
                self._mem_rooms.pop(r, None)

        return {
            "kv": len(kv_expired),
            "presence": len(pres_expired),
            "ratelimit": len(rl_expired),
            "rooms": stale_room_members,
        }
