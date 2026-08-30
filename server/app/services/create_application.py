"""Create an application as ONE atomic transaction, under RLS impersonation.

This is the write that used to run as four-to-five separate, non-transactional
supabase-js calls from the browser (client/src/api/applications.ts). A tab close
or network drop mid-sequence could leave a half-created application. Here the
`applications`, `application_responses`, `documents`, `demographics`, and
`application_events` inserts all commit together or not at all.

Defense-in-depth (Slice 1.5): the backend connects as a non-owner, NOBYPASSRLS
login role. At the start of the transaction it installs the verified JWT claims
and `SET LOCAL ROLE authenticated`, both transaction-local (reset on
commit/rollback, so they are safe with the 6543 transaction pooler). Every insert
below is therefore subject to the same RLS policies and stage/status triggers as
the browser's authenticated user — the app-layer sub==applicant_id check in the
router is a friendly early guard in front of that, not the only line of defense.

Two deliberate changes from the old client behaviour, both toward integrity:
  * demographics and the audit event were "non-fatal" (swallowed) on the client;
    here they are part of the atomic write.
  * a duplicate key surfaces as a typed conflict (409) with a specific message.

Everything is parameterized ($1, $2, …). Postgres enum and uuid parameters are
sent as text and cast in-SQL, so no value is ever concatenated into a statement.
"""

from __future__ import annotations

from datetime import datetime

import asyncpg

from ..schemas import ApplicationOut, ApplicationSubmissionPayload, EssayResponseOut, User

# DEFERRED PLACEHOLDER byte sizes, carried over verbatim from the old client. The
# real file bytes live in Supabase Storage and are uploaded separately; the DB row
# only records metadata, and `documents.byte_size` has a `> 0` check. Product has
# deferred the data-quality fix (real sizes) to a later slice, so DO NOT change
# these values or the behaviour that writes them — this preserves parity with the
# pre-migration client exactly.
_RESUME_BYTES = 184320
_NAME_BLOCKED_BYTES = 181248
_HEADSHOT_BYTES = 102400

# Map Postgres unique/pk constraint names to friendly 409 messages.
_CONFLICT_MESSAGES = {
    "applications_cycle_id_applicant_id_key": (
        "You already have an application in this cycle."
    ),
    "applications_cycle_email_idx": (
        "An application with this email address already exists in this cycle."
    ),
    "application_responses_pkey": (
        "Duplicate response: the same question was answered more than once."
    ),
    "documents_application_id_kind_key": (
        "Duplicate document: more than one file of the same kind was supplied."
    ),
    "demographics_pkey": "Demographics were submitted more than once.",
}


class ConflictError(Exception):
    """A uniqueness constraint was violated; `message` is user-facing."""

    def __init__(self, message: str, constraint: str | None = None):
        super().__init__(message)
        self.message = message
        self.constraint = constraint


def _word_count(answer: str | None) -> int:
    return len((answer or "").split())


def _clean_storage_path(raw: str | None, fallback: str) -> str:
    raw = (raw or "").strip()
    if raw and not raw.startswith("http") and not raw.startswith("blob:"):
        return raw
    return fallback


async def _install_request_context(conn: asyncpg.Connection, principal: User) -> None:
    """Reconstruct the request's auth context on this connection, transaction-local.

    Sets both the JSON `request.jwt.claims` (what Supabase's auth.uid() reads) and
    the flat `request.jwt.claim.sub` (what the CI auth shim reads), then assumes the
    authenticated role. All reset automatically at COMMIT/ROLLBACK.
    """
    await conn.execute("select set_config('request.jwt.claims', $1, true)", principal.pg_claims())
    await conn.execute("select set_config('request.jwt.claim.sub', $1, true)", principal.id)
    await conn.execute("set local role authenticated")


