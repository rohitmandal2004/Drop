from __future__ import annotations

from typing import Annotated

from fastapi import APIRouter, Depends

from app.api.v1 import auth, devices, sessions, shares, transfers, uploads
from app.core.config import Settings, get_settings
from app.core.security import AuthenticatedUser, generate_turn_credentials, get_current_user

api_v1_router = APIRouter(prefix="/api/v1")
api_v1_router.include_router(auth.router)
api_v1_router.include_router(devices.router)
api_v1_router.include_router(sessions.router)
api_v1_router.include_router(transfers.router)
api_v1_router.include_router(uploads.router)
api_v1_router.include_router(shares.router)


@api_v1_router.get("/ice-servers", tags=["networking"])
async def get_ice_servers(
    user: Annotated[AuthenticatedUser, Depends(get_current_user)],
    settings: Annotated[Settings, Depends(get_settings)],
) -> dict[str, object]:
    return {"ice_servers": generate_turn_credentials(user.user_id, settings)}
