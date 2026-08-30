"""Attendance writes logic."""

import asyncpg

from ..schemas import AttendanceCheckInPayload, AttendanceUndoPayload, User
from ._common import handle_db_errors, install_request_context


async def check_in(pool: asyncpg.Pool, payload: AttendanceCheckInPayload, principal: User) -> None:
    async with pool.acquire() as conn:
        async with handle_db_errors():
            async with conn.transaction():
                await install_request_context(conn, principal)

                # Upsert check-in
                await conn.execute(
                    """
                    INSERT INTO round_attendance (
                        cycle_id, application_id, stage, checked_in_at, checked_in_by
                    )
                    VALUES ($1::uuid, $2::uuid, $3::stage, now(), $4::uuid)
                    ON CONFLICT (application_id, stage) DO UPDATE
                    SET checked_in_at = now(), checked_in_by = $4::uuid
                    """,
                    payload.cycle_id,
                    payload.application_id,
                    payload.stage,
                    principal.id,
                )


async def undo_check_in(
    pool: asyncpg.Pool, payload: AttendanceUndoPayload, principal: User
) -> None:
    async with pool.acquire() as conn:
        async with handle_db_errors():
            async with conn.transaction():
                await install_request_context(conn, principal)

                await conn.execute(
                    """
                    DELETE FROM round_attendance
                    WHERE application_id = $1::uuid AND stage = $2::stage
                    """,
                    payload.application_id,
                    payload.stage,
                )
