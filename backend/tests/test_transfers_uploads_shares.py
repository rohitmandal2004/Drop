from __future__ import annotations

from fastapi.testclient import TestClient

from tests.conftest import FakeStorageService, make_jwt


def test_cloud_consent_upload_and_share_lifecycle(
    client: TestClient,
    storage: FakeStorageService,
) -> None:
    headers = {"Authorization": f"Bearer {make_jwt('sender-1')}"}
    dev_resp = client.post(
        "/api/v1/devices/register",
        headers=headers,
        json={"name": "Workstation", "platform": "windows", "device_fingerprint": "fp-win-123456789012"},
    )
    device_id = dev_resp.json()["id"]

    # Must refuse without explicit user consent
    denied = client.post(
        "/api/v1/uploads/initiate",
        headers=headers,
        json={
            "sender_device_id": device_id,
            "file_name": "../../report.pdf",
            "mime_type": "application/pdf",
            "size_bytes": 4096,
            "is_e2ee": True,
            "consent_granted": False,
        },
    )
    assert denied.status_code == 400

    # Initiate with consent
    init_resp = client.post(
        "/api/v1/uploads/initiate",
        headers=headers,
        json={
            "sender_device_id": device_id,
            "file_name": "../../report.pdf",
            "mime_type": "application/pdf",
            "size_bytes": 4096,
            "is_e2ee": True,
            "consent_granted": True,
        },
    )
    assert init_resp.status_code == 201
    init_data = init_resp.json()
    assert init_data["object_key"].endswith("/report.pdf")
    assert len(init_data["parts"]) == 1

    # Complete upload
    comp_resp = client.post(
        f"/api/v1/uploads/{init_data['transfer_id']}/complete",
        headers=headers,
        json={
            "parts": [{"part_number": 1, "etag": "etag-abc"}],
            "sha256": "a" * 64,
        },
    )
    assert comp_resp.status_code == 200
    assert comp_resp.json()["is_e2ee"] is True
    assert storage.completed == [init_data["object_key"]]

    # Create temporary share link (max 1 download)
    share_resp = client.post(
        "/api/v1/shares",
        headers=headers,
        json={
            "transfer_id": init_data["transfer_id"],
            "expires_in_hours": 12,
            "max_downloads": 1,
            "is_e2ee": True,
        },
    )
    assert share_resp.status_code == 201
    share = share_resp.json()
    raw_token = share["share_token"]

    # First resolution succeeds
    first_get = client.get(f"/api/v1/shares/{raw_token}")
    assert first_get.status_code == 200
    assert first_get.json()["remaining_downloads"] == 0

    # Second resolution hits download limit (410 Gone)
    second_get = client.get(f"/api/v1/shares/{raw_token}")
    assert second_get.status_code == 410

    # Revoke link
    del_resp = client.delete(f"/api/v1/shares/{share['id']}", headers=headers)
    assert del_resp.status_code == 204
