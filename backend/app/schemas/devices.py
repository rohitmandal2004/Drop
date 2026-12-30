from __future__ import annotations

from typing import Any, Literal
from pydantic import BaseModel, Field


class DeviceRegisterRequest(BaseModel):
    name: str = Field(min_length=1, max_length=100)
    platform: Literal["web", "windows", "macos", "android", "ios"]
    device_fingerprint: str = Field(min_length=16, max_length=128)
    app_version: str | None = Field(default=None, max_length=32)
    public_key_jwk: dict[str, Any] | None = None


class DeviceResponse(BaseModel):
    id: str
    user_id: str
    device_name: str
    platform: Literal["web", "windows", "macos", "android", "ios"]
    device_fingerprint: str
    is_trusted: bool
    online: bool
    last_seen_at: str
