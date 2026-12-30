from __future__ import annotations

import json
import uuid
from datetime import datetime, timedelta, timezone
from typing import Any, Protocol

import redis.asyncio as aioredis


def utc_now() -> datetime:
    return datetime.now(timezone.utc)


def utc_iso() -> str:
    return utc_now().isoformat()


class DatabaseRepository(Protocol):
    async def ensure_profile(self, user_id: str, display_name: str) -> dict[str, Any]: ...
    async def register_device(self, user_id: str, data: dict[str, Any]) -> dict[str, Any]: ...
    async def list_devices(self, user_id: str) -> list[dict[str, Any]]: ...
    async def get_device(self, device_id: str) -> dict[str, Any] | None: ...
    async def delete_device(self, user_id: str, device_id: str) -> bool: ...
    async def is_device_blocked(self, user_id: str, fingerprint: str) -> bool: ...

    async def create_session(self, data: dict[str, Any]) -> dict[str, Any]: ...
    async def get_session(self, session_id: str) -> dict[str, Any] | None: ...
    async def update_session(self, session_id: str, patch: dict[str, Any]) -> dict[str, Any] | None: ...
    async def delete_session(self, session_id: str) -> bool: ...
    async def expire_stale_sessions(self, now_iso: str) -> int: ...

    async def create_transfer(self, data: dict[str, Any]) -> dict[str, Any]: ...
    async def get_transfer(self, transfer_id: str) -> dict[str, Any] | None: ...
    async def list_transfers(self, user_id: str) -> list[dict[str, Any]]: ...
    async def update_transfer(self, transfer_id: str, patch: dict[str, Any]) -> dict[str, Any] | None: ...
    async def list_expired_cloud_transfers(self, now_iso: str) -> list[dict[str, Any]]: ...

    async def create_share_link(self, data: dict[str, Any]) -> dict[str, Any]: ...
    async def get_share_by_hash(self, token_hash: str) -> dict[str, Any] | None: ...
    async def get_share_by_id(self, share_id: str) -> dict[str, Any] | None: ...
    async def update_share(self, share_id: str, patch: dict[str, Any]) -> dict[str, Any] | None: ...
    async def list_shares(self, user_id: str) -> list[dict[str, Any]]: ...
    async def delete_expired_shares(self, now_iso: str) -> int: ...


