import json
import uuid

import asyncpg

from app.schemas import (
    ClaimGroupPayload,
    ClaimGroupResult,
    GenerateGroupsPayload,
    GenerateGroupsResult,
    ResetGroupsPayload,
    ResetGroupsResult,
    User,
)
from app.services._common import ForbiddenError, handle_db_errors, install_request_context


async def _require_admin(conn: asyncpg.Connection) -> None:
    is_admin = await conn.fetchval("select current_role_is('admin')")
    if not is_admin:
        raise ForbiddenError("admin only")

async def _require_staff(conn: asyncpg.Connection) -> None:
    is_staff = await conn.fetchval("select current_role_is('admin') or current_role_is('member')")
    if not is_staff:
        raise ForbiddenError("staff only")

async def generate_groups(
    pool: asyncpg.Pool, principal: User, payload: GenerateGroupsPayload
) -> GenerateGroupsResult:
    async with pool.acquire() as conn:
        async with handle_db_errors():
            async with conn.transaction():
                await install_request_context(conn, principal)
                await _require_admin(conn)
                raw = await conn.fetchval(
                    "SELECT generate_pnm_groups($1::uuid, $2::stage, $3::integer)",
                    uuid.UUID(payload.cycle_id),
                    payload.stage,
                    payload.size,
                )
                data = json.loads(raw) if isinstance(raw, str) else raw
                return GenerateGroupsResult(**data)


async def claim_group(
    pool: asyncpg.Pool, principal: User, payload: ClaimGroupPayload
) -> ClaimGroupResult:
    async with pool.acquire() as conn:
        async with handle_db_errors():
            async with conn.transaction():
                await install_request_context(conn, principal)
                await _require_staff(conn)
                raw = await conn.fetchval(
                    "SELECT claim_pnm_group_reviews($1::uuid)",
                    uuid.UUID(payload.group_id),
                )
                data = json.loads(raw) if isinstance(raw, str) else raw
                return ClaimGroupResult(
                    group_id=str(data["group_id"]),
                    stage=data["stage"],
                    assignments_created=data["assignments_created"],
                )


async def reset_groups(
    pool: asyncpg.Pool, principal: User, payload: ResetGroupsPayload
) -> ResetGroupsResult:
    async with pool.acquire() as conn:
        async with handle_db_errors():
            async with conn.transaction():
                await install_request_context(conn, principal)
                await _require_admin(conn)
                raw = await conn.fetchval(
                    "SELECT reset_pnm_groups($1::uuid, $2::stage)",
                    uuid.UUID(payload.cycle_id),
                    payload.stage,
                )
                data = json.loads(raw) if isinstance(raw, str) else raw
                return ResetGroupsResult(**data)
