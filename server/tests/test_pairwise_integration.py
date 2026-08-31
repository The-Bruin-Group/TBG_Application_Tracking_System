"""Integration tests for POST /api/pairwise/comparisons/{id}/submit (Slice 4).

Superuser DATABASE_URL, schema loaded, with a member, an admin (used as a second
reviewer), one cycle, and at least two applications. Skipped otherwise.
"""

from __future__ import annotations

import uuid

import httpx
import pytest

from app.db import create_pool
from app.deps import get_pool
from app.main import app
from tests.conftest import make_token

pytestmark = pytest.mark.integration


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
        admin_id = await conn.fetchval("select id from users where role = 'admin' limit 1")
        cycle_id = await conn.fetchval("select id from cycles limit 1")
        apps = await conn.fetch("select id from applications order by id limit 2")
    if member_id is None or admin_id is None or cycle_id is None or len(apps) < 2:
        pytest.skip("need a member, an admin, a cycle, and >= 2 applications")
    return {
        "member_id": str(member_id),
        "admin_id": str(admin_id),
        "cycle_id": str(cycle_id),
        "a_id": str(apps[0]["id"]),  # ordered a < b for the a<b check
        "b_id": str(apps[1]["id"]),
    }


@pytest.fixture
def client(real_pool):
    app.dependency_overrides[get_pool] = lambda: real_pool
    transport = httpx.ASGITransport(app=app)
    yield httpx.AsyncClient(transport=transport, base_url="http://test")
    app.dependency_overrides.clear()


async def _seed_comparison(pool, cycle_id, reviewer_id, a, b, pool_val="sophomore_plus") -> str:
    async with pool.acquire() as conn:
        await conn.execute(
            "delete from pairwise_comparisons where reviewer_id=$1::uuid "
            "and application_a_id=$2::uuid and application_b_id=$3::uuid",
            reviewer_id,
            a,
            b,
        )
        return str(
            await conn.fetchval(
                """
                insert into pairwise_comparisons
                    (cycle_id, reviewer_id, pool, application_a_id, application_b_id)
                values ($1::uuid, $2::uuid, $3::applicant_pool, $4::uuid, $5::uuid)
                returning id
                """,
                cycle_id,
                reviewer_id,
                pool_val,
                a,
                b,
            )
        )


async def _delete_comparison(pool, cid):
    async with pool.acquire() as conn:
        await conn.execute("delete from pairwise_comparisons where id = $1::uuid", cid)


async def _state(pool, cid):
    async with pool.acquire() as conn:
        return await conn.fetchrow(
            "select winner_application_id, submitted_at from pairwise_comparisons "
            "where id = $1::uuid",
            cid,
        )


async def test_member_submits_own_comparison(real_pool, env, client):
    cid = await _seed_comparison(
        real_pool, env["cycle_id"], env["member_id"], env["a_id"], env["b_id"]
    )
    token = make_token(env["member_id"])
    try:
        async with client as c:
            resp = await c.post(
                f"/api/pairwise/comparisons/{cid}/submit",
                headers={"Authorization": f"Bearer {token}"},
                json={
                    "winnerApplicationId": env["a_id"],
                    "reasonTags": ["resume"],
                    "notes": "clear",
                },
            )
        assert resp.status_code == 200, resp.text
        row = await _state(real_pool, cid)
        assert str(row["winner_application_id"]) == env["a_id"]
        assert row["submitted_at"] is not None
    finally:
        await _delete_comparison(real_pool, cid)


async def test_winner_not_in_pair_is_422(real_pool, env, client):
    cid = await _seed_comparison(
        real_pool, env["cycle_id"], env["member_id"], env["a_id"], env["b_id"]
    )
    token = make_token(env["member_id"])
    try:
        async with client as c:
            resp = await c.post(
                f"/api/pairwise/comparisons/{cid}/submit",
                headers={"Authorization": f"Bearer {token}"},
                json={"winnerApplicationId": str(uuid.uuid4()), "reasonTags": [], "notes": ""},
            )
        assert resp.status_code == 422
        row = await _state(real_pool, cid)
        assert row["winner_application_id"] is None and row["submitted_at"] is None
    finally:
        await _delete_comparison(real_pool, cid)


