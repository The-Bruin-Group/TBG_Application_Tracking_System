"""Create an application as ONE atomic transaction, under RLS impersonation.

This is the write that used to run as four-to-five separate, non-transactional
supabase-js calls from the browser (client/src/api/applications.ts). A tab close
or network drop mid-sequence could leave a half-created application. Here the
`applications`, `application_responses`, `documents`, `demographics`, and
`application_events` inserts all commit together or not at all.

Defense-in-depth (Slice 1.5): the backend connects as a non-owner, NOBYPASSRLS
login role and, per request, installs the verified JWT claims and
`SET LOCAL ROLE authenticated` (both transaction-local, pooler-safe). Every insert
below is therefore subject to the same RLS policies and stage/status triggers as
the browser's authenticated user — the router's sub==applicant_id 403 is a
friendly early guard, not the only line of defense.

Shared machinery (impersonation, row-building, read-back, errors) lives in
_common.py and is reused by update_application. Everything is parameterized; enum
and uuid parameters are sent as text and cast in-SQL.
"""

from __future__ import annotations

import asyncpg

from ..schemas import ApplicationOut, ApplicationSubmissionPayload, User
from ._common import (
    ConflictError,  # re-exported for callers that import it from here
    build_document_rows,
    build_response_rows,
    conflict_from,
    install_request_context,
    load_application,
)

__all__ = ["ConflictError", "create_application"]


async def create_application(
    pool: asyncpg.Pool, payload: ApplicationSubmissionPayload, principal: User
) -> ApplicationOut:
    pool_value = "freshman" if payload.standing == "freshman" else "sophomore_plus"

    async with pool.acquire() as conn:
        try:
            async with conn.transaction():
                await install_request_context(conn, principal)

                app_id = await conn.fetchval(
                    """
                    insert into applications (
                        cycle_id, applicant_id, first_name, middle_name, last_name,
                        email, phone, grad_year, standing, pool, majors, minor,
                        gpa, gpa_type, hear_about, stage, status, submitted_at
                    ) values (
                        $1::uuid, $2::uuid, $3, $4, $5,
                        $6, $7, $8, $9::standing, $10::applicant_pool, $11, $12,
                        $13::numeric, $14::gpa_type, $15::hear_about[],
                        'application', 'in_progress', now()
                    )
                    returning id
                    """,
                    payload.cycle_id,
                    payload.applicant_id,
                    payload.first_name.strip(),
                    (payload.middle_name or "").strip() or None,
                    payload.last_name.strip(),
                    str(payload.email).strip().lower(),
                    (payload.phone or "").strip() or None,
                    payload.grad_year,
                    payload.standing,
                    pool_value,
                    payload.majors.strip(),
                    (payload.minor or "").strip() or None,
                    f"{payload.gpa:.2f}",
                    payload.gpa_type,
                    list(payload.hear_about or []),
                )

                # --- responses ---
                response_rows = build_response_rows(app_id, payload.responses)
                if response_rows:
                    await conn.executemany(
                        """
                        insert into application_responses
                            (application_id, question_id, answer, word_count)
                        values ($1::uuid, $2::uuid, $3, $4)
                        """,
                        response_rows,
                    )

                # --- documents (metadata rows; the bytes live in Storage) ---
                doc_rows = build_document_rows(app_id, payload)
                if doc_rows:
                    await conn.executemany(
                        """
                        insert into documents
                            (application_id, kind, storage_path, filename, content_type, byte_size)
                        values ($1::uuid, $2::document_kind, $3, $4, $5, $6)
                        """,
                        doc_rows,
                    )

                # --- demographics (optional; create stamps submitted_at) ---
                demo = payload.demographics
                if demo and (demo.school or demo.gender):
                    await conn.execute(
                        """
                        insert into demographics (
                            application_id, gender, race_ethnicity,
                            first_gen, school, submitted_at
                        )
                        values (
                            $1::uuid, $2::gender, $3::race_ethnicity[],
                            $4::first_gen, $5::school, now()
                        )
                        """,
                        app_id,
                        demo.gender or "undisclosed",
                        list(demo.race_ethnicity or ["undisclosed"]),
                        demo.first_gen or "undisclosed",
                        demo.school or "letters_science",
                    )

                # --- audit event ---
                # actor_id comes from auth.uid() (the verified, impersonated principal),
                # never from the request body — and this satisfies the
                # application_events_insert RLS policy (actor_id = auth.uid()).
                await conn.execute(
                    """
                    insert into application_events
                        (application_id, actor_id, to_stage, to_status, note)
                    values ($1::uuid, auth.uid(), 'application', 'in_progress', $2)
                    """,
                    app_id,
                    "Application submitted by candidate",
                )

                # Read back INSIDE the transaction, while still impersonating (after
                # commit the role resets to the privilege-less app_backend).
                result = await load_application(conn, app_id)
        except asyncpg.UniqueViolationError as exc:
            raise conflict_from(exc) from exc

        return result
