"""Integration tests for the admin advance/status endpoints (Slice 3).

Run against a disposable database with db/schema.sql (+ CI auth shim/grants, or
real Supabase) loaded, connected as a SUPERUSER (the endpoints impersonate
`authenticated` internally; the tests' setup/teardown write directly). Requires an
admin, a member, and an applicant user, plus one OPEN cycle.

    DATABASE_URL=postgresql://postgres:...@host:5432/db python -m pytest -m integration

Skipped automatically when the database is unreachable or those users are absent.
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
        cycle_id = await conn.fetchval(
            "select id from cycles "
            "where applications_close_at is null or now() <= applications_close_at "
            "order by is_active desc limit 1"
        )
        admin_id = await conn.fetchval("select id from users where role = 'admin' limit 1")
        member_id = await conn.fetchval("select id from users where role = 'member' limit 1")
        applicant_id = None
        if cycle_id is not None:
            applicant_id = await conn.fetchval(
                """
                select u.id from users u
                where u.role = 'applicant'
                  and not exists (
                    select 1 from applications a
                    where a.applicant_id = u.id and a.cycle_id = $1
                  )
                limit 1
                """,
                cycle_id,
            )
    if cycle_id is None:
        pytest.skip("no open cycle")
    if admin_id is None or member_id is None or applicant_id is None:
        pytest.skip("need an admin, a member, and an unused applicant in the DB")
    return {
        "cycle_id": str(cycle_id),
        "admin_id": str(admin_id),
        "member_id": str(member_id),
        "applicant_id": str(applicant_id),
    }


@pytest.fixture
def client(real_pool):
    app.dependency_overrides[get_pool] = lambda: real_pool
    transport = httpx.ASGITransport(app=app)
    yield httpx.AsyncClient(transport=transport, base_url="http://test")
    app.dependency_overrides.clear()


async def _seed_app(
    pool, cycle_id, applicant_id, email, *, stage="application", status="in_progress"
) -> str:
    """Seed an application at an arbitrary stage/status. session_replication_role
    = replica disables the fail-closed protect triggers for this seed only (they
    would otherwise coerce/deny a non-'application' stage from a null principal)."""
    async with pool.acquire() as conn:
        await conn.execute("set session_replication_role = replica")
        try:
            app_id = await conn.fetchval(
                """
                insert into applications (
                    cycle_id, applicant_id, first_name, last_name, email,
                    grad_year, standing, pool, majors, gpa, gpa_type, stage, status
                ) values (
                    $1::uuid, $2::uuid, 'Orig', 'Name', $3,
                    2027, 'sophomore', 'sophomore_plus', 'Economics', 3.50, 'college',
                    $4::stage, $5::application_status
                )
                returning id
                """,
                cycle_id,
                applicant_id,
                email,
                stage,
                status,
            )
        finally:
            await conn.execute("set session_replication_role = origin")
    return str(app_id)


async def _delete_app(pool, app_id):
    async with pool.acquire() as conn:
        await conn.execute("delete from applications where id = $1::uuid", app_id)


async def _state(pool, app_id):
    async with pool.acquire() as conn:
        return await conn.fetchrow(
            "select stage::text as stage, status::text as status from applications "
            "where id = $1::uuid",
            app_id,
        )


async def _event_count(pool, app_id):
    async with pool.acquire() as conn:
        return await conn.fetchval(
            "select count(*) from application_events where application_id = $1::uuid", app_id
        )


async def test_admin_advance_moves_one_cohort_step_and_logs(real_pool, env, client):
    app_id = await _seed_app(
        real_pool, env["cycle_id"], env["applicant_id"], "adv-happy@example.com"
    )
    token = make_token(env["admin_id"])
    try:
        async with client as c:
            resp = await c.post(
                f"/api/applications/{app_id}/advance",
                headers={"Authorization": f"Bearer {token}"},
            )
        assert resp.status_code == 200, resp.text
        assert resp.json() == {"stage": "coffee_chat", "status": "in_progress"}
        row = await _state(real_pool, app_id)
        assert row["stage"] == "coffee_chat" and row["status"] == "in_progress"
        assert await _event_count(real_pool, app_id) == 1
    finally:
        await _delete_app(real_pool, app_id)


async def test_admin_advance_at_decision_is_noop(real_pool, env, client):
    app_id = await _seed_app(
        real_pool,
        env["cycle_id"],
        env["applicant_id"],
        "adv-noop@example.com",
        stage="decision",
        status="accepted",
    )
    token = make_token(env["admin_id"])
    try:
        async with client as c:
            resp = await c.post(
                f"/api/applications/{app_id}/advance",
                headers={"Authorization": f"Bearer {token}"},
            )
        assert resp.status_code == 200, resp.text
        assert resp.json() == {"stage": "decision", "status": "accepted"}
        assert await _event_count(real_pool, app_id) == 0  # no-op writes no event
    finally:
        await _delete_app(real_pool, app_id)


async def test_admin_set_status_accepted_lands_on_decision(real_pool, env, client):
    app_id = await _seed_app(
        real_pool,
        env["cycle_id"],
        env["applicant_id"],
        "status-acc@example.com",
        stage="group_showcase",
    )
    token = make_token(env["admin_id"])
    try:
        async with client as c:
            resp = await c.post(
                f"/api/applications/{app_id}/status",
                headers={"Authorization": f"Bearer {token}"},
                json={"status": "accepted"},
            )
        assert resp.status_code == 200, resp.text
        assert resp.json() == {"stage": "decision", "status": "accepted"}
        row = await _state(real_pool, app_id)
        assert row["stage"] == "decision" and row["status"] == "accepted"
        assert await _event_count(real_pool, app_id) == 1
    finally:
        await _delete_app(real_pool, app_id)


@pytest.mark.parametrize("who", ["applicant_id", "member_id"])
async def test_non_admin_cannot_advance(real_pool, env, client, who):
    """Applicant AND member (non-admin staff) are both refused — the trigger is
    admin-only, not staff-only — and the row is unchanged."""
    app_id = await _seed_app(
        real_pool, env["cycle_id"], env["applicant_id"], f"noadm-{who}@example.com"
    )
    token = make_token(env[who])
    try:
        async with client as c:
            resp = await c.post(
                f"/api/applications/{app_id}/advance",
                headers={"Authorization": f"Bearer {token}"},
            )
        assert resp.status_code == 403, resp.text
        row = await _state(real_pool, app_id)
        assert row["stage"] == "application" and row["status"] == "in_progress"
        assert await _event_count(real_pool, app_id) == 0
    finally:
        await _delete_app(real_pool, app_id)


async def test_admin_advance_unknown_id_is_404(real_pool, env, client):
    token = make_token(env["admin_id"])
    async with client as c:
        resp = await c.post(
            f"/api/applications/{uuid.uuid4()}/advance",
            headers={"Authorization": f"Bearer {token}"},
        )
    assert resp.status_code == 404


async def test_advance_rolls_back_when_audit_insert_fails(real_pool, env, client):
    """Force the second statement (the audit event insert) to fail with a temporary
    trigger; the stage UPDATE must roll back with it — nothing partial commits."""
    app_id = await _seed_app(
        real_pool, env["cycle_id"], env["applicant_id"], "adv-rollback@example.com"
    )
    token = make_token(env["admin_id"])
    async with real_pool.acquire() as conn:
        await conn.execute(
            "create or replace function _test_boom() returns trigger language plpgsql as "
            "$$ begin raise exception 'boom'; end $$"
        )
        await conn.execute(
            "create trigger _test_boom_trg before insert on application_events "
            "for each row execute function _test_boom()"
        )
    try:
        async with client as c:
            resp = await c.post(
                f"/api/applications/{app_id}/advance",
                headers={"Authorization": f"Bearer {token}"},
            )
        assert resp.status_code >= 500
        row = await _state(real_pool, app_id)
        assert row["stage"] == "application"  # UPDATE rolled back with the failed event
    finally:
        async with real_pool.acquire() as conn:
            await conn.execute("drop trigger if exists _test_boom_trg on application_events")
            await conn.execute("drop function if exists _test_boom()")
        await _delete_app(real_pool, app_id)
