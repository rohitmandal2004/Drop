from __future__ import annotations

from datetime import datetime, timedelta, timezone
from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException, status

from app.core.config import Settings, get_settings
from app.core.deps import get_redis, get_repo
from app.core.redis_store import RedisStore
from app.core.repository import DatabaseRepository, utc_iso
from app.core.security import (
    AuthenticatedUser,
    generate_pairing_code,
    generate_qr_token,
    get_current_user,
    hash_token,
)
from app.schemas.sessions import (
    SessionApprovalRequest,
    SessionCreateRequest,
    SessionDirectInviteRequest,
    SessionJoinRequest,
    SessionResponse,
)

router = APIRouter(prefix="/sessions", tags=["sessions"])


def _normalize_code(raw: str) -> str:
    return raw.upper().replace("-", "").replace(" ", "").strip()


@router.post("", response_model=SessionResponse, status_code=status.HTTP_201_CREATED)
async def create_session(
    body: SessionCreateRequest,
    user: Annotated[AuthenticatedUser, Depends(get_current_user)],
    repo: Annotated[DatabaseRepository, Depends(get_repo)],
    redis_store: Annotated[RedisStore, Depends(get_redis)],
    settings: Annotated[Settings, Depends(get_settings)],
) -> SessionResponse:
    allowed = await redis_store.check_rate_limit(
        "pairing_create", user.user_id, settings.rate_limit_pairing_per_minute
    )
    if not allowed:
        raise HTTPException(
            status_code=status.HTTP_429_TOO_MANY_REQUESTS,
            detail="Too many pairing sessions created",
        )

    device = await repo.get_device(body.device_id)
    if not device or device["user_id"] != user.user_id:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Invalid device")

    ttl = min(body.ttl_seconds, settings.qr_token_ttl_seconds if body.pairing_method == "qr" else settings.pairing_code_ttl_seconds)
    expires_at = (datetime.now(timezone.utc) + timedelta(seconds=ttl)).isoformat()

    session = await repo.create_session(
        {
            "creator_user_id": user.user_id,
            "creator_device_id": device["id"],
            "status": "open",
            "pairing_method": body.pairing_method,
            "expires_at": expires_at,
        }
    )

    pairing_code = generate_pairing_code()
    qr_token = generate_qr_token()

    invite_payload = {
        "session_id": session["id"],
        "creator_user_id": user.user_id,
        "creator_device_id": device["id"],
        "expires_at": expires_at,
    }
    await redis_store.store_pairing_code(pairing_code, invite_payload, ttl)
    await redis_store.store_qr_token(hash_token(qr_token), invite_payload, ttl)

    return SessionResponse(
        id=session["id"],
        creator_user_id=session["creator_user_id"],
        creator_device_id=session["creator_device_id"],
        status=session["status"],
        pairing_method=session["pairing_method"],
        pairing_code=pairing_code,
        qr_token=qr_token,
        expires_at=session["expires_at"],
        created_at=str(session["created_at"]),
    )


@router.post("/join", response_model=SessionResponse)
async def join_session(
    body: SessionJoinRequest,
    user: Annotated[AuthenticatedUser, Depends(get_current_user)],
    repo: Annotated[DatabaseRepository, Depends(get_repo)],
    redis_store: Annotated[RedisStore, Depends(get_redis)],
    settings: Annotated[Settings, Depends(get_settings)],
) -> SessionResponse:
    allowed = await redis_store.check_rate_limit(
        "pairing_join", user.user_id, settings.rate_limit_pairing_per_minute
    )
    if not allowed:
        raise HTTPException(
            status_code=status.HTTP_429_TOO_MANY_REQUESTS,
            detail="Pairing attempt rate limit exceeded",
        )

    if not body.pairing_code and not body.qr_token:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Provide pairing_code or qr_token",
        )

    peer_device = await repo.get_device(body.device_id)
    if not peer_device or peer_device["user_id"] != user.user_id:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Invalid peer device")

    # Atomic single-use consumption prevents replay attacks
    invite = None
    if body.qr_token:
        invite = await redis_store.consume_qr_token(hash_token(body.qr_token.strip()))
    elif body.pairing_code:
        invite = await redis_store.consume_pairing_code(_normalize_code(body.pairing_code))

    if not invite:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Invalid, expired, or already used pairing invitation",
        )

    session = await repo.get_session(invite["session_id"])
    if not session or session["status"] != "open":
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Pairing session is no longer open",
        )

    if await repo.is_device_blocked(
        session["creator_user_id"], peer_device["device_fingerprint"]
    ):
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Device is blocked")

    now_iso = utc_iso()
    updated = await repo.update_session(
        session["id"],
        {
            "peer_user_id": user.user_id,
            "peer_device_id": peer_device["id"],
            "status": "paired",
            "approved_at": now_iso,
        },
    )
    assert updated is not None

    creator_device = await repo.get_device(session["creator_device_id"])

    await redis_store.publish_device_signal(
        session["creator_device_id"],
        {
            "type": "pairing_approved",
            "sessionId": session["id"],
            "fromDeviceId": peer_device["id"],
            "targetDeviceId": session["creator_device_id"],
            "timestamp": now_iso,
            "payload": {
                "approved": True,
                "peerDeviceId": peer_device["id"],
                "peerDeviceName": peer_device["device_name"],
                "peerPlatform": peer_device["platform"],
            },
        },
    )

    return SessionResponse(
        id=updated["id"],
        creator_user_id=updated["creator_user_id"],
        creator_device_id=updated["creator_device_id"],
        peer_user_id=updated.get("peer_user_id"),
        peer_device_id=updated.get("peer_device_id"),
        peer_device_name=creator_device["device_name"] if creator_device else None,
        peer_platform=creator_device["platform"] if creator_device else None,
        status=updated["status"],
        pairing_method=updated["pairing_method"],
        expires_at=str(updated["expires_at"]),
        created_at=str(updated["created_at"]),
    )


