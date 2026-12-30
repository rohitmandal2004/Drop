from __future__ import annotations

from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException, status

from app.core.deps import get_repo
from app.core.repository import DatabaseRepository, utc_iso
from app.core.security import AuthenticatedUser, get_current_user
from app.schemas.transfers import (
    TransferCreateRequest,
    TransferResponse,
    TransferUpdateRequest,
)

router = APIRouter(prefix="/transfers", tags=["transfers"])


def _to_response(row: dict) -> TransferResponse:
    return TransferResponse(
        id=row["id"],
        session_id=row.get("session_id"),
        sender_user_id=row["sender_user_id"],
        sender_device_id=row.get("sender_device_id"),
        receiver_user_id=row.get("receiver_user_id"),
        receiver_device_id=row.get("receiver_device_id"),
        transport_mode=row["transport_mode"],
        status=row["status"],
        total_files=int(row["total_files"]),
        total_bytes=int(row["total_bytes"]),
        bytes_transferred=int(row.get("bytes_transferred", 0)),
        chunk_size=int(row.get("chunk_size", 262144)),
        file_manifest=list(row.get("file_manifest") or []),
        is_e2ee=bool(row.get("is_e2ee", False)),
        cloud_object_key=row.get("cloud_object_key"),
        expires_at=str(row["expires_at"]) if row.get("expires_at") else None,
        created_at=str(row["created_at"]),
        updated_at=str(row["updated_at"]),
    )


@router.post("", response_model=TransferResponse, status_code=status.HTTP_201_CREATED)
async def create_transfer(
    body: TransferCreateRequest,
    user: Annotated[AuthenticatedUser, Depends(get_current_user)],
    repo: Annotated[DatabaseRepository, Depends(get_repo)],
) -> TransferResponse:
    sender_device = await repo.get_device(body.sender_device_id)
    if not sender_device or sender_device["user_id"] != user.user_id:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Invalid sender device")

    if body.transport_mode == "cloud" and not body.cloud_consent_granted:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Explicit cloud consent is required for cloud transfers",
        )

    receiver_user_id: str | None = None
    if body.session_id:
        session = await repo.get_session(body.session_id)
        if not session or user.user_id not in (
            session["creator_user_id"],
            session.get("peer_user_id"),
        ):
            raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Invalid session")
        receiver_user_id = (
            session.get("peer_user_id")
            if session["creator_user_id"] == user.user_id
            else session["creator_user_id"]
        )

    record = await repo.create_transfer(
        {
            "session_id": body.session_id,
            "sender_user_id": user.user_id,
            "sender_device_id": body.sender_device_id,
            "receiver_user_id": receiver_user_id,
            "receiver_device_id": body.receiver_device_id,
            "transport_mode": body.transport_mode,
            "status": "pending",
            "total_files": len(body.files),
            "total_bytes": body.total_bytes,
            "bytes_transferred": 0,
            "chunk_size": body.chunk_size,
            "file_manifest": [f.model_dump() for f in body.files],
            "is_e2ee": body.is_e2ee,
            "cloud_consent_granted_at": utc_iso() if body.cloud_consent_granted else None,
        }
    )
    return _to_response(record)


@router.get("", response_model=list[TransferResponse])
async def list_transfers(
    user: Annotated[AuthenticatedUser, Depends(get_current_user)],
    repo: Annotated[DatabaseRepository, Depends(get_repo)],
) -> list[TransferResponse]:
    rows = await repo.list_transfers(user.user_id)
    return [_to_response(r) for r in rows]


@router.patch("/{transfer_id}", response_model=TransferResponse)
async def update_transfer(
    transfer_id: str,
    body: TransferUpdateRequest,
    user: Annotated[AuthenticatedUser, Depends(get_current_user)],
    repo: Annotated[DatabaseRepository, Depends(get_repo)],
) -> TransferResponse:
    existing = await repo.get_transfer(transfer_id)
    if not existing:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Transfer not found")
    if user.user_id not in (existing["sender_user_id"], existing.get("receiver_user_id")):
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Access denied")

    patch: dict[str, object] = {}
    if body.status is not None:
        patch["status"] = body.status
        if body.status == "completed":
            patch["completed_at"] = utc_iso()
    if body.bytes_transferred is not None:
        if body.bytes_transferred > int(existing["total_bytes"]):
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="bytes_transferred cannot exceed total_bytes",
            )
        patch["bytes_transferred"] = body.bytes_transferred
    if body.error_code is not None:
        patch["error_code"] = body.error_code
    if body.error_message is not None:
        patch["error_message"] = body.error_message

    updated = await repo.update_transfer(transfer_id, patch)
    assert updated is not None
    return _to_response(updated)
