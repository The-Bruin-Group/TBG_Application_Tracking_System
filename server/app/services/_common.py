"""Shared machinery for the application write services (create + update).

Impersonation, row-building, read-back, and the typed domain errors live here so
create_application and update_application stay parity-identical where they overlap
and diverge only where they must (INSERT vs UPSERT, audit event, standing lock).
"""

from __future__ import annotations

from contextlib import asynccontextmanager
from datetime import datetime
from uuid import UUID

import asyncpg

from ..schemas import (
    ApplicationOut,
    ApplicationSubmissionPayload,
    ApplicationUpdatePayload,
    EssayResponseOut,
    ResponseIn,
    User,
)

# DEFERRED PLACEHOLDER byte sizes, carried over verbatim from the old client. The
# real file bytes live in Supabase Storage and are uploaded separately; the DB row
# only records metadata, and `documents.byte_size` has a `> 0` check. Product has
# deferred the data-quality fix (real sizes) to a later slice, so DO NOT change
# these values or the behaviour that writes them — this preserves parity with the
# pre-migration client exactly.
RESUME_BYTES = 184320
NAME_BLOCKED_BYTES = 181248
HEADSHOT_BYTES = 102400

# Map Postgres unique/pk constraint names to friendly 409 messages.
_CONFLICT_MESSAGES = {
    "applications_cycle_id_applicant_id_key": "You already have an application in this cycle.",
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
    """A uniqueness constraint was violated; `message` is user-facing (409)."""

    def __init__(self, message: str, constraint: str | None = None):
        super().__init__(message)
        self.message = message
        self.constraint = constraint


class NotFoundError(Exception):
    """The target application is not visible to the caller under RLS (404).

    Deliberately covers both 'does not exist' and 'not the caller's own': RLS
    returns nothing for a row that isn't yours, and we return 404 for both so the
    endpoint never reveals whether an id exists.
    """


class StandingLockedError(Exception):
    """The caller tried to change `standing` after submission (422)."""


class AdminOnlyError(Exception):
    """The action requires the app-level admin role, which the caller lacks (403).

    Raised by the app-layer current_role_is('admin') check, and also mapped from a
    Postgres 42501 raised by the fail-closed protect_application_stage_status
    trigger (the DB backstop)."""


class ForbiddenError(Exception):
    """An RLS policy denied the write (Postgres 42501) — e.g. a non-staff caller
    hitting reviews_write_own. `message` is user-facing (403)."""

    def __init__(self, message: str = "You are not allowed to perform this action"):
        super().__init__(message)
        self.message = message


class InvalidRequestError(Exception):
    """A semantic validation failure the schema can't express (422)."""

    def __init__(self, message: str):
        super().__init__(message)
        self.message = message


class CycleClosedError(Exception):
    """The application row exists and is the caller's, but the cycle-open RLS
    condition rejected the write — the cycle is closed (403)."""


@asynccontextmanager
async def handle_db_errors(default_forbidden_msg: str | None = None):
    """Centralized mapping of asyncpg exceptions to typed domain errors.

    - UniqueViolationError -> ConflictError (409)
    - ForeignKeyViolationError -> InvalidRequestError (422)
    - CheckViolationError -> InvalidRequestError (422)
    - NotNullViolationError -> InvalidRequestError (422)
    - InsufficientPrivilegeError -> ForbiddenError (403)
    - DataError / StringDataRightTruncationError -> InvalidRequestError (422)
    """
    try:
        yield
    except asyncpg.UniqueViolationError as exc:
        raise conflict_from(exc) from exc
    except asyncpg.ForeignKeyViolationError as exc:
        raise InvalidRequestError(
            f"Referenced record does not exist ({exc.constraint_name or 'foreign key'})."
        ) from exc
    except asyncpg.CheckViolationError as exc:
        raise InvalidRequestError(
            f"Validation check failed: {exc.constraint_name or 'check constraint'}."
        ) from exc
    except asyncpg.NotNullViolationError as exc:
        raise InvalidRequestError(
            f"Missing required field: {exc.column_name or 'non-null constraint'}."
        ) from exc
    except asyncpg.InsufficientPrivilegeError as exc:
        msg = default_forbidden_msg or "You are not allowed to perform this action"
        raise ForbiddenError(msg) from exc
    except (
        asyncpg.DataError,
        asyncpg.StringDataRightTruncationError,
        asyncpg.NumericValueOutOfRangeError,
    ) as exc:
        raise InvalidRequestError(f"Invalid input data: {exc}") from exc


def conflict_from(exc: asyncpg.UniqueViolationError) -> ConflictError:
    constraint = exc.constraint_name
    message = _CONFLICT_MESSAGES.get(
        constraint or "", "This application conflicts with an existing record."
    )
    return ConflictError(message, constraint)


def word_count(answer: str | None) -> int:
    return len((answer or "").split())


def clean_storage_path(raw: str | None, fallback: str) -> str:
    raw = (raw or "").strip()
    if raw and not raw.startswith("http") and not raw.startswith("blob:"):
        return raw
    return fallback


async def install_request_context(conn: asyncpg.Connection, principal: User) -> None:
    """Reconstruct the request's auth context on this connection, transaction-local.

    Sets both the JSON `request.jwt.claims` (what Supabase's auth.uid() reads) and
    the flat `request.jwt.claim.sub` (what the CI auth shim reads), then assumes the
    authenticated role. All reset automatically at COMMIT/ROLLBACK.
    """
    await conn.execute("select set_config('request.jwt.claims', $1, true)", principal.pg_claims())
    await conn.execute("select set_config('request.jwt.claim.sub', $1, true)", principal.id)
    await conn.execute("set local role authenticated")


def build_response_rows(
    app_id: UUID | str, responses: list[ResponseIn] | None
) -> list[tuple[UUID | str, str, str, int]]:
    """(application_id, question_id, answer, word_count) tuples — identical for
    create's INSERT and update's UPSERT."""
    return [
        (app_id, r.prompt_id, r.answer or "", word_count(r.answer))
        for r in (responses or [])
        if r.prompt_id
    ]


def build_document_rows(
    app_id: UUID | str, payload: ApplicationSubmissionPayload | ApplicationUpdatePayload
) -> list[tuple[UUID | str, str, str, str, str, int]]:
    """(application_id, kind, storage_path, filename, content_type, byte_size) tuples.

    Duck-typed on the payload (both the create and update models expose the same
    resume/name_blocked/headshot fields).
    """
    rows: list[tuple[UUID | str, str, str, str, str, int]] = []
    if payload.resume_filename:
        rows.append(
            (
                app_id,
                "resume",
                clean_storage_path(payload.resume_url, f"{app_id}/resume.pdf"),
                payload.resume_filename,
                "application/pdf",
                RESUME_BYTES,
            )
        )
    if payload.name_blocked_resume_filename:
        rows.append(
            (
                app_id,
                "name_blocked_resume",
                clean_storage_path(
                    payload.name_blocked_resume_url, f"{app_id}/name_blocked_resume.pdf"
                ),
                payload.name_blocked_resume_filename,
                "application/pdf",
                NAME_BLOCKED_BYTES,
            )
        )
    if payload.headshot_filename:
        rows.append(
            (
                app_id,
                "headshot",
                f"{app_id}/headshot.jpg",
                payload.headshot_filename,
                "image/jpeg",
                HEADSHOT_BYTES,
            )
        )
    return rows


async def load_application(conn: asyncpg.Connection, app_id: UUID | str) -> ApplicationOut:
    """Reproduce getMyApplication's read so the endpoints return the same shape.
    Must be called INSIDE the impersonated transaction (own-row reads under RLS)."""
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
