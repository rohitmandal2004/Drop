from __future__ import annotations

from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException, status

from app.core.deps import get_redis, get_repo
from app.core.redis_store import RedisStore
from app.core.repository import DatabaseRepository
from app.core.security import AuthenticatedUser, get_current_user
from app.schemas.devices import DeviceRegisterRequest, DeviceResponse

router = APIRouter(prefix="/devices", tags=["devices"])


@router.post("/register", response_model=DeviceResponse, status_code=status.HTTP_201_CREATED)
async def register_device(
    body: DeviceRegisterRequest,
    user: Annotated[AuthenticatedUser, Depends(get_current_user)],
    repo: Annotated[DatabaseRepository, Depends(get_repo)],
    redis_store: Annotated[RedisStore, Depends(get_redis)],
) -> DeviceResponse:
    record = await repo.register_device(
        user.user_id,
        {
            "device_name": body.name.strip(),
            "platform": body.platform,
            "device_fingerprint": body.device_fingerprint.strip(),
            "app_version": body.app_version,
            "public_key_jwk": body.public_key_jwk,
        },
    )
    online = await redis_store.is_device_online(record["id"])
    return DeviceResponse(
        id=record["id"],
        user_id=record["user_id"],
        device_name=record["device_name"],
        platform=record["platform"],
        device_fingerprint=record["device_fingerprint"],
        is_trusted=bool(record.get("is_trusted", True)),
        online=online,
        last_seen_at=str(record["last_seen_at"]),
    )


@router.get("", response_model=list[DeviceResponse])
async def list_devices(
    user: Annotated[AuthenticatedUser, Depends(get_current_user)],
    repo: Annotated[DatabaseRepository, Depends(get_repo)],
    redis_store: Annotated[RedisStore, Depends(get_redis)],
) -> list[DeviceResponse]:
    rows = await repo.list_devices(user.user_id)
    results: list[DeviceResponse] = []
    for row in rows:
        online = await redis_store.is_device_online(row["id"])
        results.append(
            DeviceResponse(
                id=row["id"],
                user_id=row["user_id"],
                device_name=row["device_name"],
                platform=row["platform"],
                device_fingerprint=row["device_fingerprint"],
                is_trusted=bool(row.get("is_trusted", True)),
                online=online,
                last_seen_at=str(row["last_seen_at"]),
            )
        )
    return results


@router.delete("/{device_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_device(
    device_id: str,
    user: Annotated[AuthenticatedUser, Depends(get_current_user)],
    repo: Annotated[DatabaseRepository, Depends(get_repo)],
    redis_store: Annotated[RedisStore, Depends(get_redis)],
) -> None:
    deleted = await repo.delete_device(user.user_id, device_id)
    if not deleted:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Device not found")
    await redis_store.set_device_offline(device_id)
