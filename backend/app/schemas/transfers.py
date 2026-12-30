from __future__ import annotations

from typing import Any, Literal
from pydantic import BaseModel, Field


class TransferFileItem(BaseModel):
    file_id: str
    name: str = Field(min_length=1, max_length=255)
    mime_type: str = Field(default="application/octet-stream", max_length=255)
    size_bytes: int = Field(ge=0)
    sha256: str | None = Field(default=None, min_length=64, max_length=64)


class TransferCreateRequest(BaseModel):
    session_id: str | None = None
    sender_device_id: str
    receiver_device_id: str | None = None
    transport_mode: Literal["p2p", "turn", "cloud"]
    total_bytes: int = Field(ge=0)
    chunk_size: int = Field(default=262144, ge=65536, le=1048576)
    files: list[TransferFileItem] = Field(min_length=1, max_length=1000)
    is_e2ee: bool = False
    cloud_consent_granted: bool = False


class TransferUpdateRequest(BaseModel):
    status: Literal[
        "pending",
        "negotiating",
        "awaiting_consent",
        "active",
        "paused",
        "completed",
        "failed",
        "cancelled",
    ] | None = None
    bytes_transferred: int | None = Field(default=None, ge=0)
    error_code: str | None = Field(default=None, max_length=64)
    error_message: str | None = Field(default=None, max_length=500)


class TransferResponse(BaseModel):
    id: str
    session_id: str | None = None
    sender_user_id: str
    sender_device_id: str | None = None
    receiver_user_id: str | None = None
    receiver_device_id: str | None = None
    transport_mode: str
    status: str
    total_files: int
    total_bytes: int
    bytes_transferred: int
    chunk_size: int
    file_manifest: list[dict[str, Any]]
    is_e2ee: bool
    cloud_object_key: str | None = None
    expires_at: str | None = None
    created_at: str
    updated_at: str