async def test_not_owned_comparison_is_404(real_pool, env, client):
    # Owned by the admin (a different reviewer); the member cannot see it -> 404.
    cid = await _seed_comparison(
        real_pool, env["cycle_id"], env["admin_id"], env["a_id"], env["b_id"]
    )
    token = make_token(env["member_id"])
    try:
        async with client as c:
            resp = await c.post(
                f"/api/pairwise/comparisons/{cid}/submit",
                headers={"Authorization": f"Bearer {token}"},
                json={"winnerApplicationId": env["a_id"], "reasonTags": [], "notes": ""},
            )
        assert resp.status_code == 404
    finally:
        await _delete_comparison(real_pool, cid)


async def test_unknown_comparison_is_404(real_pool, env, client):
    token = make_token(env["member_id"])
    async with client as c:
        resp = await c.post(
            f"/api/pairwise/comparisons/{uuid.uuid4()}/submit",
            headers={"Authorization": f"Bearer {token}"},
            json={"winnerApplicationId": env["a_id"], "reasonTags": [], "notes": ""},
        )
    assert resp.status_code == 404


async def test_submit_rolls_back_when_update_fails(real_pool, env, client):
    """Force the UPDATE to fail with a temporary trigger; submitted_at must stay
    null (nothing partial commits)."""
    cid = await _seed_comparison(
        real_pool, env["cycle_id"], env["member_id"], env["a_id"], env["b_id"]
    )
    token = make_token(env["member_id"])
    async with real_pool.acquire() as conn:
        await conn.execute(
            "create or replace function _test_boom_pw() returns trigger language plpgsql as "
            "$$ begin raise exception 'boom'; end $$"
        )
        await conn.execute(
            "create trigger _test_boom_pw_trg before update on pairwise_comparisons "
            "for each row execute function _test_boom_pw()"
        )
    try:
        async with client as c:
            resp = await c.post(
                f"/api/pairwise/comparisons/{cid}/submit",
                headers={"Authorization": f"Bearer {token}"},
                json={"winnerApplicationId": env["a_id"], "reasonTags": ["resume"], "notes": "x"},
            )
        assert resp.status_code >= 500
        row = await _state(real_pool, cid)
        assert row["submitted_at"] is None and row["winner_application_id"] is None
    finally:
        async with real_pool.acquire() as conn:
            await conn.execute("drop trigger if exists _test_boom_pw_trg on pairwise_comparisons")
            await conn.execute("drop function if exists _test_boom_pw()")
        await _delete_comparison(real_pool, cid)


async def test_bulk_insert_assignments_member_is_403(real_pool, env, client):
    token = make_token(env["member_id"])
    async with client as c:
        resp = await c.post(
            "/api/pairwise/assignments",
            headers={"Authorization": f"Bearer {token}"},
            json={"assignments": []},
        )
    assert resp.status_code == 403


async def test_bulk_insert_assignments_admin_success(real_pool, env, client):
    token = make_token(env["admin_id"])

    # Bulk insert one assignment
    assignments = [
        {
            "cycle_id": env["cycle_id"],
            "reviewer_id": env["admin_id"],
            "pool": "freshman",
            "application_a_id": env["a_id"],
            "application_b_id": env["b_id"],
        }
    ]

    try:
        async with client as c:
            resp = await c.post(
                "/api/pairwise/assignments",
                headers={"Authorization": f"Bearer {token}"},
                json={"assignments": assignments},
            )
        assert resp.status_code == 200, resp.text
        data = resp.json()
        assert data["success"] is True
        assert data["inserted"] == 1
    finally:
        async with real_pool.acquire() as conn:
            await conn.execute(
                "delete from pairwise_comparisons where reviewer_id = $1::uuid "
                "and application_a_id = $2::uuid and application_b_id = $3::uuid",
                env["admin_id"],
                env["a_id"],
                env["b_id"],
            )
