"""Referrals writes logic."""

import asyncpg

from ..schemas import ReferralOut, ReferralSavePayload, User
from ._common import handle_db_errors, install_request_context


async def save_referral(
    pool: asyncpg.Pool, payload: ReferralSavePayload, principal: User
) -> ReferralOut:
    async with pool.acquire() as conn:
        async with handle_db_errors("Only the author may save their referral"):
            async with conn.transaction():
                await install_request_context(conn, principal)

                # Upsert referral
                row = await conn.fetchrow(
                    """
                    INSERT INTO referrals (cycle_id, application_id, author_id, body)
                    VALUES ($1::uuid, $2::uuid, $3::uuid, $4)
                    ON CONFLICT (cycle_id, author_id) DO UPDATE
                    SET application_id = EXCLUDED.application_id,
                        body = EXCLUDED.body,
                        updated_at = now()
                    RETURNING id, created_at, updated_at
                    """,
                    payload.cycle_id,
                    payload.application_id,
                    principal.id,
                    payload.body,
                )

                return ReferralOut(
                    id=str(row["id"]),
                    cycle_id=payload.cycle_id,
                    application_id=payload.application_id,
                    author_id=principal.id,
                    body=payload.body,
                    created_at=row["created_at"].isoformat(),
                    updated_at=row["updated_at"].isoformat() if row["updated_at"] else None,
                )


async def delete_referral(pool: asyncpg.Pool, referral_id: str, principal: User) -> None:
    async with pool.acquire() as conn:
        async with handle_db_errors("Only the author may delete their referral"):
            async with conn.transaction():
                await install_request_context(conn, principal)

                await conn.execute(
                    """
                    DELETE FROM referrals
                    WHERE id = $1::uuid
                    """,
                    referral_id,
                )
