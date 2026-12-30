from __future__ import annotations

import base64
import hashlib
import hmac
import secrets
import time
from dataclasses import dataclass
from typing import Annotated

import jwt
from fastapi import Depends, HTTPException, status
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer

from app.core.config import Settings, get_settings

CROCKFORD_ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ"
bearer_scheme = HTTPBearer(auto_error=False)


@dataclass(frozen=True)
class AuthenticatedUser:
    user_id: str
    email: str | None = None
    role: str = "authenticated"


def generate_pairing_code(length: int = 8) -> str:
    return "".join(secrets.choice(CROCKFORD_ALPHABET) for _ in range(length))


def generate_qr_token() -> str:
    return secrets.token_urlsafe(32)


def hash_token(raw_token: str) -> str:
    return hashlib.sha256(raw_token.encode("utf-8")).hexdigest()


def verify_supabase_jwt(token: str, settings: Settings) -> AuthenticatedUser:
    if not settings.supabase_jwt_secret:
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail="SUPABASE_JWT_SECRET is not configured",
        )
    try:
        payload = jwt.decode(
            token,
            settings.supabase_jwt_secret,
            algorithms=["HS256"],
            audience="authenticated",
            options={"require": ["sub", "exp"]},
        )
    except jwt.ExpiredSignatureError as exc:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Authentication token expired",
        ) from exc
    except jwt.InvalidTokenError as exc:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Invalid authentication token",
        ) from exc

    user_id = payload.get("sub")
    if not isinstance(user_id, str) or not user_id:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Token missing subject claim",
        )
    return AuthenticatedUser(
        user_id=user_id,
        email=payload.get("email"),
        role=str(payload.get("role", "authenticated")),
    )


async def get_current_user(
    credentials: Annotated[HTTPAuthorizationCredentials | None, Depends(bearer_scheme)],
    settings: Annotated[Settings, Depends(get_settings)],
) -> AuthenticatedUser:
    if credentials is None or credentials.scheme.lower() != "bearer":
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Missing Bearer authorization header",
        )
    return verify_supabase_jwt(credentials.credentials, settings)


def generate_turn_credentials(
    user_id: str,
    settings: Settings,
) -> list[dict[str, object]]:
    ice_servers: list[dict[str, object]] = []
    stun_urls = [u.strip() for u in settings.stun_urls.split(",") if u.strip()]
    if stun_urls:
        ice_servers.append({"urls": stun_urls})

    turn_urls = [u.strip() for u in settings.turn_urls.split(",") if u.strip()]
    if turn_urls and settings.turn_shared_secret:
        expiry = int(time.time()) + settings.turn_credential_ttl_seconds
        username = f"{expiry}:{user_id}"
        digest = hmac.new(
            settings.turn_shared_secret.encode("utf-8"),
            username.encode("utf-8"),
            hashlib.sha1,
        ).digest()
        credential = base64.b64encode(digest).decode("ascii")
        ice_servers.append(
            {
                "urls": turn_urls,
                "username": username,
                "credential": credential,
            }
        )
    return ice_servers
