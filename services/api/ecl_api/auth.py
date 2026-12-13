"""Verification of Supabase access tokens.

Tokens are verified against the project's JWKS (asymmetric signing). The verified claims are passed
to PostgreSQL unchanged, where auth.uid() and auth.jwt() read them inside row level security.
"""

from dataclasses import dataclass
from typing import Any
from uuid import UUID

import jwt
from fastapi import Depends, HTTPException, Request, status

from .config import Settings, get_settings

_jwks_clients: dict[str, jwt.PyJWKClient] = {}


@dataclass(frozen=True)
class CurrentUser:
    id: UUID
    email: str | None
    aal: str
    claims: dict[str, Any]
    access_token: str

    @property
    def mfa(self) -> bool:
        return self.aal == "aal2"


def _jwks(settings: Settings) -> jwt.PyJWKClient:
    client = _jwks_clients.get(settings.jwks_url)
    if client is None:
        client = jwt.PyJWKClient(settings.jwks_url, cache_keys=True, lifespan=600)
        _jwks_clients[settings.jwks_url] = client
    return client


def verify_token(token: str, settings: Settings) -> dict[str, Any]:
    try:
        header = jwt.get_unverified_header(token)
        alg = header.get("alg")
        if alg == "HS256":
            if not settings.jwt_hs256_secret:
                raise jwt.InvalidTokenError("HS256 tokens are not accepted")
            key: Any = settings.jwt_hs256_secret
        elif alg in ("ES256", "RS256", "EdDSA"):
            key = _jwks(settings).get_signing_key_from_jwt(token).key
        else:
            raise jwt.InvalidTokenError("Unsupported signing algorithm")
        claims = jwt.decode(
            token,
            key,
            algorithms=[alg],
            audience=settings.jwt_audience,
            issuer=settings.jwt_issuer,
            options={"require": ["exp", "sub", "aud", "iss"]},
        )
    except jwt.PyJWTError as exc:
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, "Invalid or expired session") from exc
    if claims.get("role") != "authenticated" or claims.get("is_anonymous"):
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, "Not a signed-in user")
    return claims


def current_user(request: Request, settings: Settings = Depends(get_settings)) -> CurrentUser:
    header = request.headers.get("authorization", "")
    scheme, _, token = header.partition(" ")
    if scheme.lower() != "bearer" or not token:
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, "Sign in required")
    claims = verify_token(token, settings)
    return CurrentUser(
        id=UUID(claims["sub"]),
        email=claims.get("email"),
        aal=claims.get("aal", "aal1"),
        claims=claims,
        access_token=token,
    )


def require_mfa(user: CurrentUser = Depends(current_user)) -> CurrentUser:
    if not user.mfa:
        raise HTTPException(status.HTTP_403_FORBIDDEN, "Multi-factor authentication is required")
    return user
