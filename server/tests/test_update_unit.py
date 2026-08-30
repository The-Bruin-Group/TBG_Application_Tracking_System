"""Unit tests for PATCH /api/applications/{id} that need no database."""

from __future__ import annotations

import httpx
import pytest

from app.deps import get_pool
from app.main import app
from tests.conftest import make_token

APPLICANT = "11111111-1111-1111-1111-111111111111"
APP_ID = "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa"


@pytest.fixture
def client(anon_pool):
    app.dependency_overrides[get_pool] = lambda: anon_pool
    transport = httpx.ASGITransport(app=app)
    yield httpx.AsyncClient(transport=transport, base_url="http://test")
    app.dependency_overrides.clear()


async def test_missing_auth_is_401(client):
    async with client as c:
        resp = await c.patch(f"/api/applications/{APP_ID}", json={"first_name": "Ada"})
    assert resp.status_code == 401


async def test_malformed_application_id_is_422(client):
    token = make_token(APPLICANT)
    async with client as c:
        resp = await c.patch(
            "/api/applications/not-a-uuid",
            headers={"Authorization": f"Bearer {token}"},
            json={"first_name": "Ada"},
        )
    assert resp.status_code == 422


async def test_invalid_email_is_422(client):
    token = make_token(APPLICANT)
    async with client as c:
        resp = await c.patch(
            f"/api/applications/{APP_ID}",
            headers={"Authorization": f"Bearer {token}"},
            json={"email": "not-an-email"},
        )
    assert resp.status_code == 422


@pytest.mark.parametrize(
    "field",
    ["first_name", "last_name", "email", "grad_year", "majors", "gpa", "gpa_type"],
)
async def test_explicit_null_on_required_field_is_422(client, field):
    token = make_token(APPLICANT)
    async with client as c:
        resp = await c.patch(
            f"/api/applications/{APP_ID}",
            headers={"Authorization": f"Bearer {token}"},
            json={field: None},
        )
    assert resp.status_code == 422


async def test_blank_string_required_field_is_422(client):
    token = make_token(APPLICANT)
    async with client as c:
        resp = await c.patch(
            f"/api/applications/{APP_ID}",
            headers={"Authorization": f"Bearer {token}"},
            json={"first_name": "   "},
        )
    assert resp.status_code == 422
