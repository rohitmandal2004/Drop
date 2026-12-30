from __future__ import annotations

import uuid
from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException, Request, status

from app.core.config import Settings, get_settings
from app.core.deps import get_redis
from app.core.redis_store import RedisStore
from app.core.security import create_guest_jwt

router = APIRouter(prefix="/auth", tags=["auth"])


@router.post("/guest")
async def create_guest_session(
    request: Request,
    redis_store: Annotated[RedisStore, Depends(get_redis)],
    settings: Annotated[Settings, Depends(get_settings)],
) -> dict[str, object]:
    client_ip = request.client.host if request.client else "unknown"
    allowed = await redis_store.check_rate_limit(
        "guest_auth", client_ip, settings.rate_limit_api_per_minute
    )
    if not allowed:
        raise HTTPException(
            status_code=status.HTTP_429_TOO_MANY_REQUESTS,
            detail="Rate limit exceeded",
        )

    guest_id = f"guest-{uuid.uuid4()}"
    ttl = 86400
    token = create_guest_jwt(guest_id, settings, ttl_seconds=ttl)
    return {
        "access_token": token,
        "user_id": guest_id,
        "expires_in": ttl,
    }
