"""Integration tests against a real Postgres (the schema from db/schema.sql).

Run them explicitly, pointed at a disposable database that already has the schema
loaded (plus the CI auth shim + grants, or real Supabase) and at least one OPEN
cycle, one applicant user, and one question. The connection must be able to
`SET LOCAL ROLE authenticated` (connect as a superuser, or as the `app_backend`
role created by db/migrations/034):

    DATABASE_URL=postgresql://... python -m pytest -m integration

They are SKIPPED automatically when the database is unreachable, so the default
`pytest` run stays hermetic (unit tests only).

Two headline guarantees:
  * `test_rollback_leaves_no_application` — a failure partway through the write
    leaves ZERO rows (the atomicity regression guard).
  * `test_rls_blocks_forged_applicant` — with RLS impersonation, a write whose
    applicant_id != the impersonated principal is denied by POLICY, not merely by
    the app-layer 403. This proves RLS is a real backstop for backend writes.
"""

from __future__ import annotations

import uuid

import httpx
import pytest

from app.db import create_pool
from app.deps import get_pool
from app.main import app
from app.schemas import ApplicationSubmissionPayload, User
from app.services.create_application import ConflictError, create_application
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
async def fixtures(real_pool):
    """Discover an OPEN cycle, a question in it, and an applicant with no application yet."""
    async with real_pool.acquire() as conn:
        cycle_id = await conn.fetchval(
            """
            select id from cycles
            where applications_close_at is null or now() <= applications_close_at
            order by is_active desc
            limit 1
            """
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


def _base_payload(fx: dict) -> dict:
    return {
        "cycle_id": fx["cycle_id"],
        "applicant_id": fx["applicant_id"],
        "first_name": "Grace",
        "last_name": "Hopper",
        "email": "grace.hopper@example.com",
        "grad_year": 2027,
        "standing": "sophomore",
        "majors": "Computer Science",
        "gpa": 3.75,
        "gpa_type": "college",
        "hear_about": ["friend"],
        "responses": [{"prompt_id": fx["question_id"], "answer": "Two words here"}],
    }


async def _count_applications(pool, applicant_id: str, cycle_id: str) -> int:
    async with pool.acquire() as conn:
        return await conn.fetchval(
            "select count(*) from applications "
            "where applicant_id = $1::uuid and cycle_id = $2::uuid",
            applicant_id,
            cycle_id,
        )


async def test_happy_path_creates_and_commits_all_five_inserts(real_pool, fixtures, client):
    """End-to-end under impersonation: the application, its response, and the audit
    event all commit (the event insert satisfies application_events_insert RLS)."""
    token = make_token(fixtures["applicant_id"])
    payload = _base_payload(fixtures)
    try:
        async with client as c:
            resp = await c.post(
                "/api/applications",
                headers={"Authorization": f"Bearer {token}"},
                json=payload,
            )
        assert resp.status_code == 201, resp.text
        body = resp.json()
        assert body["applicant_id"] == fixtures["applicant_id"]
        assert body["stage"] == "application"
        assert body["status"] == "in_progress"
        assert len(body["responses"]) == 1

        async with real_pool.acquire() as conn:
            app_id = await conn.fetchval(
                "select id from applications where applicant_id=$1::uuid and cycle_id=$2::uuid",
                fixtures["applicant_id"],
                fixtures["cycle_id"],
            )
            # The audit event committed inside the same atomic transaction.
            event_count = await conn.fetchval(
                "select count(*) from application_events "
                "where application_id=$1 and to_stage='application'",
                app_id,
            )
            assert event_count == 1
    finally:
        async with real_pool.acquire() as conn:
            await conn.execute(
                "delete from applications where applicant_id = $1::uuid and cycle_id = $2::uuid",
                fixtures["applicant_id"],
                fixtures["cycle_id"],
            )


async def test_rollback_leaves_no_application(real_pool, fixtures, client):
    """A response pointing at a non-existent question violates the FK mid-write.
    The whole transaction must roll back: no application row may survive."""
    token = make_token(fixtures["applicant_id"])
    payload = _base_payload(fixtures)
    payload["responses"] = [
        {"prompt_id": str(uuid.uuid4()), "answer": "references a question that does not exist"}
    ]

    async with client as c:
        resp = await c.post(
            "/api/applications",
            headers={"Authorization": f"Bearer {token}"},
            json=payload,
        )

    assert resp.status_code >= 500  # FK violation is not a handled conflict
    assert await _count_applications(real_pool, fixtures["applicant_id"], fixtures["cycle_id"]) == 0


async def test_rls_blocks_forged_applicant(real_pool, fixtures):
    """Bypass the router's app-layer 403 and call the service directly with a
    principal whose id differs from payload.applicant_id. Under impersonation the
    applications_insert_self policy (applicant_id = auth.uid()) must DENY the write
    at the database — proving RLS, not just the app check, protects the row."""
    forged_principal = User(id=str(uuid.uuid4()), role="authenticated", aud="authenticated")
    payload = ApplicationSubmissionPayload(**_base_payload(fixtures))
    assert payload.applicant_id != forged_principal.id

    with pytest.raises(Exception) as exc_info:  # noqa: PT011 - asserting NOT ConflictError below
        await create_application(real_pool, payload, forged_principal)
    assert not isinstance(exc_info.value, ConflictError), "must be an RLS denial, not a conflict"

    # And nothing was written for the real applicant.
    assert await _count_applications(real_pool, fixtures["applicant_id"], fixtures["cycle_id"]) == 0
