"""Unit tests for the admin advance/status endpoints that need no database."""

from __future__ import annotations

import httpx
import pytest

from app.deps import get_pool
from app.main import app
from tests.conftest import make_token

ADMIN = "11111111-1111-1111-1111-111111111111"
APP_ID = "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa"


@pytest.fixture
def client(anon_pool):
    app.dependency_overrides[get_pool] = lambda: anon_pool
    transport = httpx.ASGITransport(app=app)
    yield httpx.AsyncClient(transport=transport, base_url="http://test")
    app.dependency_overrides.clear()


async def test_advance_missing_auth_is_401(client):
    async with client as c:
        resp = await c.post(f"/api/applications/{APP_ID}/advance")
    assert resp.status_code == 401


async def test_advance_malformed_id_is_422(client):
    token = make_token(ADMIN)
    async with client as c:
        resp = await c.post(
            "/api/applications/not-a-uuid/advance",
            headers={"Authorization": f"Bearer {token}"},
        )
    assert resp.status_code == 422


async def test_status_missing_auth_is_401(client):
    async with client as c:
        resp = await c.post(f"/api/applications/{APP_ID}/status", json={"status": "accepted"})
    assert resp.status_code == 401


async def test_status_malformed_value_is_422(client):
    token = make_token(ADMIN)
    async with client as c:
        resp = await c.post(
            f"/api/applications/{APP_ID}/status",
            headers={"Authorization": f"Bearer {token}"},
            json={"status": "not-a-real-status"},
        )
    assert resp.status_code == 422
