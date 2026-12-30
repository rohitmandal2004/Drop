from __future__ import annotations

from fastapi.testclient import TestClient

from tests.conftest import make_jwt


def _register_device(client: TestClient, user_id: str, name: str, fp: str) -> tuple[dict[str, str], str]:
    headers = {"Authorization": f"Bearer {make_jwt(user_id)}"}
    resp = client.post(
        "/api/v1/devices/register",
        headers=headers,
        json={"name": name, "platform": "web", "device_fingerprint": fp},
    )
    assert resp.status_code == 201
    return headers, resp.json()["id"]


def test_pairing_code_qr_anti_replay_and_approval(client: TestClient) -> None:
    alice_headers, alice_dev = _register_device(client, "alice-id", "Alice Chrome", "fp-alice-1234567890")
    bob_headers, bob_dev = _register_device(client, "bob-id", "Bob Windows", "fp-bob-123456789012")
    eve_headers, eve_dev = _register_device(client, "eve-id", "Eve Browser", "fp-eve-123456789012")

    # Alice creates pairing session
    sess_resp = client.post(
        "/api/v1/sessions",
        headers=alice_headers,
        json={"device_id": alice_dev, "pairing_method": "qr"},
    )
    assert sess_resp.status_code == 201
    session = sess_resp.json()
    assert session["status"] == "open"
    assert len(session["pairing_code"]) == 8
    assert session["qr_token"]

    # Bob joins using QR token -> transitions to pending_approval
    join_resp = client.post(
        "/api/v1/sessions/join",
        headers=bob_headers,
        json={"device_id": bob_dev, "qr_token": session["qr_token"]},
    )
    assert join_resp.status_code == 200
    assert join_resp.json()["status"] == "pending_approval"

    # Replay attempt with the same QR token fails
    replay_resp = client.post(
        "/api/v1/sessions/join",
        headers=eve_headers,
        json={"device_id": eve_dev, "qr_token": session["qr_token"]},
    )
    assert replay_resp.status_code == 404

    # Bob cannot approve his own join; only Alice (creator) can approve
    bob_approve = client.post(
        f"/api/v1/sessions/{session['id']}/approve",
        headers=bob_headers,
        json={"approved": True},
    )
    assert bob_approve.status_code == 403

    # Alice approves -> session becomes paired
    alice_approve = client.post(
        f"/api/v1/sessions/{session['id']}/approve",
        headers=alice_headers,
        json={"approved": True},
    )
    assert alice_approve.status_code == 200
    assert alice_approve.json()["status"] == "paired"

    # Eve cannot read session metadata
    eve_get = client.get(f"/api/v1/sessions/{session['id']}", headers=eve_headers)
    assert eve_get.status_code == 403


def test_invalid_pairing_code_rejected(client: TestClient) -> None:
    bob_headers, bob_dev = _register_device(client, "bob-id", "Bob", "fp-bob-invalid-123456")
    resp = client.post(
        "/api/v1/sessions/join",
        headers=bob_headers,
        json={"device_id": bob_dev, "pairing_code": "ZZZZ9999"},
    )
    assert resp.status_code == 404
