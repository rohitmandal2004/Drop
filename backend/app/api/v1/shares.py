from __future__ import annotations

import secrets
from datetime import datetime, timedelta, timezone
from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException, status

from app.core.deps import get_repo, get_storage
from app.core.repository import DatabaseRepository, utc_iso
from app.core.security import AuthenticatedUser, get_current_user, hash_token
from app.core.storage import ObjectStorageService
from app.schemas.shares import ShareCreateRequest, ShareResolveResponse, ShareResponse

router = APIRouter(prefix="/shares", tags=["shares"])


@router.post("", response_model=ShareResponse, status_code=status.HTTP_201_CREATED)
async def create_share_link(
    body: ShareCreateRequest,
    user: Annotated[AuthenticatedUser, Depends(get_current_user)],
    repo: Annotated[DatabaseRepository, Depends(get_repo)],
) -> ShareResponse:
    transfer = await repo.get_transfer(body.transfer_id)
    if not transfer:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Transfer not found")
    if transfer["sender_user_id"] != user.user_id:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Access denied")
    if transfer["transport_mode"] != "cloud" or not transfer.get("cloud_object_key"):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Temporary share links require a completed cloud transfer",
        )

    raw_token = secrets.token_urlsafe(24)
    expires_at = (
        datetime.now(timezone.utc) + timedelta(hours=body.expires_in_hours)
    ).isoformat()

    record = await repo.create_share_link(
        {
            "owner_user_id": user.user_id,
            "transfer_id": body.transfer_id,
            "token_hash": hash_token(raw_token),
            "is_e2ee": body.is_e2ee,
            "max_downloads": body.max_downloads,
            "expires_at": expires_at,
        }
    )

    return ShareResponse(
        id=record["id"],
        transfer_id=record["transfer_id"],
        share_token=raw_token,
        share_path=f"/s/{raw_token}",
        is_e2ee=bool(record["is_e2ee"]),
        max_downloads=record.get("max_downloads"),
        download_count=int(record["download_count"]),
        expires_at=str(record["expires_at"]),
        revoked_at=record.get("revoked_at"),
        created_at=str(record["created_at"]),
    )


@router.get("", response_model=list[ShareResponse])
async def list_share_links(
    user: Annotated[AuthenticatedUser, Depends(get_current_user)],
    repo: Annotated[DatabaseRepository, Depends(get_repo)],
) -> list[ShareResponse]:
    rows = await repo.list_shares(user.user_id)
    return [
        ShareResponse(
            id=r["id"],
            transfer_id=r["transfer_id"],
            is_e2ee=bool(r["is_e2ee"]),
            max_downloads=r.get("max_downloads"),
            download_count=int(r["download_count"]),
            expires_at=str(r["expires_at"]),
            revoked_at=r.get("revoked_at"),
            created_at=str(r["created_at"]),
        )
        for r in rows
    ]


@router.get("/{raw_token}", response_model=ShareResolveResponse)
async def resolve_share_link(
    raw_token: str,
    repo: Annotated[DatabaseRepository, Depends(get_repo)],
    storage: Annotated[ObjectStorageService, Depends(get_storage)],
) -> ShareResolveResponse:
    share = await repo.get_share_by_hash(hash_token(raw_token))
    if not share:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Share link not found")
    if share.get("revoked_at") is not None:
        raise HTTPException(status_code=status.HTTP_410_GONE, detail="Share link revoked")
    if str(share["expires_at"]) < utc_iso():
        raise HTTPException(status_code=status.HTTP_410_GONE, detail="Share link expired")

    max_dl = share.get("max_downloads")
    current_dl = int(share["download_count"])
    if max_dl is not None and current_dl >= int(max_dl):
        raise HTTPException(
            status_code=status.HTTP_410_GONE,
            detail="Share link download limit reached",
        )

    transfer = await repo.get_transfer(share["transfer_id"])
    if not transfer or not transfer.get("cloud_object_key"):
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Shared object unavailable")

    new_count = current_dl + 1
    await repo.update_share(share["id"], {"download_count": new_count})

    manifest = list(transfer.get("file_manifest") or [])
    file_name = manifest[0]["name"] if manifest else "download"
    url = storage.generate_download_url(transfer["cloud_object_key"], file_name)
    remaining = int(max_dl) - new_count if max_dl is not None else None

    return ShareResolveResponse(
        transfer_id=transfer["id"],
        download_url=url,
        file_name=file_name,
        size_bytes=int(transfer["total_bytes"]),
        is_e2ee=bool(share["is_e2ee"]),
        remaining_downloads=remaining,
        expires_at=str(share["expires_at"]),
    )


@router.delete("/{share_id}", status_code=status.HTTP_204_NO_CONTENT)
async def revoke_share_link(
    share_id: str,
    user: Annotated[AuthenticatedUser, Depends(get_current_user)],
    repo: Annotated[DatabaseRepository, Depends(get_repo)],
) -> None:
    share = await repo.get_share_by_id(share_id)
    if not share:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Share link not found")
    if share["owner_user_id"] != user.user_id:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Access denied")
    await repo.update_share(share_id, {"revoked_at": utc_iso()})
