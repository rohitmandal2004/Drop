from __future__ import annotations

from pydantic import BaseModel, Field


class UploadInitiateRequest(BaseModel):
    session_id: str | None = None
    sender_device_id: str
    file_name: str = Field(min_length=1, max_length=255)
    mime_type: str = Field(default="application/octet-stream", max_length=255)
    size_bytes: int = Field(gt=0)
    is_e2ee: bool = False
    consent_granted: bool
    ttl_hours: int = Field(default=24, ge=1, le=168)


class PresignedPart(BaseModel):
    part_number: int
    presigned_url: str


class UploadInitiateResponse(BaseModel):
    transfer_id: str
    upload_id: str
    object_key: str
    part_size_bytes: int
    parts: list[PresignedPart]
    expires_at: str


class CompletedPartInput(BaseModel):
    part_number: int = Field(ge=1)
    etag: str = Field(min_length=1, max_length=256)


class UploadCompleteRequest(BaseModel):
    parts: list[CompletedPartInput] = Field(min_length=1)
    sha256: str = Field(min_length=64, max_length=64)


class UploadDownloadResponse(BaseModel):
    transfer_id: str
    download_url: str
    file_name: str
    size_bytes: int
    is_e2ee: bool
    sha256: str | None = None
    expires_in_seconds: int
