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

from ..schemas import PairwiseSubmitOut, PairwiseSubmitPayload, User
from ._common import ForbiddenError, InvalidRequestError, NotFoundError, install_request_context


async def submit_comparison(
    pool: asyncpg.Pool, comparison_id, payload: PairwiseSubmitPayload, principal: User
) -> PairwiseSubmitOut:
    cid = str(comparison_id)
    async with pool.acquire() as conn:
        try:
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
        except asyncpg.InsufficientPrivilegeError as exc:
            # pairwise_write_own denied it (not this reviewer).
            raise ForbiddenError("Only the assigned reviewer may submit this comparison") from exc

    submitted = row["submitted_at"]
    return PairwiseSubmitOut(
        id=str(row["id"]),
        winner_application_id=str(row["winner_application_id"]),
        submitted_at=submitted.isoformat() if isinstance(submitted, datetime) else submitted,
    )
