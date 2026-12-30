from __future__ import annotations

from datetime import datetime, timedelta, timezone

import pytest
from fastapi.testclient import TestClient

from app.core.repository import InMemoryRepository
from app.workers.cleanup import run_cleanup_cycle
from tests.conftest import FakeStorageService, make_jwt


def test_websocket_signaling_requires_auth_and_session_approval(client: TestClient) -> None:
    alice_token = make_jwt("alice")
    bob_token = make_jwt("bob")
    alice_headers = {"Authorization": f"Bearer {alice_token}"}
    bob_headers = {"Authorization": f"Bearer {bob_token}"}

    alice_dev = client.post(
        "/api/v1/devices/register",
        headers=alice_headers,
        json={"name": "Alice Web", "platform": "web", "device_fingerprint": "fp-ws-alice-12345678"},
    ).json()["id"]
    bob_dev = client.post(
        "/api/v1/devices/register",
        headers=bob_headers,
        json={"name": "Bob Android", "platform": "android", "device_fingerprint": "fp-ws-bob-1234567890"},
    ).json()["id"]

    sess = client.post(
        "/api/v1/sessions",
        headers=alice_headers,
        json={"device_id": alice_dev, "pairing_method": "code"},
    ).json()

    # Unpaired session SDP offer must be rejected
    with client.websocket_connect(f"/ws/signaling?token={alice_token}&device_id={alice_dev}") as ws_a:
        initial = ws_a.receive_json()
        assert initial["type"] == "nearby_devices"
        ws_a.send_json(
            {
                "type": "sdp_offer",
                "sessionId": sess["id"],
                "targetDeviceId": alice_dev,
                "payload": {"sdp": "v=0", "type": "offer"},
            }
        )
        err = ws_a.receive_json()
        assert err["type"] == "error"
        assert err["payload"]["code"] == "SESSION_NOT_PAIRED"

    # Bob joins via pairing code -> pairs immediately with zero approval needed
    join_resp = client.post(
        "/api/v1/sessions/join",
        headers=bob_headers,
        json={"device_id": bob_dev, "pairing_code": sess["pairing_code"]},
    )
    assert join_resp.status_code == 200
    assert join_resp.json()["status"] == "paired"

    with (
        client.websocket_connect(f"/ws/signaling?token={alice_token}&device_id={alice_dev}") as ws_a,
        client.websocket_connect(f"/ws/signaling?token={bob_token}&device_id={bob_dev}") as ws_b,
    ):
        # Drain initial nearby_devices room broadcasts
        for ws in (ws_a, ws_b):
            first = ws.receive_json()
            assert first["type"] == "nearby_devices"
        # ws_a also gets an updated nearby_devices when ws_b joins the room
        second_a = ws_a.receive_json()
        assert second_a["type"] == "nearby_devices"
        assert any(d["deviceId"] == bob_dev for d in second_a["payload"]["devices"])

        # Verify heartbeat works
        ws_a.send_json({"type": "heartbeat", "payload": {}})
        ack = ws_a.receive_json()
        assert ack["type"] == "heartbeat_ack"

        # Forward SDP offer Alice -> Bob
        ws_a.send_json(
            {
                "type": "sdp_offer",
                "sessionId": sess["id"],
                "targetDeviceId": bob_dev,
                "payload": {"sdp": "v=0-offer", "type": "offer"},
            }
        )
        relayed = ws_b.receive_json()
        assert relayed["type"] == "sdp_offer"
        assert relayed["fromDeviceId"] == alice_dev
        assert relayed["payload"]["sdp"] == "v=0-offer"


