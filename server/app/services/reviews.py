"""Save (upsert) a reviewer's review, under RLS impersonation (Slice 4).

Replaces the old client saveReview (client/src/api/reviews.ts). The key security
change: **reviewer_id is sourced from auth.uid() in-SQL, never from the client
payload** (the client's reviewerId is now vestigial). reviews_write_own then gates
the write to `reviewer_id = auth.uid() AND is_staff()`, so a non-staff caller is
denied by RLS (42501) and mapped to 403.
"""

from __future__ import annotations

import json
from datetime import datetime

import asyncpg

from ..schemas import ReviewOut, ReviewSavePayload, User
from ._common import ForbiddenError, install_request_context


async def save_review(pool: asyncpg.Pool, payload: ReviewSavePayload, principal: User) -> ReviewOut:
    # Parity with the client: trim note-field values; scores already null/int.
    clean_notes = {k: (v or "").strip() for k, v in payload.note_fields.items()}

    async with pool.acquire() as conn:
        try:
            async with conn.transaction():
                await install_request_context(conn, principal)
                row = await conn.fetchrow(
                    """
                    insert into reviews
                        (application_id, reviewer_id, stage, scores, note_fields, submitted_at)
                    values (
                        $1::uuid, auth.uid(), $2::stage, $3::jsonb, $4::jsonb,
                        case when $5 then now() else null end
                    )
                    on conflict (application_id, reviewer_id, stage) do update
                        set scores = excluded.scores,
                            note_fields = excluded.note_fields,
                            submitted_at = excluded.submitted_at,
                            updated_at = now()
                    returning id, application_id, reviewer_id, stage::text as stage,
                              scores, note_fields, submitted_at
                    """,
                    payload.application_id,
                    payload.stage,
                    json.dumps(payload.scores),
                    json.dumps(clean_notes),
                    payload.submit,
                )
        except asyncpg.InsufficientPrivilegeError as exc:
            # reviews_write_own denied it: not this reviewer, or not staff.
            raise ForbiddenError("Only a reviewer may save their own review") from exc

    submitted = row["submitted_at"]
    return ReviewOut(
        id=str(row["id"]),
        application_id=str(row["application_id"]),
        reviewer_id=str(row["reviewer_id"]),
        stage=row["stage"],
        # asyncpg returns jsonb as text; decode to the response shape.
        scores=json.loads(row["scores"]),
        note_fields=json.loads(row["note_fields"]),
        submitted_at=submitted.isoformat() if isinstance(submitted, datetime) else submitted,
    )
