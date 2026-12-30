from __future__ import annotations

from typing import Literal
from pydantic import BaseModel, Field


class SessionCreateRequest(BaseModel):
    device_id: str
    pairing_method: Literal["code", "qr", "direct_invite"] = "qr"
    ttl_seconds: int = Field(default=300, ge=60, le=900)


class SessionJoinRequest(BaseModel):
    device_id: str
    pairing_code: str | None = Field(default=None, min_length=6, max_length=16)
    qr_token: str | None = Field(default=None, min_length=16, max_length=256)


class SessionDirectInviteRequest(BaseModel):
    device_id: str
    target_device_id: str


class SessionApprovalRequest(BaseModel):
    approved: bool


class SessionResponse(BaseModel):
    id: str
    creator_user_id: str
    creator_device_id: str
    peer_user_id: str | None = None
    peer_device_id: str | None = None
    peer_device_name: str | None = None
    peer_platform: str | None = None
    status: str
    pairing_method: str
    pairing_code: str | None = None
    qr_token: str | None = None
    expires_at: str
    created_at: str
