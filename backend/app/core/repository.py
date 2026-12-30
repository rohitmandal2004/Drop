from __future__ import annotations

import uuid
from datetime import datetime, timezone
from typing import Any, Protocol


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
    """Thread/async-safe repository used for unit tests and local dev without Supabase."""

    def __init__(self) -> None:
        self.profiles: dict[str, dict[str, Any]] = {}
        self.devices: dict[str, dict[str, Any]] = {}
        self.sessions: dict[str, dict[str, Any]] = {}
        self.transfers: dict[str, dict[str, Any]] = {}
        self.shares: dict[str, dict[str, Any]] = {}
        self.blocked: dict[str, set[str]] = {}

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
        await self.ensure_profile(user_id, data.get("name", "User"))
        now = utc_iso()
        for existing in self.devices.values():
            if (
                existing["user_id"] == user_id
                and existing["device_fingerprint"] == data["device_fingerprint"]
            ):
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
            "device_fingerprint": data["device_fingerprint"],
            "public_key_jwk": data.get("public_key_jwk"),
            "app_version": data.get("app_version"),
            "is_trusted": True,
            "last_seen_at": now,
            "revoked_at": None,
            "created_at": now,
            "updated_at": now,
        }
        self.devices[device_id] = record
        return record

    async def list_devices(self, user_id: str) -> list[dict[str, Any]]:
        return [
            d
            for d in self.devices.values()
            if d["user_id"] == user_id and d.get("revoked_at") is None
        ]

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
        return True

    async def expire_stale_sessions(self, now_iso: str) -> int:
        count = 0
        for sess in self.sessions.values():
            if sess["status"] in ("open", "pending_approval") and sess["expires_at"] < now_iso:
                sess["status"] = "expired"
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
        return record

    async def get_transfer(self, transfer_id: str) -> dict[str, Any] | None:
        return self.transfers.get(transfer_id)

    async def list_transfers(self, user_id: str) -> list[dict[str, Any]]:
        rows = [
            t
            for t in self.transfers.values()
            if t["sender_user_id"] == user_id or t.get("receiver_user_id") == user_id
        ]
        return sorted(rows, key=lambda r: r["created_at"], reverse=True)

    async def update_transfer(
        self, transfer_id: str, patch: dict[str, Any]
    ) -> dict[str, Any] | None:
        tr = self.transfers.get(transfer_id)
        if not tr:
            return None
        tr.update(patch)
        tr["updated_at"] = utc_iso()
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
        return record

    async def get_share_by_hash(self, token_hash: str) -> dict[str, Any] | None:
        for share in self.shares.values():
            if share["token_hash"] == token_hash:
                return share
        return None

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
        return [s for s in self.shares.values() if s["owner_user_id"] == user_id]

    async def delete_expired_shares(self, now_iso: str) -> int:
        count = 0
        for share in self.shares.values():
            if share.get("revoked_at") is None and str(share["expires_at"]) < now_iso:
                share["revoked_at"] = now_iso
                count += 1
        return count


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
        res = (
            self._client.table("devices")
            .upsert(payload, on_conflict="user_id,device_fingerprint")
            .execute()
        )
        return res.data[0]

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
