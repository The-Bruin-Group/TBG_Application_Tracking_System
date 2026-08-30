"""Integration tests for PUT /api/reviews (Slice 4).

Superuser DATABASE_URL, schema loaded, with a member, an applicant, and at least
one application. Skipped when unreachable / prerequisites absent.
"""

from __future__ import annotations

import httpx
import pytest

from app.db import create_pool
from app.deps import get_pool
from app.main import app
from tests.conftest import make_token

pytestmark = pytest.mark.integration

STAGE = "application"


@pytest.fixture
async def real_pool():
    try:
        pool = await create_pool()
    except Exception as exc:  # noqa: BLE001
        pytest.skip(f"database unreachable: {exc}")
    yield pool
    await pool.close()


@pytest.fixture
async def env(real_pool):
    async with real_pool.acquire() as conn:
        member_id = await conn.fetchval("select id from users where role = 'member' limit 1")
        applicant_id = await conn.fetchval("select id from users where role = 'applicant' limit 1")
        app_id = await conn.fetchval("select id from applications limit 1")
    if member_id is None or applicant_id is None or app_id is None:
        pytest.skip("need a member, an applicant, and an application")
    return {"member_id": str(member_id), "applicant_id": str(applicant_id), "app_id": str(app_id)}


@pytest.fixture
def client(real_pool):
    app.dependency_overrides[get_pool] = lambda: real_pool
    transport = httpx.ASGITransport(app=app)
    yield httpx.AsyncClient(transport=transport, base_url="http://test")
    app.dependency_overrides.clear()


async def _clear_review(pool, app_id, reviewer_id, stage=STAGE):
    async with pool.acquire() as conn:
        await conn.execute(
            "delete from reviews where application_id=$1::uuid and reviewer_id=$2::uuid "
            "and stage=$3::stage",
            app_id,
            reviewer_id,
            stage,
        )


async def _review_row(pool, app_id, reviewer_id, stage=STAGE):
    async with pool.acquire() as conn:
        return await conn.fetchrow(
            "select id, reviewer_id, scores, submitted_at from reviews "
            "where application_id=$1::uuid and reviewer_id=$2::uuid and stage=$3::stage",
            app_id,
            reviewer_id,
            stage,
        )


def _body(env, **over):
    body = {
        "applicationId": env["app_id"],
        "reviewerId": env["member_id"],
        "stage": STAGE,
        "scores": {"resume": 4, "why_tbg": 3},
        "noteFields": {"overall": "  strong  "},
        "submit": True,
    }
    body.update(over)
    return body


async def test_member_upsert_insert_then_update(real_pool, env, client):
    token = make_token(env["member_id"])
    await _clear_review(real_pool, env["app_id"], env["member_id"])
    try:
        async with client as c:
            r1 = await c.put(
                "/api/reviews", headers={"Authorization": f"Bearer {token}"}, json=_body(env)
            )
            assert r1.status_code == 200, r1.text
            first = r1.json()
            assert first["reviewer_id"] == env["member_id"]
            assert first["scores"] == {"resume": 4, "why_tbg": 3}
            assert first["note_fields"] == {"overall": "strong"}  # trimmed
            assert first["submitted_at"] is not None

            # update path — same conflict key, changed scores
            r2 = await c.put(
                "/api/reviews",
                headers={"Authorization": f"Bearer {token}"},
                json=_body(env, scores={"resume": 5}, submit=False),
            )
            assert r2.status_code == 200, r2.text
            second = r2.json()
        assert second["id"] == first["id"]  # upsert updated, not duplicated
        assert second["scores"] == {"resume": 5}
        assert second["submitted_at"] is None
    finally:
        await _clear_review(real_pool, env["app_id"], env["member_id"])


async def test_reviewer_id_forced_to_auth_uid_ignoring_payload(real_pool, env, client):
    """Even if the payload names a different reviewerId, the stored reviewer_id is
    the authenticated member (auth.uid())."""
    token = make_token(env["member_id"])
    await _clear_review(real_pool, env["app_id"], env["member_id"])
    await _clear_review(real_pool, env["app_id"], env["applicant_id"])
    try:
        async with client as c:
            resp = await c.put(
                "/api/reviews",
                headers={"Authorization": f"Bearer {token}"},
                json=_body(env, reviewerId=env["applicant_id"]),  # forged reviewer
            )
        assert resp.status_code == 200, resp.text
        assert resp.json()["reviewer_id"] == env["member_id"]
        # No review was created under the forged id.
        assert await _review_row(real_pool, env["app_id"], env["applicant_id"]) is None
    finally:
        await _clear_review(real_pool, env["app_id"], env["member_id"])


async def test_non_staff_applicant_cannot_save_review(real_pool, env, client):
    token = make_token(env["applicant_id"])
    async with client as c:
        resp = await c.put(
            "/api/reviews",
            headers={"Authorization": f"Bearer {token}"},
            json=_body(env, reviewerId=env["applicant_id"]),
        )
    assert resp.status_code == 403
    # RLS (reviews_write_own requires is_staff) denied it: nothing stored.
    assert await _review_row(real_pool, env["app_id"], env["applicant_id"]) is None
