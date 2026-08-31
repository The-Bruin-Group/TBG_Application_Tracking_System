"""Unit tests for attendance and referral writes."""

from __future__ import annotations

import httpx
import pytest

from app.deps import get_pool
from app.main import app
from tests.conftest import make_token

MEMBER = "22222222-2222-2222-2222-222222222222"


@pytest.fixture
def client(anon_pool):
    app.dependency_overrides[get_pool] = lambda: anon_pool
    transport = httpx.ASGITransport(app=app)
    yield httpx.AsyncClient(transport=transport, base_url="http://test")
    app.dependency_overrides.clear()


async def test_attendance_invalid_stage_is_422(client):
    token = make_token(MEMBER)
    async with client as c:
        resp = await c.post(
            "/api/attendance",
            headers={"Authorization": f"Bearer {token}"},
            json={
                "cycleId": "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa",
                "applicationId": "bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb",
                "stage": "not_a_stage",
            },
        )
    assert resp.status_code == 422


async def test_referral_oversized_body_is_422(client):
    token = make_token(MEMBER)
    async with client as c:
        resp = await c.put(
            "/api/referrals",
            headers={"Authorization": f"Bearer {token}"},
            json={
                "cycleId": "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa",
                "applicationId": "bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb",
                "authorId": MEMBER,
                "body": "x" * 5001,
            },
        )
    assert resp.status_code == 422
