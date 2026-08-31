"""Bearer-token authentication against Supabase-issued JWTs.

The client still signs in through Supabase Auth; this service only *verifies* the
resulting access token. The token is a standard JWT signed (HS256) with the
project's JWT secret, carrying the user id in `sub` and the Postgres role in
`role` (Supabase sets `aud` to "authenticated").

Security notes:
  * The algorithm list is pinned to ["HS256"]. It must never include "none", and
    must never be derived from the token header — that is the classic JWT
    algorithm-confusion bypass.
  * `aud` is verified against "authenticated".
  * Any decode failure (expired, wrong signature, missing sub) is a flat 401 with
    no detail leaked about which check failed.
"""

from __future__ import annotations

import jwt
from fastapi import Header, HTTPException, status

from .schemas import User
from .settings import settings

_ALGORITHMS = ["HS256"]
_AUDIENCE = "authenticated"


def _unauthorized() -> HTTPException:
    return HTTPException(
        status_code=status.HTTP_401_UNAUTHORIZED,
        detail="Invalid or missing authentication token",
        headers={"WWW-Authenticate": "Bearer"},
    )


def current_user(authorization: str | None = Header(default=None)) -> User:
    """FastAPI dependency: resolve the signed-in user from the Authorization header."""
    if not authorization or not authorization.lower().startswith("bearer "):
        raise _unauthorized()

    token = authorization[len("bearer ") :].strip()
    if not token:
        raise _unauthorized()

    try:
        claims = jwt.decode(
            token,
            settings.supabase_jwt_secret,
            algorithms=_ALGORITHMS,
            audience=_AUDIENCE,
            options={"require": ["exp", "sub"]},
        )
    except jwt.PyJWTError as exc:  # noqa: BLE001 — any JWT failure is a flat 401
        raise _unauthorized() from exc

    sub = claims.get("sub")
    if not sub:
        raise _unauthorized()

    return User(
        id=str(sub),
        role=claims.get("role"),
        email=claims.get("email"),
        aud=claims.get("aud") if isinstance(claims.get("aud"), str) else _AUDIENCE,
        exp=claims.get("exp"),
    )