@pytest.mark.asyncio
async def test_cleanup_worker_deletes_expired_cloud_objects_and_shares(
    repo: InMemoryRepository,
    storage: FakeStorageService,
) -> None:
    past = (datetime.now(timezone.utc) - timedelta(hours=2)).isoformat()
    await repo.create_session(
        {
            "id": "sess-expired",
            "creator_user_id": "u1",
            "creator_device_id": "d1",
            "status": "open",
            "pairing_method": "qr",
            "expires_at": past,
        }
    )
    await repo.create_transfer(
        {
            "id": "tr-expired",
            "sender_user_id": "u1",
            "transport_mode": "cloud",
            "status": "completed",
            "total_files": 1,
            "total_bytes": 100,
            "cloud_object_key": "transfers/u1/tr-expired/old.bin",
            "expires_at": past,
        }
    )
    await repo.create_share_link(
        {
            "id": "share-expired",
            "owner_user_id": "u1",
            "transfer_id": "tr-expired",
            "token_hash": "hash-expired",
            "is_e2ee": False,
            "expires_at": past,
        }
    )

    summary = await run_cleanup_cycle(repo, storage)
    assert summary["expired_sessions"] == 1
    assert summary["expired_shares"] == 1
    assert summary["deleted_cloud_objects"] == 1
    assert storage.deleted == ["transfers/u1/tr-expired/old.bin"]


def test_public_room_and_persistent_pair_room_cross_network_discovery(client: TestClient) -> None:
    alice_token = make_jwt("alice-room")
    bob_token = make_jwt("bob-room")
    alice_headers = {"Authorization": f"Bearer {alice_token}"}
    bob_headers = {"Authorization": f"Bearer {bob_token}"}

    alice_dev = client.post(
        "/api/v1/devices/register",
        headers=alice_headers,
        json={"name": "Alice Mac", "platform": "web", "device_fingerprint": "fp-room-alice-123456"},
    ).json()["id"]
    bob_dev = client.post(
        "/api/v1/devices/register",
        headers=bob_headers,
        json={"name": "Bob 5G", "platform": "android", "device_fingerprint": "fp-room-bob-12345678"},
    ).json()["id"]

    # Simulate two completely different public IPs (different networks)
    with (
        client.websocket_connect(
            f"/ws/signaling?token={alice_token}&device_id={alice_dev}",
            headers={"X-Forwarded-For": "203.0.113.10"},
        ) as ws_a,
        client.websocket_connect(
            f"/ws/signaling?token={bob_token}&device_id={bob_dev}",
            headers={"X-Forwarded-For": "198.51.100.42"},
        ) as ws_b,
    ):
        init_a = ws_a.receive_json()
        init_b = ws_b.receive_json()
        assert init_a["payload"]["devices"] == []
        assert init_b["payload"]["devices"] == []

        # Both join Public Room "K7M4P" -> discover each other with discoverySource="room"
        ws_a.send_json({"type": "join_public_room", "payload": {"roomCode": "K7M4P"}})
        ws_a.receive_json()
        ws_b.send_json({"type": "join_public_room", "payload": {"roomCode": "k7m4p"}})
        msg_a = ws_a.receive_json()
        msg_b = ws_b.receive_json()
        assert any(
            d["deviceId"] == bob_dev and d.get("discoverySource") == "room"
            for d in msg_a["payload"]["devices"]
        )
        assert any(
            d["deviceId"] == alice_dev and d.get("discoverySource") == "room"
            for d in msg_b["payload"]["devices"]
        )

        # Bob leaves the Public Room -> no longer sees Alice
        ws_b.send_json({"type": "leave_public_room", "payload": {"roomCode": "K7M4P"}})
        after_leave_a = ws_a.receive_json()
        after_leave_b = ws_b.receive_json()
        assert after_leave_a["payload"]["devices"] == []
        assert after_leave_b["payload"]["devices"] == []

        # Both join a persistent remembered pair key -> discover each other with discoverySource="paired"
        pair_key = "a1b2c3d4e5f60718293a4b5c6d7e8f90"
        ws_a.send_json({"type": "join_pair_rooms", "payload": {"pairKeys": [pair_key]}})
        ws_a.receive_json()
        ws_b.send_json({"type": "join_pair_rooms", "payload": {"pairKeys": [pair_key]}})
        paired_a = ws_a.receive_json()
        paired_b = ws_b.receive_json()
        assert any(
            d["deviceId"] == bob_dev and d.get("discoverySource") == "paired"
            for d in paired_a["payload"]["devices"]
        )
        assert any(
            d["deviceId"] == alice_dev and d.get("discoverySource") == "paired"
            for d in paired_b["payload"]["devices"]
        )
