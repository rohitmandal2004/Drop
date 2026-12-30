from __future__ import annotations

from fastapi.testclient import TestClient

from tests.conftest import make_jwt


def test_unauthenticated_requests_rejected(client: TestClient) -> None:
    assert client.get("/api/v1/devices").status_code == 401
    assert client.get("/api/v1/transfers").status_code == 401
    assert client.get("/api/v1/ice-servers").status_code == 401


def test_guest_session_issues_valid_token(client: TestClient) -> None:
    guest_resp = client.post("/api/v1/auth/guest")
    assert guest_resp.status_code == 200
    data = guest_resp.json()
    assert data["user_id"].startswith("guest-")
    assert data["access_token"]

    headers = {"Authorization": f"Bearer {data['access_token']}"}
    assert client.get("/api/v1/devices", headers=headers).status_code == 200


def test_device_register_list_delete_and_ice_servers(client: TestClient) -> None:
    token = make_jwt("user-1")
    headers = {"Authorization": f"Bearer {token}"}

    reg = client.post(
        "/api/v1/devices/register",
        headers=headers,
        json={
            "name": "Pixel 9 Pro",
            "platform": "android",
            "device_fingerprint": "fp-android-1234567890",
            "app_version": "0.1.0",
        },
    )
    assert reg.status_code == 201
    device = reg.json()
    assert device["device_name"] == "Pixel 9 Pro"
    assert device["platform"] == "android"

    listed = client.get("/api/v1/devices", headers=headers)
    assert listed.status_code == 200
    assert len(listed.json()) == 1

    ice = client.get("/api/v1/ice-servers", headers=headers)
    assert ice.status_code == 200
    servers = ice.json()["ice_servers"]
    assert any("turn:turn.droplink.test:3478" in s["urls"] for s in servers if "username" in s)

    deleted = client.delete(f"/api/v1/devices/{device['id']}", headers=headers)
    assert deleted.status_code == 204
    assert client.get("/api/v1/devices", headers=headers).json() == []


def test_device_register_supports_ios_macos_windows_android(client: TestClient) -> None:
    token = make_jwt("user-cross-os")
    headers = {"Authorization": f"Bearer {token}"}

    for platform, name in [
        ("ios", "iPhone Safari"),
        ("android", "Pixel Chrome"),
        ("windows", "Windows Edge"),
        ("macos", "macOS Safari"),
    ]:
        reg = client.post(
            "/api/v1/devices/register",
            headers=headers,
            json={
                "name": name,
                "platform": platform,
                "device_fingerprint": f"fp-{platform}-1234567890",
                "app_version": "0.1.0",
            },
        )
        assert reg.status_code == 201
        assert reg.json()["platform"] == platform