class InMemoryRepository:
    """O(1)-indexed ephemeral repository with periodic stale record eviction."""

    def __init__(self) -> None:
        self.profiles: dict[str, dict[str, Any]] = {}
        self.devices: dict[str, dict[str, Any]] = {}
        self.sessions: dict[str, dict[str, Any]] = {}
        self.transfers: dict[str, dict[str, Any]] = {}
        self.shares: dict[str, dict[str, Any]] = {}
        self.blocked: dict[str, set[str]] = {}

        # Secondary O(1) lookup indexes
        self._device_by_user_fp: dict[tuple[str, str], str] = {}
        self._devices_by_user: dict[str, set[str]] = {}
        self._transfers_by_user: dict[str, set[str]] = {}
        self._shares_by_user: dict[str, set[str]] = {}
        self._share_by_hash: dict[str, str] = {}

    async def ensure_profile(self, user_id: str, display_name: str) -> dict[str, Any]:
        if user_id not in self.profiles:
            now = utc_iso()
            self.profiles[user_id] = {
                "id": user_id,
                "display_name": display_name,
                "storage_quota_bytes": 10 * 1024 * 1024 * 1024,
                "storage_used_bytes": 0,
                "created_at": now,
                "updated_at": now,
            }
        return self.profiles[user_id]

    async def register_device(self, user_id: str, data: dict[str, Any]) -> dict[str, Any]:
        await self.ensure_profile(user_id, data.get("device_name", "User"))
        now = utc_iso()
        fp = data["device_fingerprint"]
        existing_id = self._device_by_user_fp.get((user_id, fp))
        if existing_id and existing_id in self.devices:
            existing = self.devices[existing_id]
            existing.update(
                {
                    "device_name": data["device_name"],
                    "platform": data["platform"],
                    "app_version": data.get("app_version"),
                    "public_key_jwk": data.get("public_key_jwk"),
                    "last_seen_at": now,
                    "revoked_at": None,
                    "updated_at": now,
                }
            )
            return existing

        device_id = str(uuid.uuid4())
        record = {
            "id": device_id,
            "user_id": user_id,
            "device_name": data["device_name"],
            "platform": data["platform"],
            "device_fingerprint": fp,
            "public_key_jwk": data.get("public_key_jwk"),
            "app_version": data.get("app_version"),
            "is_trusted": True,
            "last_seen_at": now,
            "revoked_at": None,
            "created_at": now,
            "updated_at": now,
        }
        self.devices[device_id] = record
        self._device_by_user_fp[(user_id, fp)] = device_id
        self._devices_by_user.setdefault(user_id, set()).add(device_id)
        return record

    async def list_devices(self, user_id: str) -> list[dict[str, Any]]:
        ids = self._devices_by_user.get(user_id, ())
        results: list[dict[str, Any]] = []
        for did in ids:
            dev = self.devices.get(did)
            if dev and dev.get("revoked_at") is None:
                results.append(dev)
        return results

    async def get_device(self, device_id: str) -> dict[str, Any] | None:
        dev = self.devices.get(device_id)
        if dev and dev.get("revoked_at") is None:
            return dev
        return None

    async def delete_device(self, user_id: str, device_id: str) -> bool:
        dev = self.devices.get(device_id)
        if not dev or dev["user_id"] != user_id:
            return False
        dev["revoked_at"] = utc_iso()
        return True

    async def is_device_blocked(self, user_id: str, fingerprint: str) -> bool:
        return fingerprint in self.blocked.get(user_id, set())

    async def create_session(self, data: dict[str, Any]) -> dict[str, Any]:
        session_id = data.get("id") or str(uuid.uuid4())
        now = utc_iso()
        record = {
            **data,
            "id": session_id,
            "created_at": now,
            "updated_at": now,
        }
        self.sessions[session_id] = record
        return record

    async def get_session(self, session_id: str) -> dict[str, Any] | None:
        return self.sessions.get(session_id)

    async def update_session(
        self, session_id: str, patch: dict[str, Any]
    ) -> dict[str, Any] | None:
        sess = self.sessions.get(session_id)
        if not sess:
            return None
        sess.update(patch)
        sess["updated_at"] = utc_iso()
        return sess

    async def delete_session(self, session_id: str) -> bool:
        sess = self.sessions.get(session_id)
        if not sess:
            return False
        sess["status"] = "closed"
        sess["closed_at"] = utc_iso()
        sess["updated_at"] = sess["closed_at"]
        return True

    async def expire_stale_sessions(self, now_iso: str) -> int:
        count = 0
        for sess in self.sessions.values():
            if sess["status"] in ("open", "pending_approval") and sess["expires_at"] < now_iso:
                sess["status"] = "expired"
                sess["updated_at"] = now_iso
                count += 1
        return count

    async def create_transfer(self, data: dict[str, Any]) -> dict[str, Any]:
        transfer_id = data.get("id") or str(uuid.uuid4())
        now = utc_iso()
        record = {
            **data,
            "id": transfer_id,
            "created_at": now,
            "updated_at": now,
        }
        self.transfers[transfer_id] = record
        sender_id = record.get("sender_user_id")
        receiver_id = record.get("receiver_user_id")
        if sender_id:
            self._transfers_by_user.setdefault(sender_id, set()).add(transfer_id)
        if receiver_id:
            self._transfers_by_user.setdefault(receiver_id, set()).add(transfer_id)
        return record

    async def get_transfer(self, transfer_id: str) -> dict[str, Any] | None:
        return self.transfers.get(transfer_id)

    async def list_transfers(self, user_id: str) -> list[dict[str, Any]]:
        ids = self._transfers_by_user.get(user_id, ())
        rows = [self.transfers[tid] for tid in ids if tid in self.transfers]
        return sorted(rows, key=lambda r: r["created_at"], reverse=True)

    async def update_transfer(
        self, transfer_id: str, patch: dict[str, Any]
    ) -> dict[str, Any] | None:
        tr = self.transfers.get(transfer_id)
        if not tr:
            return None
        tr.update(patch)
        tr["updated_at"] = utc_iso()
        receiver_id = tr.get("receiver_user_id")
        if receiver_id:
            self._transfers_by_user.setdefault(receiver_id, set()).add(transfer_id)
        return tr

    async def list_expired_cloud_transfers(self, now_iso: str) -> list[dict[str, Any]]:
        return [
            t
            for t in self.transfers.values()
            if t.get("transport_mode") == "cloud"
            and t.get("cloud_object_key")
            and t.get("expires_at")
            and str(t["expires_at"]) < now_iso
            and t.get("status") != "expired"
        ]

    async def create_share_link(self, data: dict[str, Any]) -> dict[str, Any]:
        share_id = data.get("id") or str(uuid.uuid4())
        now = utc_iso()
        record = {
            **data,
            "id": share_id,
            "download_count": 0,
            "revoked_at": None,
            "created_at": now,
            "updated_at": now,
        }
        self.shares[share_id] = record
        self._share_by_hash[record["token_hash"]] = share_id
        owner_id = record.get("owner_user_id")
        if owner_id:
            self._shares_by_user.setdefault(owner_id, set()).add(share_id)
        return record

    async def get_share_by_hash(self, token_hash: str) -> dict[str, Any] | None:
        sid = self._share_by_hash.get(token_hash)
        if sid is None:
            return None
        return self.shares.get(sid)

    async def get_share_by_id(self, share_id: str) -> dict[str, Any] | None:
        return self.shares.get(share_id)

    async def update_share(
        self, share_id: str, patch: dict[str, Any]
    ) -> dict[str, Any] | None:
        share = self.shares.get(share_id)
        if not share:
            return None
        share.update(patch)
        share["updated_at"] = utc_iso()
        return share

    async def list_shares(self, user_id: str) -> list[dict[str, Any]]:
        ids = self._shares_by_user.get(user_id, ())
        return [self.shares[sid] for sid in ids if sid in self.shares]

    async def delete_expired_shares(self, now_iso: str) -> int:
        count = 0
        for share in self.shares.values():
            if share.get("revoked_at") is None and str(share["expires_at"]) < now_iso:
                share["revoked_at"] = now_iso
                share["updated_at"] = now_iso
                count += 1
        return count

    async def purge_stale_records(self, max_age_seconds: int = 3600) -> int:
        """Evict expired/closed sessions, shares, transfers, and inactive guest records."""
        cutoff_iso = (utc_now() - timedelta(seconds=max_age_seconds)).isoformat()
        removed = 0

        # 1. Purge old expired/closed sessions
        stale_sessions = [
            sid
            for sid, sess in self.sessions.items()
            if sess.get("status") in ("expired", "closed")
            and str(sess.get("updated_at", "")) < cutoff_iso
        ]
        for sid in stale_sessions:
            self.sessions.pop(sid, None)
            removed += 1

        # 2. Purge old revoked shares
        stale_shares = [
            sid
            for sid, share in self.shares.items()
            if share.get("revoked_at") is not None and str(share["revoked_at"]) < cutoff_iso
        ]
        for sid in stale_shares:
            share = self.shares.pop(sid, None)
            if share:
                self._share_by_hash.pop(share.get("token_hash", ""), None)
                owner_id = share.get("owner_user_id")
                if owner_id and owner_id in self._shares_by_user:
                    self._shares_by_user[owner_id].discard(sid)
                    if not self._shares_by_user[owner_id]:
                        self._shares_by_user.pop(owner_id, None)
                removed += 1

        # 3. Purge old expired transfers
        stale_transfers = [
            tid
            for tid, tr in self.transfers.items()
            if tr.get("status") == "expired" and str(tr.get("updated_at", "")) < cutoff_iso
        ]
        for tid in stale_transfers:
            tr = self.transfers.pop(tid, None)
            if tr:
                for key in (tr.get("sender_user_id"), tr.get("receiver_user_id")):
                    if key and key in self._transfers_by_user:
                        self._transfers_by_user[key].discard(tid)
                        if not self._transfers_by_user[key]:
                            self._transfers_by_user.pop(key, None)
                removed += 1

        # 4. Purge inactive guest devices & orphaned guest profiles
        stale_devices = [
            did
            for did, dev in self.devices.items()
            if str(dev.get("user_id", "")).startswith("guest-")
            and str(dev.get("last_seen_at", "")) < cutoff_iso
        ]
        for did in stale_devices:
            dev = self.devices.pop(did, None)
            if dev:
                uid = dev["user_id"]
                self._device_by_user_fp.pop((uid, dev["device_fingerprint"]), None)
                user_devs = self._devices_by_user.get(uid)
                if user_devs:
                    user_devs.discard(did)
                    if not user_devs:
                        self._devices_by_user.pop(uid, None)
                        self.profiles.pop(uid, None)
                removed += 1

        return removed