async def create_application(
    pool: asyncpg.Pool, payload: ApplicationSubmissionPayload, principal: User
) -> ApplicationOut:
    pool_value = "freshman" if payload.standing == "freshman" else "sophomore_plus"

    async with pool.acquire() as conn:
        try:
            async with conn.transaction():
                await _install_request_context(conn, principal)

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
                response_rows = [
                    (app_id, r.prompt_id, r.answer or "", _word_count(r.answer))
                    for r in payload.responses
                    if r.prompt_id
                ]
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
                doc_rows: list[tuple] = []
                if payload.resume_filename:
                    doc_rows.append(
                        (
                            app_id,
                            "resume",
                            _clean_storage_path(payload.resume_url, f"{app_id}/resume.pdf"),
                            payload.resume_filename,
                            "application/pdf",
                            _RESUME_BYTES,
                        )
                    )
                if payload.name_blocked_resume_filename:
                    doc_rows.append(
                        (
                            app_id,
                            "name_blocked_resume",
                            _clean_storage_path(
                                payload.name_blocked_resume_url,
                                f"{app_id}/name_blocked_resume.pdf",
                            ),
                            payload.name_blocked_resume_filename,
                            "application/pdf",
                            _NAME_BLOCKED_BYTES,
                        )
                    )
                if payload.headshot_filename:
                    doc_rows.append(
                        (
                            app_id,
                            "headshot",
                            f"{app_id}/headshot.jpg",
                            payload.headshot_filename,
                            "image/jpeg",
                            _HEADSHOT_BYTES,
                        )
                    )
                if doc_rows:
                    await conn.executemany(
                        """
                        insert into documents
                            (application_id, kind, storage_path, filename, content_type, byte_size)
                        values ($1::uuid, $2::document_kind, $3, $4, $5, $6)
                        """,
                        doc_rows,
                    )

                # --- demographics (optional) ---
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
                # never from the request body — and this also satisfies the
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

                # Read the created row back INSIDE the transaction, while still
                # impersonating (after commit the role resets to the privilege-less
                # app_backend, which cannot read these tables).
                result = await _load_application(conn, app_id)
        except asyncpg.UniqueViolationError as exc:
            constraint = exc.constraint_name
            message = _CONFLICT_MESSAGES.get(
                constraint or "", "This application conflicts with an existing record."
            )
            raise ConflictError(message, constraint) from exc

        return result


async def _load_application(conn: asyncpg.Connection, app_id) -> ApplicationOut:
    """Reproduce getMyApplication's read so the endpoint returns the same shape."""
    row = await conn.fetchrow(
        """
        select id, applicant_id, full_name, first_name, middle_name, last_name,
               email, phone, grad_year, standing, majors, minor, gpa, gpa_type,
               hear_about, stage, status, submitted_at
        from applications where id = $1::uuid
        """,
        app_id,
    )

    response_rows = await conn.fetch(
        """
        select r.answer, q.id as prompt_id, q.prompt, q.position
        from application_responses r
        join questions q on q.id = r.question_id
        where r.application_id = $1::uuid
        order by q.position
        """,
        app_id,
    )
    responses = [
        EssayResponseOut(prompt_id=str(r["prompt_id"]), prompt=r["prompt"], answer=r["answer"])
        for r in response_rows
    ]

    doc_rows = await conn.fetch(
        "select kind, storage_path, filename from documents where application_id = $1::uuid",
        app_id,
    )
    by_kind = {d["kind"]: d for d in doc_rows}
    resume = by_kind.get("resume")
    name_blocked = by_kind.get("name_blocked_resume")
    headshot = by_kind.get("headshot")

    submitted = row["submitted_at"]

    return ApplicationOut(
        id=str(row["id"]),
        applicant_id=str(row["applicant_id"]),
        full_name=row["full_name"],
        first_name=row["first_name"],
        middle_name=row["middle_name"],
        last_name=row["last_name"],
        email=row["email"],
        phone=row["phone"],
        grad_year=row["grad_year"],
        standing=row["standing"],
        major=row["majors"],
        majors=row["majors"],
        minor=row["minor"],
        gpa=float(row["gpa"]),
        gpa_type=row["gpa_type"],
        hear_about=list(row["hear_about"] or []),
        submitted_at=submitted.isoformat() if isinstance(submitted, datetime) else submitted,
        stage=row["stage"],
        status=row["status"],
        resume_url=resume["storage_path"] if resume else "",
        resume_filename=resume["filename"] if resume else "",
        name_blocked_resume_url=name_blocked["storage_path"] if name_blocked else "",
        name_blocked_resume_filename=name_blocked["filename"] if name_blocked else "",
        headshot_filename=headshot["filename"] if headshot else "",
        responses=responses,
        assigned_reviewer_ids=[],
    )
