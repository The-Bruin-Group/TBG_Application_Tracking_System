"""Unit tests for the endpoint's auth (401) and authorization (403) — no DB.

The get_pool dependency is overridden with an unused stand-in: neither of these
paths should reach the database (401 fails before the endpoint body runs; 403
fails before create_application is called).
"""

from __future__ import annotations

import httpx
import pytest

from app.deps import get_pool
from app.main import app
from tests.conftest import make_token

APPLICANT = "11111111-1111-1111-1111-111111111111"


def _payload(applicant_id: str) -> dict:
    return {
        "cycle_id": "22222222-2222-2222-2222-222222222222",
        "applicant_id": applicant_id,
        "first_name": "Ada",
        "last_name": "Lovelace",
        "email": "ada@example.com",
        "grad_year": 2027,
        "standing": "sophomore",
        "majors": "Computer Science",
        "gpa": 3.9,
        "gpa_type": "college",
        "hear_about": ["friend"],
        "responses": [],
    }


@pytest.fixture
def client(anon_pool):
    app.dependency_overrides[get_pool] = lambda: anon_pool
    transport = httpx.ASGITransport(app=app)
    yield httpx.AsyncClient(transport=transport, base_url="http://test")
    app.dependency_overrides.clear()


async def test_health(client):
    async with client as c:
        resp = await c.get("/health")
    assert resp.status_code == 200
    assert resp.json() == {"status": "ok"}


async def test_missing_authorization_is_401(client):
    async with client as c:
        resp = await c.post("/api/applications", json=_payload(APPLICANT))
    assert resp.status_code == 401


async def test_garbage_token_is_401(client):
    async with client as c:
        resp = await c.post(
            "/api/applications",
            headers={"Authorization": "Bearer not.a.jwt"},
            json=_payload(APPLICANT),
        )
    assert resp.status_code == 401


async def test_token_signed_with_wrong_secret_is_401(client):
    token = make_token(APPLICANT, secret="a-totally-different-secret-0123456789abcdef")
    async with client as c:
        resp = await c.post(
            "/api/applications",
            headers={"Authorization": f"Bearer {token}"},
            json=_payload(APPLICANT),
        )
    assert resp.status_code == 401


async def test_valid_token_for_other_applicant_is_403(client):
    # Token subject differs from payload.applicant_id -> must be refused before any DB write.
    token = make_token("99999999-9999-9999-9999-999999999999")
    async with client as c:
        resp = await c.post(
            "/api/applications",
            headers={"Authorization": f"Bearer {token}"},
            json=_payload(APPLICANT),
        )
    assert resp.status_code == 403
