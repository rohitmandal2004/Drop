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


def test_ipv6_same_prefix_and_dual_stack_room_hint_and_live_rename(client: TestClient) -> None:
    t_laptop = make_jwt("laptop-user")
    t_android = make_jwt("android-user")

    d_laptop = client.post(
        "/api/v1/devices/register",
        headers={"Authorization": f"Bearer {t_laptop}"},
        json={
            "name": "Windows Chrome",
            "platform": "windows",
            "device_fingerprint": "fp-laptop-dual-1234",
        },
    ).json()["id"]
    d_android = client.post(
        "/api/v1/devices/register",
        headers={"Authorization": f"Bearer {t_android}"},
        json={
            "name": "Android Chrome",
            "platform": "android",
            "device_fingerprint": "fp-android-dual-5678",
        },
    ).json()["id"]

    # 1. Both on same Wi-Fi IPv6 /64 prefix with DIFFERENT /128 host IDs must see each other
    with (
        client.websocket_connect(
            f"/ws/signaling?token={t_laptop}&device_id={d_laptop}",
            headers={"X-Forwarded-For": "2401:4900:1c2a:8b10:1111:2222:3333:4444"},
        ) as ws_l,
        client.websocket_connect(
            f"/ws/signaling?token={t_android}&device_id={d_android}",
            headers={"X-Forwarded-For": "2401:4900:1c2a:8b10:aaaa:bbbb:cccc:dddd"},
        ) as ws_a,
    ):
        assert ws_l.receive_json()["type"] == "nearby_devices"
        assert ws_a.receive_json()["type"] == "nearby_devices"
        update_l = ws_l.receive_json()
        assert any(
            d["deviceId"] == d_android and d["platform"] == "android"
            for d in update_l["payload"]["devices"]
        )

    # 2. Laptop on IPv4 + Android on IPv6 on same Wi-Fi bridge via STUN room_hint + live rename
    d_laptop_2 = client.post(
        "/api/v1/devices/register",
        headers={"Authorization": f"Bearer {t_laptop}"},
        json={
            "name": "Windows Chrome 2",
            "platform": "windows",
            "device_fingerprint": "fp-laptop-dual-9999",
        },
    ).json()["id"]
    d_android_2 = client.post(
        "/api/v1/devices/register",
        headers={"Authorization": f"Bearer {t_android}"},
        json={
            "name": "Android Chrome 2",
            "platform": "android",
            "device_fingerprint": "fp-android-dual-8888",
        },
    ).json()["id"]

    with (
        client.websocket_connect(
            f"/ws/signaling?token={t_laptop}&device_id={d_laptop_2}",
            headers={"X-Forwarded-For": "49.36.12.88"},
        ) as ws_l,
        client.websocket_connect(
            f"/ws/signaling?token={t_android}&device_id={d_android_2}",
            headers={"X-Forwarded-For": "2401:4900:1c2a:9999:aaaa:bbbb:cccc:dddd"},
        ) as ws_a,
    ):
        assert ws_l.receive_json()["payload"]["devices"] == []
        assert ws_a.receive_json()["payload"]["devices"] == []

        # Android sends STUN public IPv4 hint matching Laptop's public IPv4
        ws_a.send_json({"type": "room_hint", "payload": {"publicIpv4": "49.36.12.88"}})
        seen_by_laptop = ws_l.receive_json()
        assert any(d["deviceId"] == d_android_2 for d in seen_by_laptop["payload"]["devices"])

        # Android renames itself and Laptop receives updated name immediately
        ws_a.send_json({"type": "device_rename", "payload": {"name": "Rohit's Pixel"}})
        renamed_for_laptop = ws_l.receive_json()
        assert any(
            d["deviceId"] == d_android_2 and d["name"] == "Rohit's Pixel"
            for d in renamed_for_laptop["payload"]["devices"]
        )


def test_paired_websocket_relays_large_transfer_control_chunks(client: TestClient) -> None:
    t1 = make_jwt("relay-alice")
    t2 = make_jwt("relay-bob")
    d1 = client.post(
        "/api/v1/devices/register",
        headers={"Authorization": f"Bearer {t1}"},
        json={"name": "Alice Relay", "platform": "windows", "device_fingerprint": "fp-relay-alice-1234"},
    ).json()["id"]
    d2 = client.post(
        "/api/v1/devices/register",
        headers={"Authorization": f"Bearer {t2}"},
        json={"name": "Bob Relay", "platform": "android", "device_fingerprint": "fp-relay-bob-123456"},
    ).json()["id"]

    sess = client.post(
        "/api/v1/sessions/invite",
        headers={"Authorization": f"Bearer {t1}"},
        json={"device_id": d1, "target_device_id": d2},
    ).json()
    assert sess["status"] == "paired"

    large_b64 = "A" * 120_000
    with (
        client.websocket_connect(f"/ws/signaling?token={t1}&device_id={d1}") as ws1,
        client.websocket_connect(f"/ws/signaling?token={t2}&device_id={d2}") as ws2,
    ):
        ws1.receive_json()
        ws2.receive_json()
        ws1.receive_json()

        ws1.send_json(
            {
                "type": "transfer_control",
                "sessionId": sess["id"],
                "targetDeviceId": d2,
                "payload": {"relayKind": "bin", "b64": large_b64},
            }
        )
        relayed = ws2.receive_json()
        assert relayed["type"] == "transfer_control"
        assert relayed["payload"]["relayKind"] == "bin"
        assert len(relayed["payload"]["b64"]) == 120_000

        # presence_ping re-syncs nearby_devices automatically
        ws1.send_json({"type": "presence_ping", "payload": {}})
        refreshed = ws1.receive_json()
        assert refreshed["type"] == "nearby_devices"
        assert any(d["deviceId"] == d2 for d in refreshed["payload"]["devices"])

