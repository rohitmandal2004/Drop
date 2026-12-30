from __future__ import annotations

import base64
import hashlib
import hmac
import secrets
import time
from dataclasses import dataclass
from functools import lru_cache
from typing import Annotated

import jwt
from fastapi import Depends, HTTPException, Request, WebSocket, status
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer

from app.core.config import Settings, get_settings

CROCKFORD_ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ"
bearer_scheme = HTTPBearer(auto_error=False)


@dataclass(frozen=True)
class AuthenticatedUser:
    user_id: str
    email: str | None = None
    role: str = "authenticated"


def extract_client_ip_from_headers(
    headers: dict[str, str] | object,
    fallback_host: str | None,
) -> str:
    """Resolve real client IP behind Vercel/Render/Fly/Cloudflare reverse proxies."""
    getter = getattr(headers, "get", None)
    if callable(getter):
        cf_ip = str(getter("cf-connecting-ip") or "").strip()
        if cf_ip:
            return cf_ip
        xff = str(getter("x-forwarded-for") or "").strip()
        if xff:
            first = xff.split(",")[0].strip()
            if first:
                return first
        x_real = str(getter("x-real-ip") or "").strip()
        if x_real:
            return x_real
    return fallback_host or "unknown"


def extract_client_ip(request: Request) -> str:
    return extract_client_ip_from_headers(
        request.headers,
        request.client.host if request.client else None,
    )


def extract_ws_client_ip(websocket: WebSocket) -> str:
    return extract_client_ip_from_headers(
        websocket.headers,
        websocket.client.host if websocket.client else None,
    )


def generate_pairing_code(length: int = 8) -> str:
    return "".join(secrets.choice(CROCKFORD_ALPHABET) for _ in range(length))


def generate_qr_token() -> str:
    return secrets.token_urlsafe(32)


def hash_token(raw_token: str) -> str:
    return hashlib.sha256(raw_token.encode("utf-8")).hexdigest()


def create_guest_jwt(guest_id: str, settings: Settings, ttl_seconds: int = 86400) -> str:
    if not settings.supabase_jwt_secret:
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail="SUPABASE_JWT_SECRET is not configured",
        )
    now = int(time.time())
    return jwt.encode(
        {
            "sub": guest_id,
            "role": "authenticated",
            "aud": "authenticated",
            "is_guest": True,
            "iat": now,
            "exp": now + ttl_seconds,
        },
        settings.supabase_jwt_secret,
        algorithm="HS256",
    )


@lru_cache(maxsize=4)
def _get_jwk_client(jwks_url: str) -> jwt.PyJWKClient:
    return jwt.PyJWKClient(jwks_url, cache_keys=True)


def verify_supabase_jwt(token: str, settings: Settings) -> AuthenticatedUser:
    try:
        header = jwt.get_unverified_header(token)
        alg = str(header.get("alg", "HS256"))
    except jwt.InvalidTokenError as exc:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Invalid authentication token header",
        ) from exc

    try:
        if alg == "HS256":
            if not settings.supabase_jwt_secret:
                raise HTTPException(
                    status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
                    detail="SUPABASE_JWT_SECRET is not configured",
                )
            payload = jwt.decode(
                token,
                settings.supabase_jwt_secret,
                algorithms=["HS256"],
                audience="authenticated",
                options={"require": ["sub", "exp"]},
            )
        elif alg in ("ES256", "RS256"):
            if not settings.supabase_url or "your-project" in settings.supabase_url:
                raise HTTPException(
                    status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
                    detail="SUPABASE_URL is not configured for JWKS verification",
                )
            jwks_url = f"{settings.supabase_url.rstrip('/')}/auth/v1/.well-known/jwks.json"
            signing_key = _get_jwk_client(jwks_url).get_signing_key_from_jwt(token)
            payload = jwt.decode(
                token,
                signing_key.key,
                algorithms=[alg],
                audience="authenticated",
                options={"require": ["sub", "exp"]},
            )
        else:
            raise HTTPException(
                status_code=status.HTTP_401_UNAUTHORIZED,
                detail=f"Unsupported token algorithm: {alg}",
            )
    except HTTPException:
        raise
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
