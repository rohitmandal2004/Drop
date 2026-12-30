from __future__ import annotations

from pydantic import BaseModel, Field


class ShareCreateRequest(BaseModel):
    transfer_id: str
    expires_in_hours: int = Field(default=24, ge=1, le=168)
    max_downloads: int | None = Field(default=None, ge=1, le=1000)
    is_e2ee: bool = False


class ShareResponse(BaseModel):
    id: str
    transfer_id: str
    share_token: str | None = None
    share_path: str | None = None
    is_e2ee: bool
    max_downloads: int | None = None
    download_count: int
    expires_at: str
    revoked_at: str | None = None
    created_at: str


class ShareResolveResponse(BaseModel):
    transfer_id: str
    download_url: str
    file_name: str
    size_bytes: int
    is_e2ee: bool
    remaining_downloads: int | None = None
    expires_at: str
