"""Test fixtures.

Environment defaults are set BEFORE `app` is imported, because app.settings reads
them at import time. Unit tests never touch a database (the get_pool dependency is
overridden); integration tests use a real DATABASE_URL and clean up after
themselves.
"""

from __future__ import annotations

import os
import time

# Must be set before importing anything under `app`.
# >= 32 bytes to satisfy HS256's recommended key length (silences PyJWT warnings).
os.environ.setdefault("SUPABASE_JWT_SECRET", "test-secret-please-change-0123456789abcdef")
os.environ.setdefault(
    "DATABASE_URL", "postgresql://postgres:postgres@localhost:5432/postgres"
)
os.environ.setdefault("CORS_ORIGIN", "http://localhost:5173")

import jwt  # noqa: E402
import pytest  # noqa: E402

TEST_SECRET = os.environ["SUPABASE_JWT_SECRET"]


def make_token(sub: str, *, secret: str = TEST_SECRET, aud: str = "authenticated") -> str:
    """Mint a Supabase-shaped HS256 access token for tests."""
    now = int(time.time())
    payload = {
        "sub": sub,
        "aud": aud,
        "role": "authenticated",
        "iat": now,
        "exp": now + 3600,
    }
    return jwt.encode(payload, secret, algorithm="HS256")


@pytest.fixture
def anon_pool():
    """A stand-in pool for unit tests. It must never actually be used: the paths
    that reach it (a real DB write) are covered by the integration tests instead."""

    class _Unused:
        def __getattr__(self, _name):  # pragma: no cover - guards misuse
            raise AssertionError("unit tests must not hit the database pool")

    return _Unused()
