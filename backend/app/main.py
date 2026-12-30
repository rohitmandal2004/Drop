from __future__ import annotations

import asyncio
import contextlib
from contextlib import asynccontextmanager
from typing import AsyncIterator

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
from fastapi.middleware.gzip import GZipMiddleware

from app.api.v1.router import api_v1_router
from app.core.config import get_settings
from app.core.deps import build_repository
from app.core.logging import configure_logging
from app.core.redis_store import RedisStore
from app.core.repository import DatabaseRepository
from app.core.storage import ObjectStorageService, S3StorageService
from app.signaling.gateway import signaling_router
from app.workers.cleanup import cleanup_loop


def create_app(
    *,
    repo: DatabaseRepository | None = None,
    redis_store: RedisStore | None = None,
    storage: ObjectStorageService | None = None,
    enable_cleanup_worker: bool = True,
) -> FastAPI:
    settings = get_settings()
    configure_logging(settings.droplink_env)

    @asynccontextmanager
    async def lifespan(app: FastAPI) -> AsyncIterator[None]:
        app.state.redis = redis_store or await RedisStore.from_url(settings.redis_url)
        app.state.repo = repo or build_repository(settings, app.state.redis)
        app.state.storage = storage or S3StorageService(settings)
        app.state.active_ws_connections = 0

        cleanup_task: asyncio.Task[None] | None = None
        if enable_cleanup_worker:
            cleanup_task = asyncio.create_task(
                cleanup_loop(app.state.repo, app.state.storage, app.state.redis)
            )
        try:
            yield
        finally:
            if cleanup_task is not None:
                cleanup_task.cancel()
                with contextlib.suppress(asyncio.CancelledError):
                    await cleanup_task
            if redis_store is None:
                await app.state.redis.close()

    app = FastAPI(
        title="DropLink API",
        version="0.1.0",
        description="DropLink control plane, pairing, presigned storage, and WebRTC signaling.",
        lifespan=lifespan,
    )

    app.add_middleware(GZipMiddleware, minimum_size=1024)
    app.add_middleware(
        CORSMiddleware,
        allow_origins=settings.cors_origin_list,
        allow_credentials=True,
        allow_methods=["*"],
        allow_headers=["*"],
    )

    app.include_router(api_v1_router)
    app.include_router(signaling_router)

    @app.get("/health", tags=["system"])
    async def health() -> dict[str, object]:
        redis_obj = getattr(app.state, "redis", None)
        return {
            "status": "ok",
            "service": "droplink-backend",
            "environment": settings.droplink_env,
            "store_mode": "redis" if (redis_obj and redis_obj.is_redis_connected) else "in_memory",
            "active_connections": getattr(app.state, "active_ws_connections", 0),
        }

    return app


app = create_app()