@router.post("/invite", response_model=SessionResponse, status_code=status.HTTP_201_CREATED)
async def direct_invite_device(
    body: SessionDirectInviteRequest,
    user: Annotated[AuthenticatedUser, Depends(get_current_user)],
    repo: Annotated[DatabaseRepository, Depends(get_repo)],
    redis_store: Annotated[RedisStore, Depends(get_redis)],
) -> SessionResponse:
    """One-tap Wi-Fi/LAN pairing connecting directly to an online nearby device."""
    my_device = await repo.get_device(body.device_id)
    if not my_device or my_device["user_id"] != user.user_id:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Invalid device")

    target_device = await repo.get_device(body.target_device_id)
    if not target_device:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Target device offline")

    now_iso = utc_iso()
    expires_at = (datetime.now(timezone.utc) + timedelta(minutes=10)).isoformat()
    session = await repo.create_session(
        {
            "creator_user_id": target_device["user_id"],
            "creator_device_id": target_device["id"],
            "peer_user_id": user.user_id,
            "peer_device_id": my_device["id"],
            "status": "paired",
            "approved_at": now_iso,
            "pairing_method": "direct_invite",
            "expires_at": expires_at,
        }
    )

    await redis_store.publish_device_signal(
        target_device["id"],
        {
            "type": "pairing_approved",
            "sessionId": session["id"],
            "fromDeviceId": my_device["id"],
            "targetDeviceId": target_device["id"],
            "timestamp": now_iso,
            "payload": {
                "approved": True,
                "peerDeviceId": my_device["id"],
                "peerDeviceName": my_device["device_name"],
                "peerPlatform": my_device["platform"],
            },
        },
    )

    return SessionResponse(
        id=session["id"],
        creator_user_id=session["creator_user_id"],
        creator_device_id=session["creator_device_id"],
        peer_user_id=session.get("peer_user_id"),
        peer_device_id=session.get("peer_device_id"),
        peer_device_name=target_device["device_name"],
        peer_platform=target_device["platform"],
        status=session["status"],
        pairing_method=session["pairing_method"],
        expires_at=str(session["expires_at"]),
        created_at=str(session["created_at"]),
    )


@router.post("/{session_id}/approve", response_model=SessionResponse)
async def approve_session(
    session_id: str,
    body: SessionApprovalRequest,
    user: Annotated[AuthenticatedUser, Depends(get_current_user)],
    repo: Annotated[DatabaseRepository, Depends(get_repo)],
    redis_store: Annotated[RedisStore, Depends(get_redis)],
) -> SessionResponse:
    session = await repo.get_session(session_id)
    if not session:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Session not found")
    if session["creator_user_id"] != user.user_id:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Only session creator can approve pairing",
        )
    if session["status"] != "pending_approval":
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Session is not awaiting approval",
        )

    next_status = "paired" if body.approved else "closed"
    patch = (
        {"status": next_status, "approved_at": utc_iso()}
        if body.approved
        else {"status": next_status, "closed_at": utc_iso()}
    )
    updated = await repo.update_session(session_id, patch)
    assert updated is not None

    if updated.get("peer_device_id"):
        creator_dev = await repo.get_device(updated["creator_device_id"])
        await redis_store.publish_device_signal(
            updated["peer_device_id"],
            {
                "type": "pairing_approved" if body.approved else "pairing_rejected",
                "sessionId": session_id,
                "fromDeviceId": updated["creator_device_id"],
                "targetDeviceId": updated["peer_device_id"],
                "timestamp": utc_iso(),
                "payload": {
                    "approved": body.approved,
                    **(
                        {
                            "peerDeviceName": creator_dev["device_name"],
                            "peerPlatform": creator_dev["platform"],
                        }
                        if creator_dev
                        else {}
                    ),
                },
            },
        )

    return SessionResponse(
        id=updated["id"],
        creator_user_id=updated["creator_user_id"],
        creator_device_id=updated["creator_device_id"],
        peer_user_id=updated.get("peer_user_id"),
        peer_device_id=updated.get("peer_device_id"),
        status=updated["status"],
        pairing_method=updated["pairing_method"],
        expires_at=str(updated["expires_at"]),
        created_at=str(updated["created_at"]),
    )


@router.get("/{session_id}", response_model=SessionResponse)
async def get_session(
    session_id: str,
    user: Annotated[AuthenticatedUser, Depends(get_current_user)],
    repo: Annotated[DatabaseRepository, Depends(get_repo)],
) -> SessionResponse:
    session = await repo.get_session(session_id)
    if not session:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Session not found")
    if user.user_id not in (session["creator_user_id"], session.get("peer_user_id")):
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Access denied")
    return SessionResponse(
        id=session["id"],
        creator_user_id=session["creator_user_id"],
        creator_device_id=session["creator_device_id"],
        peer_user_id=session.get("peer_user_id"),
        peer_device_id=session.get("peer_device_id"),
        status=session["status"],
        pairing_method=session["pairing_method"],
        expires_at=str(session["expires_at"]),
        created_at=str(session["created_at"]),
    )


@router.delete("/{session_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_session(
    session_id: str,
    user: Annotated[AuthenticatedUser, Depends(get_current_user)],
    repo: Annotated[DatabaseRepository, Depends(get_repo)],
) -> None:
    session = await repo.get_session(session_id)
    if not session:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Session not found")
    if user.user_id not in (session["creator_user_id"], session.get("peer_user_id")):
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Access denied")
    await repo.delete_session(session_id)
