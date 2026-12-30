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
    client.post(
        "/api/v1/sessions/join",
        headers=bob_headers,
        json={"device_id": bob_dev, "pairing_code": sess["pairing_code"]},
    )

    # Unapproved SDP offer must be rejected
    with client.websocket_connect(f"/ws/signaling?token={alice_token}&device_id={alice_dev}") as ws_a:
        initial = ws_a.receive_json()
        assert initial["type"] == "nearby_devices"
        ws_a.send_json(
            {
                "type": "sdp_offer",
                "sessionId": sess["id"],
                "targetDeviceId": bob_dev,
                "payload": {"sdp": "v=0", "type": "offer"},
            }
        )
        err = ws_a.receive_json()
        assert err["type"] == "error"
        assert err["payload"]["code"] == "SESSION_NOT_PAIRED"

    # Approve session, then connect both peers and exchange SDP offer
    client.post(
        f"/api/v1/sessions/{sess['id']}/approve",
        headers=alice_headers,
        json={"approved": True},
    )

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
