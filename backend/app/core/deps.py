from __future__ import annotations

from typing import Annotated

from fastapi import Depends, Request

from app.core.config import Settings, get_settings
from app.core.redis_store import RedisStore
from app.core.repository import DatabaseRepository, InMemoryRepository, SupabaseRepository
from app.core.storage import ObjectStorageService, S3StorageService


def build_repository(settings: Settings) -> DatabaseRepository:
    if settings.supabase_url and settings.supabase_service_role_key and "your-project" not in settings.supabase_url:
        from supabase import create_client

        client = create_client(settings.supabase_url, settings.supabase_service_role_key)
        return SupabaseRepository(client)
    return InMemoryRepository()


def get_repo(request: Request) -> DatabaseRepository:
    return request.app.state.repo


def get_redis(request: Request) -> RedisStore:
    return request.app.state.redis


def get_storage(
    request: Request,
    settings: Annotated[Settings, Depends(get_settings)],
) -> ObjectStorageService:
    storage = getattr(request.app.state, "storage", None)
    if storage is None:
        storage = S3StorageService(settings)
        request.app.state.storage = storage
    return storage