class RedisRepository:
    """
    Redis-backed ephemeral repository enabling multi-worker & multi-instance
    horizontal scaling with automatic Redis TTL expiration.
    """

    DEVICE_TTL_SECONDS = 86_400
    SESSION_TTL_SECONDS = 3_600
    TRANSFER_TTL_SECONDS = 86_400
    SHARE_TTL_SECONDS = 7 * 86_400

    def __init__(self, redis_client: aioredis.Redis) -> None:
        self._redis = redis_client

    async def ensure_profile(self, user_id: str, display_name: str) -> dict[str, Any]:
        now = utc_iso()
        return {
            "id": user_id,
            "display_name": display_name,
            "storage_quota_bytes": 10 * 1024 * 1024 * 1024,
            "storage_used_bytes": 0,
            "created_at": now,
            "updated_at": now,
        }

    async def register_device(self, user_id: str, data: dict[str, Any]) -> dict[str, Any]:
        now = utc_iso()
        fp = data["device_fingerprint"]
        fp_key = f"repo:user_fp:{user_id}:{fp}"
        existing_id = await self._redis.get(fp_key)

        if existing_id:
            raw = await self._redis.get(f"repo:device:{existing_id}")
            if raw:
                existing = json.loads(raw)
                existing.update(
                    {
                        "device_name": data["device_name"],
                        "platform": data["platform"],
                        "app_version": data.get("app_version"),
                        "public_key_jwk": data.get("public_key_jwk"),
                        "last_seen_at": now,
                        "revoked_at": None,
                        "updated_at": now,
                    }
                )
                pipe = self._redis.pipeline()
                pipe.set(f"repo:device:{existing_id}", json.dumps(existing), ex=self.DEVICE_TTL_SECONDS)
                pipe.expire(fp_key, self.DEVICE_TTL_SECONDS)
                pipe.sadd(f"repo:user_devices:{user_id}", existing_id)
                pipe.expire(f"repo:user_devices:{user_id}", self.DEVICE_TTL_SECONDS)
                await pipe.execute()
                return existing

        device_id = str(uuid.uuid4())
        record = {
            "id": device_id,
            "user_id": user_id,
            "device_name": data["device_name"],
            "platform": data["platform"],
            "device_fingerprint": fp,
            "public_key_jwk": data.get("public_key_jwk"),
            "app_version": data.get("app_version"),
            "is_trusted": True,
            "last_seen_at": now,
            "revoked_at": None,
            "created_at": now,
            "updated_at": now,
        }
        pipe = self._redis.pipeline()
        pipe.set(f"repo:device:{device_id}", json.dumps(record), ex=self.DEVICE_TTL_SECONDS)
        pipe.set(fp_key, device_id, ex=self.DEVICE_TTL_SECONDS)
        pipe.sadd(f"repo:user_devices:{user_id}", device_id)
        pipe.expire(f"repo:user_devices:{user_id}", self.DEVICE_TTL_SECONDS)
        await pipe.execute()
        return record

    async def list_devices(self, user_id: str) -> list[dict[str, Any]]:
        ids = await self._redis.smembers(f"repo:user_devices:{user_id}")
        if not ids:
            return []
        raw_list = await self._redis.mget([f"repo:device:{did}" for did in ids])
        results: list[dict[str, Any]] = []
        for raw in raw_list:
            if raw:
                dev = json.loads(raw)
                if dev.get("revoked_at") is None:
                    results.append(dev)
        return results

    async def get_device(self, device_id: str) -> dict[str, Any] | None:
        raw = await self._redis.get(f"repo:device:{device_id}")
        if not raw:
            return None
        dev = json.loads(raw)
        return dev if dev.get("revoked_at") is None else None

    async def delete_device(self, user_id: str, device_id: str) -> bool:
        raw = await self._redis.get(f"repo:device:{device_id}")
        if not raw:
            return False
        dev = json.loads(raw)
        if dev["user_id"] != user_id:
            return False
        dev["revoked_at"] = utc_iso()
        await self._redis.set(f"repo:device:{device_id}", json.dumps(dev), ex=self.DEVICE_TTL_SECONDS)
        return True

    async def is_device_blocked(self, user_id: str, fingerprint: str) -> bool:
        return bool(await self._redis.sismember(f"repo:blocked:{user_id}", fingerprint))

    async def create_session(self, data: dict[str, Any]) -> dict[str, Any]:
        session_id = data.get("id") or str(uuid.uuid4())
        now = utc_iso()
        record = {
            **data,
            "id": session_id,
            "created_at": now,
            "updated_at": now,
        }
        await self._redis.set(
            f"repo:session:{session_id}",
            json.dumps(record),
            ex=self.SESSION_TTL_SECONDS,
        )
        return record

    async def get_session(self, session_id: str) -> dict[str, Any] | None:
        raw = await self._redis.get(f"repo:session:{session_id}")
        return json.loads(raw) if raw else None

    async def update_session(
        self, session_id: str, patch: dict[str, Any]
    ) -> dict[str, Any] | None:
        key = f"repo:session:{session_id}"
        raw = await self._redis.get(key)
        if not raw:
            return None
        sess = json.loads(raw)
        sess.update(patch)
        sess["updated_at"] = utc_iso()
        await self._redis.set(key, json.dumps(sess), ex=self.SESSION_TTL_SECONDS)
        return sess

    async def delete_session(self, session_id: str) -> bool:
        updated = await self.update_session(
            session_id,
            {"status": "closed", "closed_at": utc_iso()},
        )
        return updated is not None

    async def expire_stale_sessions(self, now_iso: str) -> int:
        # Redis keys expire automatically via SESSION_TTL_SECONDS
        _ = now_iso
        return 0

    async def create_transfer(self, data: dict[str, Any]) -> dict[str, Any]:
        transfer_id = data.get("id") or str(uuid.uuid4())
        now = utc_iso()
        record = {
            **data,
            "id": transfer_id,
            "created_at": now,
            "updated_at": now,
        }
        pipe = self._redis.pipeline()
        pipe.set(f"repo:transfer:{transfer_id}", json.dumps(record), ex=self.TRANSFER_TTL_SECONDS)
        if record.get("sender_user_id"):
            ukey = f"repo:user_transfers:{record['sender_user_id']}"
            pipe.sadd(ukey, transfer_id)
            pipe.expire(ukey, self.TRANSFER_TTL_SECONDS)
        if record.get("receiver_user_id"):
            rkey = f"repo:user_transfers:{record['receiver_user_id']}"
            pipe.sadd(rkey, transfer_id)
            pipe.expire(rkey, self.TRANSFER_TTL_SECONDS)
        if record.get("transport_mode") == "cloud" and record.get("cloud_object_key"):
            pipe.sadd("repo:cloud_transfers", transfer_id)
        await pipe.execute()
        return record

    async def get_transfer(self, transfer_id: str) -> dict[str, Any] | None:
        raw = await self._redis.get(f"repo:transfer:{transfer_id}")
        return json.loads(raw) if raw else None

    async def list_transfers(self, user_id: str) -> list[dict[str, Any]]:
        ids = await self._redis.smembers(f"repo:user_transfers:{user_id}")
        if not ids:
            return []
        raw_list = await self._redis.mget([f"repo:transfer:{tid}" for tid in ids])
        rows = [json.loads(r) for r in raw_list if r]
        return sorted(rows, key=lambda r: r["created_at"], reverse=True)

    async def update_transfer(
        self, transfer_id: str, patch: dict[str, Any]
    ) -> dict[str, Any] | None:
        key = f"repo:transfer:{transfer_id}"
        raw = await self._redis.get(key)
        if not raw:
            return None
        tr = json.loads(raw)
        tr.update(patch)
        tr["updated_at"] = utc_iso()
        pipe = self._redis.pipeline()
        pipe.set(key, json.dumps(tr), ex=self.TRANSFER_TTL_SECONDS)
        if tr.get("receiver_user_id"):
            rkey = f"repo:user_transfers:{tr['receiver_user_id']}"
            pipe.sadd(rkey, transfer_id)
            pipe.expire(rkey, self.TRANSFER_TTL_SECONDS)
        await pipe.execute()
        return tr

    async def list_expired_cloud_transfers(self, now_iso: str) -> list[dict[str, Any]]:
        ids = await self._redis.smembers("repo:cloud_transfers")
        if not ids:
            return []
        raw_list = await self._redis.mget([f"repo:transfer:{tid}" for tid in ids])
        expired: list[dict[str, Any]] = []
        for raw in raw_list:
            if not raw:
                continue
            t = json.loads(raw)
            if (
                t.get("transport_mode") == "cloud"
                and t.get("cloud_object_key")
                and t.get("expires_at")
                and str(t["expires_at"]) < now_iso
                and t.get("status") != "expired"
            ):
                expired.append(t)
        return expired

    async def create_share_link(self, data: dict[str, Any]) -> dict[str, Any]:
        share_id = data.get("id") or str(uuid.uuid4())
        now = utc_iso()
        record = {
            **data,
            "id": share_id,
            "download_count": 0,
            "revoked_at": None,
            "created_at": now,
            "updated_at": now,
        }
        pipe = self._redis.pipeline()
        pipe.set(f"repo:share:{share_id}", json.dumps(record), ex=self.SHARE_TTL_SECONDS)
        pipe.set(f"repo:share_hash:{record['token_hash']}", share_id, ex=self.SHARE_TTL_SECONDS)
        if record.get("owner_user_id"):
            ukey = f"repo:user_shares:{record['owner_user_id']}"
            pipe.sadd(ukey, share_id)
            pipe.expire(ukey, self.SHARE_TTL_SECONDS)
        await pipe.execute()
        return record

    async def get_share_by_hash(self, token_hash: str) -> dict[str, Any] | None:
        sid = await self._redis.get(f"repo:share_hash:{token_hash}")
        if not sid:
            return None
        return await self.get_share_by_id(sid)

    async def get_share_by_id(self, share_id: str) -> dict[str, Any] | None:
        raw = await self._redis.get(f"repo:share:{share_id}")
        return json.loads(raw) if raw else None

    async def update_share(
        self, share_id: str, patch: dict[str, Any]
    ) -> dict[str, Any] | None:
        key = f"repo:share:{share_id}"
        raw = await self._redis.get(key)
        if not raw:
            return None
        share = json.loads(raw)
        share.update(patch)
        share["updated_at"] = utc_iso()
        await self._redis.set(key, json.dumps(share), ex=self.SHARE_TTL_SECONDS)
        return share

    async def list_shares(self, user_id: str) -> list[dict[str, Any]]:
        ids = await self._redis.smembers(f"repo:user_shares:{user_id}")
        if not ids:
            return []
        raw_list = await self._redis.mget([f"repo:share:{sid}" for sid in ids])
        return [json.loads(r) for r in raw_list if r]

    async def delete_expired_shares(self, now_iso: str) -> int:
        _ = now_iso
        return 0


