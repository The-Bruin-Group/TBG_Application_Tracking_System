"""Integration tests for PATCH /api/applications/{id} (Slice 2).

Run against a disposable database with db/schema.sql (+ CI auth shim/grants, or
real Supabase) loaded. Connect as a SUPERUSER (e.g. postgres): the endpoint
impersonates `authenticated` internally so RLS is exercised, while the test's own
setup/teardown write directly and need to bypass RLS.

    DATABASE_URL=postgresql://postgres:...@host:5432/db python -m pytest -m integration

Skipped automatically when the database is unreachable.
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
    """An OPEN cycle, a question in it, and an applicant with no app in it yet."""
    async with real_pool.acquire() as conn:
        cycle_id = await conn.fetchval(
            "select id from cycles "
            "where applications_close_at is null or now() <= applications_close_at "
            "order by is_active desc limit 1"
        )
        if cycle_id is None:
            pytest.skip("no open cycle in the target database")
        question_id = await conn.fetchval(
            "select id from questions where cycle_id = $1 limit 1", cycle_id
        )
        if question_id is None:
            pytest.skip("no question for the discovered cycle")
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
        if applicant_id is None:
            pytest.skip("no applicant without an existing application in this cycle")
    return {
        "cycle_id": str(cycle_id),
        "question_id": str(question_id),
        "applicant_id": str(applicant_id),
    }


@pytest.fixture
def client(real_pool):
    app.dependency_overrides[get_pool] = lambda: real_pool
    transport = httpx.ASGITransport(app=app)
    yield httpx.AsyncClient(transport=transport, base_url="http://test")
    app.dependency_overrides.clear()


async def _insert_app(pool, cycle_id: str, applicant_id: str, email: str) -> str:
    """Directly seed an application to edit (bypasses RLS as the superuser login)."""
    async with pool.acquire() as conn:
        return str(
            await conn.fetchval(
                """
                insert into applications (
                    cycle_id, applicant_id, first_name, last_name, email,
                    grad_year, standing, pool, majors, gpa, gpa_type
                ) values (
                    $1::uuid, $2::uuid, 'Orig', 'Name', $3,
                    2027, 'sophomore', 'sophomore_plus', 'Economics', 3.50, 'college'
                )
                returning id
                """,
                cycle_id,
                applicant_id,
                email,
            )
        )


async def _delete_app(pool, app_id: str) -> None:
    async with pool.acquire() as conn:
        await conn.execute("delete from applications where id = $1::uuid", app_id)


async def _fetch_app(pool, app_id: str):
    async with pool.acquire() as conn:
        return await conn.fetchrow(
            "select first_name, last_name, email, standing from applications where id = $1::uuid",
            app_id,
        )


async def test_happy_path_edit_commits_profile_and_upserts(real_pool, env, client):
    app_id = await _insert_app(
        real_pool, env["cycle_id"], env["applicant_id"], "orig-happy@example.com"
    )
    token = make_token(env["applicant_id"])
    try:
        async with client as c:
            resp = await c.patch(
                f"/api/applications/{app_id}",
                headers={"Authorization": f"Bearer {token}"},
                json={
                    "first_name": "Grace",
                    "responses": [{"prompt_id": env["question_id"], "answer": "two words"}],
                    "demographics": {"gender": "woman", "school": "engineering"},
                },
            )
        assert resp.status_code == 200, resp.text
        body = resp.json()
        assert body["first_name"] == "Grace"
        assert body["last_name"] == "Name"  # untouched
        assert any(r["answer"] == "two words" for r in body["responses"])
        async with real_pool.acquire() as conn:
            demo = await conn.fetchval(
                "select count(*) from demographics where application_id = $1::uuid", app_id
            )
            assert demo == 1
    finally:
        await _delete_app(real_pool, app_id)


async def test_partial_update_touches_only_changed_columns(real_pool, env, client):
    app_id = await _insert_app(
        real_pool, env["cycle_id"], env["applicant_id"], "orig-partial@example.com"
    )
    token = make_token(env["applicant_id"])
    try:
        async with client as c:
            resp = await c.patch(
                f"/api/applications/{app_id}",
                headers={"Authorization": f"Bearer {token}"},
                json={"first_name": "Changed"},
            )
        assert resp.status_code == 200, resp.text
        row = await _fetch_app(real_pool, app_id)
        assert row["first_name"] == "Changed"
        assert row["last_name"] == "Name"
        assert row["email"] == "orig-partial@example.com"
    finally:
        await _delete_app(real_pool, app_id)


async def test_standing_change_is_422_and_writes_nothing(real_pool, env, client):
    app_id = await _insert_app(
        real_pool, env["cycle_id"], env["applicant_id"], "orig-standing@example.com"
    )
    token = make_token(env["applicant_id"])
    try:
        async with client as c:
            resp = await c.patch(
                f"/api/applications/{app_id}",
                headers={"Authorization": f"Bearer {token}"},
                json={"first_name": "ShouldNotStick", "standing": "junior"},
            )
        assert resp.status_code == 422
        row = await _fetch_app(real_pool, app_id)
        assert row["standing"] == "sophomore"
        assert row["first_name"] == "Orig"  # whole txn rolled back
    finally:
        await _delete_app(real_pool, app_id)


async def test_matching_standing_is_ignored_not_rejected(real_pool, env, client):
    app_id = await _insert_app(
        real_pool, env["cycle_id"], env["applicant_id"], "orig-match@example.com"
    )
    token = make_token(env["applicant_id"])
    try:
        async with client as c:
            resp = await c.patch(
                f"/api/applications/{app_id}",
                headers={"Authorization": f"Bearer {token}"},
                json={"first_name": "Fine", "standing": "sophomore"},  # unchanged standing
            )
        assert resp.status_code == 200, resp.text
        row = await _fetch_app(real_pool, app_id)
        assert row["first_name"] == "Fine"
        assert row["standing"] == "sophomore"
    finally:
        await _delete_app(real_pool, app_id)


async def test_unknown_or_unowned_id_is_404(real_pool, env, client):
    token = make_token(env["applicant_id"])
    async with client as c:
        resp = await c.patch(
            f"/api/applications/{uuid.uuid4()}",
            headers={"Authorization": f"Bearer {token}"},
            json={"first_name": "Ghost"},
        )
    assert resp.status_code == 404


async def test_rollback_on_bad_response_leaves_row_unmodified(real_pool, env, client):
    app_id = await _insert_app(
        real_pool, env["cycle_id"], env["applicant_id"], "orig-rollback@example.com"
    )
    token = make_token(env["applicant_id"])
    try:
        async with client as c:
            resp = await c.patch(
                f"/api/applications/{app_id}",
                headers={"Authorization": f"Bearer {token}"},
                json={
                    "first_name": "Changed",
                    "responses": [{"prompt_id": str(uuid.uuid4()), "answer": "x"}],
                },
            )
        assert resp.status_code >= 500  # FK violation on the response
        row = await _fetch_app(real_pool, app_id)
        assert row["first_name"] == "Orig"  # applications update rolled back too
    finally:
        await _delete_app(real_pool, app_id)


async def test_closed_cycle_edit_is_403(real_pool, env, client):
    # A dedicated closed cycle + an app in it for the same applicant.
    async with real_pool.acquire() as conn:
        closed_cycle = str(
            await conn.fetchval(
                """
                insert into cycles (
                    name, season, year, applications_open_at, applications_close_at,
                    target_class_size, is_active
                ) values (
                    'Slice2 Closed Cycle', 'spring', 2999,
                    now() - interval '30 days', now() - interval '1 day', 20, false
                )
                on conflict (season, year) do update
                    set applications_close_at = excluded.applications_close_at
                returning id
                """
            )
        )
    app_id = await _insert_app(
        real_pool, closed_cycle, env["applicant_id"], "orig-closed@example.com"
    )
    token = make_token(env["applicant_id"])
    try:
        async with client as c:
            resp = await c.patch(
                f"/api/applications/{app_id}",
                headers={"Authorization": f"Bearer {token}"},
                json={"first_name": "TooLate"},
            )
        assert resp.status_code == 403
        row = await _fetch_app(real_pool, app_id)
        assert row["first_name"] == "Orig"
    finally:
        await _delete_app(real_pool, app_id)
        async with real_pool.acquire() as conn:
            await conn.execute("delete from cycles where id = $1::uuid", closed_cycle)
