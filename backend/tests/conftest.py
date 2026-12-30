from __future__ import annotations

import os
import time
from typing import Iterator

import jwt
import pytest
from fastapi.testclient import TestClient

from app.core.config import get_settings
from app.core.redis_store import RedisStore
from app.core.repository import InMemoryRepository
from app.core.storage import MultipartUploadInit
from app.main import create_app


TEST_JWT_SECRET = "test-super-secret-supabase-jwt-key-32bytes"


class FakeStorageService:
    def __init__(self) -> None:
        self.initiated: list[str] = []
        self.completed: list[str] = []
        self.deleted: list[str] = []

    def initiate_multipart_upload(
        self, object_key: str, size_bytes: int, mime_type: str
    ) -> MultipartUploadInit:
        self.initiated.append(object_key)
        return MultipartUploadInit(
            upload_id="upload-123",
            object_key=object_key,
            part_size_bytes=8 * 1024 * 1024,
            parts=[{"part_number": 1, "presigned_url": f"https://s3.mock/put/{object_key}"}],
        )

    def complete_multipart_upload(
        self, object_key: str, upload_id: str, parts: list[dict[str, object]]
    ) -> None:
        self.completed.append(object_key)

    def abort_multipart_upload(self, object_key: str, upload_id: str) -> None:
        pass

    def generate_download_url(self, object_key: str, filename: str) -> str:
        return f"https://s3.mock/get/{object_key}?filename={filename}"

    def delete_object(self, object_key: str) -> None:
        self.deleted.append(object_key)


def make_jwt(user_id: str, email: str = "user@droplink.test", ttl: int = 3600) -> str:
    now = int(time.time())
    return jwt.encode(
        {
            "sub": user_id,
            "email": email,
            "role": "authenticated",
            "aud": "authenticated",
            "exp": now + ttl,
        },
        TEST_JWT_SECRET,
        algorithm="HS256",
    )


@pytest.fixture()
def test_env(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("SUPABASE_JWT_SECRET", TEST_JWT_SECRET)
    monkeypatch.setenv("TURN_SHARED_SECRET", "turn-test-secret-key")
    monkeypatch.setenv("TURN_URLS", "turn:turn.droplink.test:3478")
    get_settings.cache_clear()


@pytest.fixture()
def storage() -> FakeStorageService:
    return FakeStorageService()


@pytest.fixture()
def repo() -> InMemoryRepository:
    return InMemoryRepository()


@pytest.fixture()
def redis_store() -> RedisStore:
    return RedisStore(None)


@pytest.fixture()
def client(
    test_env: None,
    repo: InMemoryRepository,
    redis_store: RedisStore,
    storage: FakeStorageService,
) -> Iterator[TestClient]:
    app = create_app(
        repo=repo,
        redis_store=redis_store,
        storage=storage,
        enable_cleanup_worker=False,
    )
    with TestClient(app) as tc:
        yield tc
