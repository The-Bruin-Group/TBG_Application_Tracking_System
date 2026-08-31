"""Admin-only stage/status transitions, under RLS impersonation (Slice 3).

Replaces the old client advanceStage / setStatus (client/src/api/applications.ts):
each was a read + update + a best-effort audit insert. Here every action is one
atomic transaction, and — unlike the applicant write paths — it requires the
app-level *admin* role.

Admin authorization is layered:
  1. App layer: after installing the request context we run
     `current_role_is('admin')` (schema.sql), which reads the users table by
     auth.uid(). The JWT's `role` claim is Supabase's 'authenticated', NOT the app
     role, so this DB lookup is the real check. Done BEFORE any write.
  2. DB backstop: the fail-closed protect_application_stage_status trigger permits
     stage/status changes only for admins and raises 42501 otherwise; we map that
     to the same 403.

actor_id on the audit event always comes from auth.uid() in-SQL, never the body.
"""

from __future__ import annotations

import asyncpg

from ..schemas import ApplicationStatus, User
from ._common import AdminOnlyError, NotFoundError, install_request_context

# The COHORT axis (mirrors COHORT_STAGES in client/src/types/index.ts — kept in
# sync by hand; both encode that Group Showcase and Final Round share one cohort
# gate, so group_showcase advances straight to decision and no application ever
# sits at 'final_round'). DUPLICATION NOTE: if the client list changes, change this.
_COHORT = ["application", "coffee_chat", "group_showcase", "decision"]

_DECIDED = ("accepted", "rejected")


async def _require_admin(conn: asyncpg.Connection) -> None:
    if not await conn.fetchval("select current_role_is('admin')"):
        raise AdminOnlyError("admin only")


async def advance_stage(pool: asyncpg.Pool, application_id, principal: User) -> dict:
    """Move an applicant to the next cohort stage; status -> in_progress. No-op at
    the last stage (or an off-cohort stage), matching the client's silent return."""
    app_id = str(application_id)
    async with pool.acquire() as conn:
        try:
            async with conn.transaction():
                await install_request_context(conn, principal)
                await _require_admin(conn)

                current = await conn.fetchrow(
                    "select stage::text as stage, status::text as status "
                    "from applications where id = $1::uuid",
                    app_id,
                )
                if current is None:
                    raise NotFoundError("Application not found")

                try:
                    next_stage = _COHORT[_COHORT.index(current["stage"]) + 1]
                except (ValueError, IndexError):
                    next_stage = None

                if next_stage is None:
                    # Last stage (or off-cohort): no-op, return unchanged.
                    return {"stage": current["stage"], "status": current["status"]}

                await conn.execute(
                    "update applications set stage = $1::stage, status = 'in_progress' "
                    "where id = $2::uuid",
                    next_stage,
                    app_id,
                )
                await conn.execute(
                    """
                    insert into application_events
                        (application_id, actor_id, from_stage, to_stage, from_status, to_status)
                    values (
                        $1::uuid, auth.uid(), $2::stage, $3::stage,
                        $4::application_status, 'in_progress'
                    )
                    """,
                    app_id,
                    current["stage"],
                    next_stage,
                    current["status"],
                )
                return {"stage": next_stage, "status": "in_progress"}
        except asyncpg.InsufficientPrivilegeError as exc:
            # DB backstop: protect_application_stage_status raised 42501.
            raise AdminOnlyError("admin only") from exc


async def set_status(
    pool: asyncpg.Pool, application_id, status: ApplicationStatus, principal: User
) -> dict:
    """Record a decision. accepted/rejected also land the applicant on 'decision'."""
    app_id = str(application_id)
    async with pool.acquire() as conn:
        try:
            async with conn.transaction():
                await install_request_context(conn, principal)
                await _require_admin(conn)

                current = await conn.fetchrow(
                    "select stage::text as stage, status::text as status "
                    "from applications where id = $1::uuid",
                    app_id,
                )
                if current is None:
                    raise NotFoundError("Application not found")

                to_stage = "decision" if status in _DECIDED else current["stage"]

                await conn.execute(
                    "update applications set status = $1::application_status, "
                    "stage = $2::stage where id = $3::uuid",
                    status,
                    to_stage,
                    app_id,
                )
                await conn.execute(
                    """
                    insert into application_events
                        (application_id, actor_id, from_stage, to_stage, from_status, to_status)
                    values (
                        $1::uuid, auth.uid(), $2::stage, $3::stage,
                        $4::application_status, $5::application_status
                    )
                    """,
                    app_id,
                    current["stage"],
                    to_stage,
                    current["status"],
                    status,
                )
                return {"stage": to_stage, "status": status}
        except asyncpg.InsufficientPrivilegeError as exc:
            raise AdminOnlyError("admin only") from exc
