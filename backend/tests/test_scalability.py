from __future__ import annotations

import asyncio
import time
from datetime import datetime, timedelta, timezone

import pytest
from fastapi.testclient import TestClient

from app.core.config import get_settings
from app.core.redis_store import (
    MAX_ROOM_MEMBERS_BROADCAST,
    MAX_SUBSCRIBER_QUEUE_SIZE,
    ROOM_MEMBER_STALE_SECONDS,
    RedisStore,
)
from app.core.repository import InMemoryRepository
from tests.conftest import make_jwt


def test_guest_auth_rate_limits_per_forwarded_ip(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("RATE_LIMIT_API_PER_MINUTE", "2")
    get_settings.cache_clear()

    # IP A exhausts its own limit of 2
    assert client.post("/api/v1/auth/guest", headers={"X-Forwarded-For": "203.0.113.10, 10.0.0.1"}).status_code == 200
    assert client.post("/api/v1/auth/guest", headers={"X-Forwarded-For": "203.0.113.10, 10.0.0.1"}).status_code == 200
    assert client.post("/api/v1/auth/guest", headers={"X-Forwarded-For": "203.0.113.10, 10.0.0.1"}).status_code == 429

    # IP B behind the same proxy still succeeds independently
    assert client.post("/api/v1/auth/guest", headers={"X-Forwarded-For": "198.51.100.42, 10.0.0.1"}).status_code == 200
    get_settings.cache_clear()


@pytest.mark.asyncio
async def test_subscriber_queue_is_bounded_under_backpressure() -> None:
    store = RedisStore(None)
    received: list[int] = []
    ready_to_flood = asyncio.Event()
    flood_done = asyncio.Event()

    async def consumer() -> None:
        sub = store.subscribe_device_signal("slow-device")
        # Trigger generator execution up to first await queue.get()
        first_task = asyncio.create_task(sub.__anext__())
        await asyncio.sleep(0.01)
        ready_to_flood.set()
        first = await first_task
        await flood_done.wait()
        received.append(int(first["seq"]))
        async for msg in sub:
            received.append(int(msg["seq"]))
            if len(received) >= MAX_SUBSCRIBER_QUEUE_SIZE + 1:
                break

    task = asyncio.create_task(consumer())
    await ready_to_flood.wait()
    # Send 1 priming message + MAX_SUBSCRIBER_QUEUE_SIZE + 50 overflow messages while consumer pauses
    await store.publish_device_signal("slow-device", {"seq": -1})
    await asyncio.sleep(0.01)
    for i in range(MAX_SUBSCRIBER_QUEUE_SIZE + 50):
        await store.publish_device_signal("slow-device", {"seq": i})
    flood_done.set()

    await asyncio.wait_for(task, timeout=2.0)
    assert len(received) == MAX_SUBSCRIBER_QUEUE_SIZE + 1
    assert received[0] == -1
    assert received[1] == 50
    assert received[-1] == MAX_SUBSCRIBER_QUEUE_SIZE + 49


@pytest.mark.asyncio
async def test_room_caps_members_and_prunes_stale_entries() -> None:
    store = RedisStore(None)
    # Inject a stale member manually
    store._mem_rooms["net:203.0.113.5"] = {
        "stale-dev": {
            "deviceId": "stale-dev",
            "name": "Ghost Phone",
            "platform": "android",
            "online": True,
            "updatedAt": time.time() - (ROOM_MEMBER_STALE_SECONDS + 30),
        }
    }

    members: list[dict[str, object]] = []
    for i in range(MAX_ROOM_MEMBERS_BROADCAST + 15):
        members = await store.join_network_room(
            "net:203.0.113.5",
            {"deviceId": f"dev-{i}", "name": f"Device {i}", "platform": "web", "online": True},
        )

    assert len(members) == MAX_ROOM_MEMBERS_BROADCAST
    assert all(m["deviceId"] != "stale-dev" for m in members)

    mem_stats = await store.purge_expired_memory()
    assert mem_stats["rooms"] == 0


@pytest.mark.asyncio
async def test_in_memory_repo_purges_stale_guest_records_and_keeps_active() -> None:
    repo = InMemoryRepository()
    old_iso = (datetime.now(timezone.utc) - timedelta(hours=3)).isoformat()

    dev_old = await repo.register_device(
        "guest-old-user",
        {"device_name": "Old Browser", "platform": "web", "device_fingerprint": "fp-old-123456789012"},
    )
    repo.devices[dev_old["id"]]["last_seen_at"] = old_iso

    dev_active = await repo.register_device(
        "guest-active-user",
        {"device_name": "Active Browser", "platform": "web", "device_fingerprint": "fp-act-123456789012"},
    )

    sess = await repo.create_session(
        {
            "creator_user_id": "guest-old-user",
            "creator_device_id": dev_old["id"],
            "status": "expired",
            "pairing_method": "qr",
            "expires_at": old_iso,
        }
    )
    repo.sessions[sess["id"]]["updated_at"] = old_iso

    purged = await repo.purge_stale_records(max_age_seconds=3600)
    assert purged == 2
    assert dev_old["id"] not in repo.devices
    assert "guest-old-user" not in repo.profiles
    assert sess["id"] not in repo.sessions
    assert dev_active["id"] in repo.devices


def test_concurrent_pairs_isolate_rooms_and_health_reports_metrics(client: TestClient) -> None:
    health = client.get("/health").json()
    assert health["status"] == "ok"
    assert health["store_mode"] == "in_memory"
    assert health["active_connections"] == 0

    t1 = make_jwt("user-1")
    t2 = make_jwt("user-2")
    d1 = client.post(
        "/api/v1/devices/register",
        headers={"Authorization": f"Bearer {t1}"},
        json={"name": "Net1-A", "platform": "web", "device_fingerprint": "fp-scale-1-12345678"},
    ).json()["id"]
    d2 = client.post(
        "/api/v1/devices/register",
        headers={"Authorization": f"Bearer {t2}"},
        json={"name": "Net2-A", "platform": "web", "device_fingerprint": "fp-scale-2-12345678"},
    ).json()["id"]

    # Users on different public IPs end up in separate rooms (zero cross-room noise)
    with (
        client.websocket_connect(
            f"/ws/signaling?token={t1}&device_id={d1}",
            headers={"X-Forwarded-For": "198.51.100.1"},
        ) as ws1,
        client.websocket_connect(
            f"/ws/signaling?token={t2}&device_id={d2}",
            headers={"X-Forwarded-For": "203.0.113.99"},
        ) as ws2,
    ):
        msg1 = ws1.receive_json()
        msg2 = ws2.receive_json()
        assert msg1["payload"]["devices"] == []
        assert msg2["payload"]["devices"] == []
        assert client.get("/health").json()["active_connections"] == 2

    assert client.get("/health").json()["active_connections"] == 0