class SupabaseRepository:
    """Supabase PostgREST-backed repository using the server-side service role client."""

    def __init__(self, client: Any) -> None:
        self._client = client

    async def ensure_profile(self, user_id: str, display_name: str) -> dict[str, Any]:
        res = self._client.table("profiles").select("*").eq("id", user_id).execute()
        if res.data:
            return res.data[0]
        ins = (
            self._client.table("profiles")
            .insert({"id": user_id, "display_name": display_name[:80]})
            .execute()
        )
        return ins.data[0]

    async def register_device(self, user_id: str, data: dict[str, Any]) -> dict[str, Any]:
        await self.ensure_profile(user_id, data.get("device_name", "DropLink User"))
        payload = {
            "user_id": user_id,
            "device_name": data["device_name"],
            "platform": data["platform"],
            "device_fingerprint": data["device_fingerprint"],
            "app_version": data.get("app_version"),
            "public_key_jwk": data.get("public_key_jwk"),
            "last_seen_at": utc_iso(),
            "revoked_at": None,
        }
        try:
            res = (
                self._client.table("devices")
                .upsert(payload, on_conflict="user_id,device_fingerprint")
                .execute()
            )
            return res.data[0]
        except Exception as exc:
            # Backward-compatible fallback if Supabase migration 0002 hasn't been applied yet
            if payload["platform"] in ("ios", "macos") and "platform" in str(exc).lower():
                fallback_payload = {**payload, "platform": "web"}
                res = (
                    self._client.table("devices")
                    .upsert(fallback_payload, on_conflict="user_id,device_fingerprint")
                    .execute()
                )
                return res.data[0]
            raise

    async def list_devices(self, user_id: str) -> list[dict[str, Any]]:
        res = (
            self._client.table("devices")
            .select("*")
            .eq("user_id", user_id)
            .is_("revoked_at", "null")
            .execute()
        )
        return list(res.data or [])

    async def get_device(self, device_id: str) -> dict[str, Any] | None:
        res = (
            self._client.table("devices")
            .select("*")
            .eq("id", device_id)
            .is_("revoked_at", "null")
            .execute()
        )
        return res.data[0] if res.data else None

    async def delete_device(self, user_id: str, device_id: str) -> bool:
        res = (
            self._client.table("devices")
            .update({"revoked_at": utc_iso()})
            .eq("id", device_id)
            .eq("user_id", user_id)
            .execute()
        )
        return bool(res.data)

    async def is_device_blocked(self, user_id: str, fingerprint: str) -> bool:
        res = (
            self._client.table("blocked_devices")
            .select("id")
            .eq("user_id", user_id)
            .eq("blocked_fingerprint", fingerprint)
            .execute()
        )
        return bool(res.data)

    async def create_session(self, data: dict[str, Any]) -> dict[str, Any]:
        res = self._client.table("transfer_sessions").insert(data).execute()
        return res.data[0]

    async def get_session(self, session_id: str) -> dict[str, Any] | None:
        res = (
            self._client.table("transfer_sessions")
            .select("*")
            .eq("id", session_id)
            .execute()
        )
        return res.data[0] if res.data else None

    async def update_session(
        self, session_id: str, patch: dict[str, Any]
    ) -> dict[str, Any] | None:
        res = (
            self._client.table("transfer_sessions")
            .update(patch)
            .eq("id", session_id)
            .execute()
        )
        return res.data[0] if res.data else None

    async def delete_session(self, session_id: str) -> bool:
        res = (
            self._client.table("transfer_sessions")
            .update({"status": "closed", "closed_at": utc_iso()})
            .eq("id", session_id)
            .execute()
        )
        return bool(res.data)

    async def expire_stale_sessions(self, now_iso: str) -> int:
        res = (
            self._client.table("transfer_sessions")
            .update({"status": "expired"})
            .in_("status", ["open", "pending_approval"])
            .lt("expires_at", now_iso)
            .execute()
        )
        return len(res.data or [])

    async def create_transfer(self, data: dict[str, Any]) -> dict[str, Any]:
        res = self._client.table("transfers").insert(data).execute()
        return res.data[0]

    async def get_transfer(self, transfer_id: str) -> dict[str, Any] | None:
        res = self._client.table("transfers").select("*").eq("id", transfer_id).execute()
        return res.data[0] if res.data else None

    async def list_transfers(self, user_id: str) -> list[dict[str, Any]]:
        res = (
            self._client.table("transfers")
            .select("*")
            .or_(f"sender_user_id.eq.{user_id},receiver_user_id.eq.{user_id}")
            .order("created_at", desc=True)
            .execute()
        )
        return list(res.data or [])

    async def update_transfer(
        self, transfer_id: str, patch: dict[str, Any]
    ) -> dict[str, Any] | None:
        res = (
            self._client.table("transfers").update(patch).eq("id", transfer_id).execute()
        )
        return res.data[0] if res.data else None

    async def list_expired_cloud_transfers(self, now_iso: str) -> list[dict[str, Any]]:
        res = (
            self._client.table("transfers")
            .select("*")
            .eq("transport_mode", "cloud")
            .lt("expires_at", now_iso)
            .neq("status", "expired")
            .execute()
        )
        return list(res.data or [])

    async def create_share_link(self, data: dict[str, Any]) -> dict[str, Any]:
        res = self._client.table("shared_links").insert(data).execute()
        return res.data[0]

    async def get_share_by_hash(self, token_hash: str) -> dict[str, Any] | None:
        res = (
            self._client.table("shared_links")
            .select("*")
            .eq("token_hash", token_hash)
            .execute()
        )
        return res.data[0] if res.data else None

    async def get_share_by_id(self, share_id: str) -> dict[str, Any] | None:
        res = self._client.table("shared_links").select("*").eq("id", share_id).execute()
        return res.data[0] if res.data else None

    async def update_share(
        self, share_id: str, patch: dict[str, Any]
    ) -> dict[str, Any] | None:
        res = (
            self._client.table("shared_links").update(patch).eq("id", share_id).execute()
        )
        return res.data[0] if res.data else None

    async def list_shares(self, user_id: str) -> list[dict[str, Any]]:
        res = (
            self._client.table("shared_links")
            .select("*")
            .eq("owner_user_id", user_id)
            .execute()
        )
        return list(res.data or [])

    async def delete_expired_shares(self, now_iso: str) -> int:
        res = (
            self._client.table("shared_links")
            .update({"revoked_at": now_iso})
            .is_("revoked_at", "null")
            .lt("expires_at", now_iso)
            .execute()
        )
        return len(res.data or [])


