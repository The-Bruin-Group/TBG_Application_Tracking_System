"""Edit an existing application as ONE atomic transaction, under RLS impersonation.

Replaces the old client updateApplication (client/src/api/applications.ts): a
sequence of separate supabase-js update/upsert calls. Here the applications update
and the responses/documents/demographics upserts commit together or not at all.

Parity with the old client, with two product decisions layered on:
  * STANDING IS LOCKED after submission — `standing`/`pool` are NEVER written.
  * error mapping is leak-free: a row that isn't the caller's own is 404, not 403.

Shared impersonation/row-building/read-back live in _common.py (reused with
create_application). No audit event is written on edit (the old client logged none).
"""

from __future__ import annotations

import asyncpg

from ..schemas import ApplicationOut, ApplicationUpdatePayload, User
from ._common import (
    CycleClosedError,
    NotFoundError,
    StandingLockedError,
    build_document_rows,
    build_response_rows,
    handle_db_errors,
    install_request_context,
    load_application,
)


def _clean_str(v: str | None) -> str | None:
    return str(v).strip() if v is not None else None


def _clean_str_null(v: str | None) -> str | None:
    val = str(v).strip() if v is not None else ""
    return val if val else None


# Editable profile columns only. Deliberately excludes standing, pool, stage,
# status, cycle_id, applicant_id — writing standing/pool would also trip the
# admin-only pool guard trigger. Each entry: (column, sql_cast, transform).
_PROFILE_FIELDS: dict[str, tuple] = {
    "first_name": ("first_name", "", _clean_str),
    "middle_name": ("middle_name", "", _clean_str_null),
    "last_name": ("last_name", "", _clean_str),
    "email": ("email", "", lambda v: _clean_str(v).lower() if v is not None else None),
    "phone": ("phone", "", _clean_str_null),
    "grad_year": ("grad_year", "", lambda v: v),
    "majors": ("majors", "", _clean_str),
    "minor": ("minor", "", _clean_str_null),
    "gpa": ("gpa", "::numeric", lambda v: f"{v:.2f}" if v is not None else None),
    "gpa_type": ("gpa_type", "::gpa_type", lambda v: v),
    "hear_about": ("hear_about", "::hear_about[]", lambda v: list(v or [])),
}


def _affected(command_tag: str) -> int:
    """Parse the row count out of an asyncpg command tag like 'UPDATE 1'."""
    try:
        return int(command_tag.split()[-1])
    except (ValueError, IndexError):
        return 0


async def update_application(
    pool: asyncpg.Pool, application_id, payload: ApplicationUpdatePayload, principal: User
) -> ApplicationOut:
    app_id = str(application_id)
    provided = payload.model_fields_set

    async with pool.acquire() as conn:
        async with handle_db_errors():
            async with conn.transaction():
                await install_request_context(conn, principal)

                # (a) Fetch the target under RLS. None -> not visible to this caller
                # (missing OR not theirs) -> 404, leak-free.
                current = await conn.fetchrow(
                    "select id, applicant_id, cycle_id, standing from applications "
                    "where id = $1::uuid",
                    app_id,
                )
                if current is None:
                    raise NotFoundError("Application not found")

                # (b) Standing lock: reject a real change, ignore a matching value,
                # and NEVER write standing/pool.
                if (
                    "standing" in provided
                    and payload.standing is not None
                    and payload.standing != current["standing"]
                ):
                    raise StandingLockedError(
                        "standing can't be changed after submission; contact an admin."
                    )

                # (c) Partial profile update. updated_at is always set so a closed
                # cycle is detected uniformly (0 rows -> 403), matching the client
                # which always touched updated_at.
                set_parts: list[str] = []
                params: list = []
                for field, (col, cast, transform) in _PROFILE_FIELDS.items():
                    if field in provided:
                        params.append(transform(getattr(payload, field)))
                        set_parts.append(f"{col} = ${len(params)}{cast}")
                set_parts.append("updated_at = now()")
                params.append(app_id)
                tag = await conn.execute(
                    f"update applications set {', '.join(set_parts)} "
                    f"where id = ${len(params)}::uuid",
                    *params,
                )
                if _affected(tag) == 0:
                    # (a) already proved the row is the caller's own, so a 0-row
                    # update means the applications_update cycle-open condition failed.
                    raise CycleClosedError("applications are closed for this cycle.")

                # (d) Upserts — same conflict targets and row-building as create.
                if "responses" in provided:
                    response_rows = build_response_rows(app_id, payload.responses)
                    if response_rows:
                        await conn.executemany(
                            """
                            insert into application_responses
                                (application_id, question_id, answer, word_count)
                            values ($1::uuid, $2::uuid, $3, $4)
                            on conflict (application_id, question_id) do update
                                set answer = excluded.answer,
                                    word_count = excluded.word_count,
                                    updated_at = now()
                            """,
                            response_rows,
                        )

                doc_rows = build_document_rows(app_id, payload)
                if doc_rows:
                    await conn.executemany(
                        """
                        insert into documents
                            (application_id, kind, storage_path, filename, content_type, byte_size)
                        values ($1::uuid, $2::document_kind, $3, $4, $5, $6)
                        on conflict (application_id, kind) do update
                            set storage_path = excluded.storage_path,
                                filename = excluded.filename,
                                content_type = excluded.content_type,
                                byte_size = excluded.byte_size
                        """,
                        doc_rows,
                    )

                demo = payload.demographics
                if demo and any([demo.gender, demo.race_ethnicity, demo.first_gen, demo.school]):
                    # Update upsert does NOT stamp submitted_at (client parity).
                    await conn.execute(
                        """
                        insert into demographics (
                            application_id, gender, race_ethnicity, first_gen, school
                        )
                        values (
                            $1::uuid, $2::gender, $3::race_ethnicity[], $4::first_gen, $5::school
                        )
                        on conflict (application_id) do update
                            set gender = excluded.gender,
                                race_ethnicity = excluded.race_ethnicity,
                                first_gen = excluded.first_gen,
                                school = excluded.school
                        """,
                        app_id,
                        demo.gender or "undisclosed",
                        list(demo.race_ethnicity or ["undisclosed"]),
                        demo.first_gen or "undisclosed",
                        demo.school or "undisclosed",
                    )

                # (e) Read back INSIDE the transaction while still impersonating.
                result = await load_application(conn, app_id)

        return result
