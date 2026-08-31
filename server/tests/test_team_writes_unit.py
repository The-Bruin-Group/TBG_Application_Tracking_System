"""Unit tests for team writes."""

from __future__ import annotations

import httpx
import pytest

from app.deps import get_pool
from app.main import app
from tests.conftest import make_token

ADMIN = "44444444-4444-4444-4444-444444444444"


@pytest.fixture
def client(anon_pool):
    app.dependency_overrides[get_pool] = lambda: anon_pool
    transport = httpx.ASGITransport(app=app)
    yield httpx.AsyncClient(transport=transport, base_url="http://test")
    app.dependency_overrides.clear()


async def test_invite_staff_invalid_email_is_422(client):
    token = make_token(ADMIN)
    async with client as c:
        resp = await c.post(
            "/api/team/invite",
            headers={"Authorization": f"Bearer {token}"},
            json={"email": "not-an-email", "role": "member", "fullName": "Jane Doe"},
        )
    assert resp.status_code == 422


async def test_invite_staff_invalid_role_is_422(client):
    token = make_token(ADMIN)
    async with client as c:
        resp = await c.post(
            "/api/team/invite",
            headers={"Authorization": f"Bearer {token}"},
            json={"email": "jane@ucla.edu", "role": "president", "fullName": "Jane Doe"},
        )
    assert resp.status_code == 422


async def test_set_user_role_invalid_role_is_422(client):
    token = make_token(ADMIN)
    user_id = "55555555-5555-5555-5555-555555555555"
    async with client as c:
        resp = await c.patch(
            f"/api/team/roles/{user_id}",
            headers={"Authorization": f"Bearer {token}"},
            json={"role": "superuser"},
        )
    assert resp.status_code == 422