class HybridRepository:
    """
    Routes authenticated Supabase users to PostgreSQL while handling anonymous
    guest sessions (`guest-*`) in-memory without requiring an `auth.users` row.
    """

    def __init__(self, primary: DatabaseRepository, guest_repo: InMemoryRepository) -> None:
        self._primary = primary
        self._guest = guest_repo

    @staticmethod
    def _is_guest(user_id: str | None) -> bool:
        return bool(user_id and user_id.startswith("guest-"))

    async def ensure_profile(self, user_id: str, display_name: str) -> dict[str, Any]:
        target = self._guest if self._is_guest(user_id) else self._primary
        return await target.ensure_profile(user_id, display_name)

    async def register_device(self, user_id: str, data: dict[str, Any]) -> dict[str, Any]:
        target = self._guest if self._is_guest(user_id) else self._primary
        return await target.register_device(user_id, data)

    async def list_devices(self, user_id: str) -> list[dict[str, Any]]:
        target = self._guest if self._is_guest(user_id) else self._primary
        return await target.list_devices(user_id)

    async def get_device(self, device_id: str) -> dict[str, Any] | None:
        dev = await self._guest.get_device(device_id)
        if dev is not None:
            return dev
        return await self._primary.get_device(device_id)

    async def delete_device(self, user_id: str, device_id: str) -> bool:
        target = self._guest if self._is_guest(user_id) else self._primary
        return await target.delete_device(user_id, device_id)

    async def is_device_blocked(self, user_id: str, fingerprint: str) -> bool:
        target = self._guest if self._is_guest(user_id) else self._primary
        return await target.is_device_blocked(user_id, fingerprint)

    async def create_session(self, data: dict[str, Any]) -> dict[str, Any]:
        target = self._guest if self._is_guest(data.get("creator_user_id")) else self._primary
        return await target.create_session(data)

    async def get_session(self, session_id: str) -> dict[str, Any] | None:
        sess = await self._guest.get_session(session_id)
        if sess is not None:
            return sess
        return await self._primary.get_session(session_id)

    async def update_session(
        self, session_id: str, patch: dict[str, Any]
    ) -> dict[str, Any] | None:
        if await self._guest.get_session(session_id) is not None:
            return await self._guest.update_session(session_id, patch)
        return await self._primary.update_session(session_id, patch)

    async def delete_session(self, session_id: str) -> bool:
        if await self._guest.get_session(session_id) is not None:
            return await self._guest.delete_session(session_id)
        return await self._primary.delete_session(session_id)

    async def expire_stale_sessions(self, now_iso: str) -> int:
        c1 = await self._guest.expire_stale_sessions(now_iso)
        try:
            c2 = await self._primary.expire_stale_sessions(now_iso)
        except Exception:
            c2 = 0
        return c1 + c2

    async def create_transfer(self, data: dict[str, Any]) -> dict[str, Any]:
        target = self._guest if self._is_guest(data.get("sender_user_id")) else self._primary
        return await target.create_transfer(data)

    async def get_transfer(self, transfer_id: str) -> dict[str, Any] | None:
        tr = await self._guest.get_transfer(transfer_id)
        if tr is not None:
            return tr
        return await self._primary.get_transfer(transfer_id)

    async def list_transfers(self, user_id: str) -> list[dict[str, Any]]:
        target = self._guest if self._is_guest(user_id) else self._primary
        return await target.list_transfers(user_id)

    async def update_transfer(
        self, transfer_id: str, patch: dict[str, Any]
    ) -> dict[str, Any] | None:
        if await self._guest.get_transfer(transfer_id) is not None:
            return await self._guest.update_transfer(transfer_id, patch)
        return await self._primary.update_transfer(transfer_id, patch)

    async def list_expired_cloud_transfers(self, now_iso: str) -> list[dict[str, Any]]:
        rows = await self._guest.list_expired_cloud_transfers(now_iso)
        try:
            rows.extend(await self._primary.list_expired_cloud_transfers(now_iso))
        except Exception:
            pass
        return rows

    async def create_share_link(self, data: dict[str, Any]) -> dict[str, Any]:
        target = self._guest if self._is_guest(data.get("owner_user_id")) else self._primary
        return await target.create_share_link(data)

    async def get_share_by_hash(self, token_hash: str) -> dict[str, Any] | None:
        s = await self._guest.get_share_by_hash(token_hash)
        if s is not None:
            return s
        return await self._primary.get_share_by_hash(token_hash)

    async def get_share_by_id(self, share_id: str) -> dict[str, Any] | None:
        s = await self._guest.get_share_by_id(share_id)
        if s is not None:
            return s
        return await self._primary.get_share_by_id(share_id)

    async def update_share(
        self, share_id: str, patch: dict[str, Any]
    ) -> dict[str, Any] | None:
        if await self._guest.get_share_by_id(share_id) is not None:
            return await self._guest.update_share(share_id, patch)
        return await self._primary.update_share(share_id, patch)

    async def list_shares(self, user_id: str) -> list[dict[str, Any]]:
        target = self._guest if self._is_guest(user_id) else self._primary
        return await target.list_shares(user_id)

    async def delete_expired_shares(self, now_iso: str) -> int:
        c1 = await self._guest.delete_expired_shares(now_iso)
        try:
            c2 = await self._primary.delete_expired_shares(now_iso)
        except Exception:
            c2 = 0
        return c1 + c2
