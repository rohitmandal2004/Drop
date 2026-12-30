from __future__ import annotations

import uuid
from datetime import datetime, timedelta, timezone
from pathlib import PurePosixPath
from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException, status

from app.core.config import Settings, get_settings
from app.core.deps import get_repo, get_storage
from app.core.repository import DatabaseRepository, utc_iso
from app.core.security import AuthenticatedUser, get_current_user
from app.core.storage import ObjectStorageService
from app.schemas.uploads import (
    PresignedPart,
    UploadCompleteRequest,
    UploadDownloadResponse,
    UploadInitiateRequest,
    UploadInitiateResponse,
)

router = APIRouter(prefix="/uploads", tags=["uploads"])


def _safe_filename(name: str) -> str:
    leaf = PurePosixPath(name.replace("\\", "/")).name.strip().lstrip(".")
    return leaf[:255] or "untitled"


@router.post("/initiate", response_model=UploadInitiateResponse, status_code=status.HTTP_201_CREATED)
async def initiate_upload(
    body: UploadInitiateRequest,
    user: Annotated[AuthenticatedUser, Depends(get_current_user)],
    repo: Annotated[DatabaseRepository, Depends(get_repo)],
    storage: Annotated[ObjectStorageService, Depends(get_storage)],
    settings: Annotated[Settings, Depends(get_settings)],
) -> UploadInitiateResponse:
    if not body.consent_granted:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Explicit user consent is required before initiating cloud upload",
        )
    if body.size_bytes > settings.max_cloud_file_bytes:
        raise HTTPException(
            status_code=status.HTTP_413_REQUEST_ENTITY_TOO_LARGE,
            detail="File size exceeds configured cloud upload limit",
        )

    device = await repo.get_device(body.sender_device_id)
    if not device or device["user_id"] != user.user_id:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Invalid sender device")

    safe_name = _safe_filename(body.file_name)
    transfer_id = str(uuid.uuid4())
    object_key = f"transfers/{user.user_id}/{transfer_id}/{safe_name}"
    expires_at = (datetime.now(timezone.utc) + timedelta(hours=body.ttl_hours)).isoformat()

    mp = storage.initiate_multipart_upload(
        object_key=object_key,
        size_bytes=body.size_bytes,
        mime_type=body.mime_type,
    )

    await repo.create_transfer(
        {
            "id": transfer_id,
            "session_id": body.session_id,
            "sender_user_id": user.user_id,
            "sender_device_id": body.sender_device_id,
            "transport_mode": "cloud",
            "status": "active",
            "total_files": 1,
            "total_bytes": body.size_bytes,
            "bytes_transferred": 0,
            "chunk_size": 262144,
            "file_manifest": [
                {
                    "file_id": str(uuid.uuid4()),
                    "name": safe_name,
                    "mime_type": body.mime_type,
                    "size_bytes": body.size_bytes,
                }
            ],
            "cloud_object_key": object_key,
            "cloud_upload_id": mp.upload_id,
            "is_e2ee": body.is_e2ee,
            "cloud_consent_granted_at": utc_iso(),
            "expires_at": expires_at,
        }
    )

    return UploadInitiateResponse(
        transfer_id=transfer_id,
        upload_id=mp.upload_id,
        object_key=mp.object_key,
        part_size_bytes=mp.part_size_bytes,
        parts=[
            PresignedPart(part_number=int(p["part_number"]), presigned_url=str(p["presigned_url"]))
            for p in mp.parts
        ],
        expires_at=expires_at,
    )


@router.post("/{transfer_id}/complete", response_model=UploadDownloadResponse)
async def complete_upload(
    transfer_id: str,
    body: UploadCompleteRequest,
    user: Annotated[AuthenticatedUser, Depends(get_current_user)],
    repo: Annotated[DatabaseRepository, Depends(get_repo)],
    storage: Annotated[ObjectStorageService, Depends(get_storage)],
    settings: Annotated[Settings, Depends(get_settings)],
) -> UploadDownloadResponse:
    transfer = await repo.get_transfer(transfer_id)
    if not transfer:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Transfer not found")
    if transfer["sender_user_id"] != user.user_id:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Access denied")
    if not transfer.get("cloud_object_key") or not transfer.get("cloud_upload_id"):
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Not a cloud upload")

    storage.complete_multipart_upload(
        object_key=transfer["cloud_object_key"],
        upload_id=transfer["cloud_upload_id"],
        parts=[p.model_dump() for p in body.parts],
    )

    manifest = list(transfer.get("file_manifest") or [])
    if manifest:
        manifest[0]["sha256"] = body.sha256
    file_name = manifest[0]["name"] if manifest else "download"

    await repo.update_transfer(
        transfer_id,
        {
            "status": "completed",
            "bytes_transferred": transfer["total_bytes"],
            "file_manifest": manifest,
            "completed_at": utc_iso(),
        },
    )

    url = storage.generate_download_url(transfer["cloud_object_key"], file_name)
    return UploadDownloadResponse(
        transfer_id=transfer_id,
        download_url=url,
        file_name=file_name,
        size_bytes=int(transfer["total_bytes"]),
        is_e2ee=bool(transfer.get("is_e2ee", False)),
        sha256=body.sha256,
        expires_in_seconds=settings.s3_presigned_download_ttl_seconds,
    )


@router.post("/{transfer_id}/download", response_model=UploadDownloadResponse)
async def get_download_url(
    transfer_id: str,
    user: Annotated[AuthenticatedUser, Depends(get_current_user)],
    repo: Annotated[DatabaseRepository, Depends(get_repo)],
    storage: Annotated[ObjectStorageService, Depends(get_storage)],
    settings: Annotated[Settings, Depends(get_settings)],
) -> UploadDownloadResponse:
    transfer = await repo.get_transfer(transfer_id)
    if not transfer:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Transfer not found")
    if user.user_id not in (transfer["sender_user_id"], transfer.get("receiver_user_id")):
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Access denied")
    if transfer.get("expires_at") and str(transfer["expires_at"]) < utc_iso():
        raise HTTPException(status_code=status.HTTP_410_GONE, detail="Cloud transfer expired")
    if not transfer.get("cloud_object_key"):
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="No cloud object")

    manifest = list(transfer.get("file_manifest") or [])
    file_name = manifest[0]["name"] if manifest else "download"
    sha256 = manifest[0].get("sha256") if manifest else None
    url = storage.generate_download_url(transfer["cloud_object_key"], file_name)

    return UploadDownloadResponse(
        transfer_id=transfer_id,
        download_url=url,
        file_name=file_name,
        size_bytes=int(transfer["total_bytes"]),
        is_e2ee=bool(transfer.get("is_e2ee", False)),
        sha256=sha256,
        expires_in_seconds=settings.s3_presigned_download_ttl_seconds,
    )
