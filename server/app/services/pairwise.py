"""Submit a completed pairwise comparison, under RLS impersonation (Slice 4).

Replaces the old client submitPairwiseComparison (client/src/api/pairwise.ts). The
comparison is loaded under RLS (pairwise_own: reviewer's own, or admin) so a
comparison that isn't the caller's is invisible -> 404 (leak-free). The winner is
validated to be one of the two compared applications (also a DB CHECK, caught early
here for a clean 422). The UPDATE is gated by pairwise_write_own
(reviewer_id = auth.uid()).

Does NOT touch the pairwise assignment bulk-insert (a separate concern).
"""

from __future__ import annotations

from datetime import datetime

import asyncpg

from ..schemas import (
    PairwiseAssignmentsOut,
    PairwiseAssignmentsPayload,
    PairwiseSubmitOut,
    PairwiseSubmitPayload,
    User,
)
from ._common import (
    AdminOnlyError,
    InvalidRequestError,
    NotFoundError,
    handle_db_errors,
    install_request_context,
)


async def bulk_insert_assignments(
    pool: asyncpg.Pool, payload: PairwiseAssignmentsPayload, principal: User
) -> PairwiseAssignmentsOut:
    if not payload.assignments:
        return PairwiseAssignmentsOut(success=True, inserted=0)

    async with pool.acquire() as conn:
        async with handle_db_errors("Failed to insert assignments"):
            async with conn.transaction():
                await install_request_context(conn, principal)

                if not await conn.fetchval("select current_role_is('admin')"):
                    raise AdminOnlyError("admin only")

                query = """
                INSERT INTO pairwise_comparisons 
                (cycle_id, reviewer_id, pool, application_a_id, application_b_id)
                VALUES ($1::uuid, $2::uuid, $3::applicant_pool, $4::uuid, $5::uuid)
                ON CONFLICT (reviewer_id, application_a_id, application_b_id) DO NOTHING
                """

                values = [
                    (
                        str(a.cycle_id),
                        str(a.reviewer_id),
                        a.pool,
                        str(a.application_a_id),
                        str(a.application_b_id),
                    )
                    for a in payload.assignments
                ]

                await conn.executemany(query, values)

    return PairwiseAssignmentsOut(success=True, inserted=len(payload.assignments))


async def submit_comparison(
    pool: asyncpg.Pool, comparison_id, payload: PairwiseSubmitPayload, principal: User
) -> PairwiseSubmitOut:
    cid = str(comparison_id)
    async with pool.acquire() as conn:
        async with handle_db_errors("Only the assigned reviewer may submit this comparison"):
            async with conn.transaction():
                await install_request_context(conn, principal)

                # Load under RLS: not visible/owned -> None -> 404, leak-free.
                current = await conn.fetchrow(
                    "select application_a_id, application_b_id from pairwise_comparisons "
                    "where id = $1::uuid",
                    cid,
                )
                if current is None:
                    raise NotFoundError("Comparison not found")

                pair = {str(current["application_a_id"]), str(current["application_b_id"])}
                if payload.winner_application_id not in pair:
                    raise InvalidRequestError("winner must be one of the compared applications")

                row = await conn.fetchrow(
                    """
                    update pairwise_comparisons
                        set winner_application_id = $1::uuid,
                            reason_tags = $2::pairwise_reason[],
                            notes = $3,
                            submitted_at = now()
                    where id = $4::uuid
                    returning id, winner_application_id, submitted_at
                    """,
                    payload.winner_application_id,
                    list(payload.reason_tags),
                    payload.notes,
                    cid,
                )

    submitted = row["submitted_at"]
    return PairwiseSubmitOut(
        id=str(row["id"]),
        winner_application_id=str(row["winner_application_id"]),
        submitted_at=submitted.isoformat() if isinstance(submitted, datetime) else submitted,
    )
