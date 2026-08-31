import uuid

import asyncpg

from app.schemas import (
    DeliberationAdvancePayload,
    DeliberationResetPayload,
    DeliberationStatusPayload,
    User,
)
from app.services._common import ForbiddenError, handle_db_errors, install_request_context


async def _require_admin(conn: asyncpg.Connection) -> None:
    is_admin = await conn.fetchval("select current_role_is('admin')")
    if not is_admin:
        raise ForbiddenError("admin only")


async def advance_candidates(
    pool: asyncpg.Pool, principal: User, payload: DeliberationAdvancePayload
) -> None:
    async with pool.acquire() as conn:
        async with handle_db_errors():
            async with conn.transaction():
                await install_request_context(conn, principal)
                await _require_admin(conn)
                await conn.execute(
                    "SELECT batch_advance_candidates($1::uuid[], $2::stage)",
                    [uuid.UUID(x) for x in payload.app_ids],
                    payload.target_stage,
                )


async def set_candidate_status(
    pool: asyncpg.Pool, principal: User, payload: DeliberationStatusPayload
) -> None:
    async with pool.acquire() as conn:
        async with handle_db_errors():
            async with conn.transaction():
                await install_request_context(conn, principal)
                await _require_admin(conn)
                await conn.execute(
                    "SELECT batch_set_candidate_status("
                    "$1::uuid[], $2::application_status, $3::text)",
                    [uuid.UUID(x) for x in payload.app_ids],
                    payload.status,
                    payload.note,
                )


async def reset_candidate_status(
    pool: asyncpg.Pool, principal: User, payload: DeliberationResetPayload
) -> None:
    async with pool.acquire() as conn:
        async with handle_db_errors():
            async with conn.transaction():
                await install_request_context(conn, principal)
                await _require_admin(conn)
                await conn.execute(
                    "SELECT reset_candidate_stage_status($1::uuid, $2::stage)",
                    str(payload.app_id),
                    payload.stage,
                )
