"""Application submission + edit endpoints (Slices 1–2 of the backend migration)."""

from __future__ import annotations

from uuid import UUID

import asyncpg
from fastapi import APIRouter, Depends, HTTPException, status

from ..auth import current_user
from ..deps import get_pool
from ..schemas import (
    ApplicationOut,
    ApplicationSubmissionPayload,
    ApplicationUpdatePayload,
    StageStatusOut,
    StatusUpdatePayload,
    User,
)
from ..services._common import (
    AdminOnlyError,
    ConflictError,
    CycleClosedError,
    NotFoundError,
    StandingLockedError,
)
from ..services.admin_actions import advance_stage, set_status
from ..services.create_application import create_application
from ..services.update_application import update_application

router = APIRouter(prefix="/api", tags=["applications"])


@router.post(
    "/applications",
    response_model=ApplicationOut,
    status_code=status.HTTP_201_CREATED,
)
async def submit_application(
    payload: ApplicationSubmissionPayload,
    user: User = Depends(current_user),
    pool: asyncpg.Pool = Depends(get_pool),
) -> ApplicationOut:
    # Friendly early guard in front of RLS (defense-in-depth): an applicant may only
    # create their OWN application. Even without this, RLS denies a mismatch under
    # impersonation — see create_application.
    if user.id != payload.applicant_id:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="You can only submit an application for your own account",
        )

    try:
        return await create_application(pool, payload, user)
    except ConflictError as exc:
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail=exc.message) from exc


@router.patch("/applications/{application_id}", response_model=ApplicationOut)
async def edit_application(
    application_id: UUID,  # malformed id -> 422 automatically
    payload: ApplicationUpdatePayload,
    user: User = Depends(current_user),
    pool: asyncpg.Pool = Depends(get_pool),
) -> ApplicationOut:
    # Ownership is enforced by RLS inside the transaction (a non-owned/missing id
    # returns 404, leak-free) — no app-layer owner check here on purpose.
    try:
        return await update_application(pool, application_id, payload, user)
    except NotFoundError as exc:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=str(exc)) from exc
    except StandingLockedError as exc:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY, detail=str(exc)
        ) from exc
    except CycleClosedError as exc:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail=str(exc)) from exc
    except ConflictError as exc:
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail=exc.message) from exc


@router.post("/applications/{application_id}/advance", response_model=StageStatusOut)
async def advance_application(
    application_id: UUID,  # malformed id -> 422 automatically
    user: User = Depends(current_user),
    pool: asyncpg.Pool = Depends(get_pool),
) -> StageStatusOut:
    """Admin-only: move an applicant one cohort stage forward (no-op at the end)."""
    try:
        result = await advance_stage(pool, application_id, user)
    except AdminOnlyError as exc:
        # Authorization is checked before existence, so a non-admin gets 403 even
        # for a missing id (they may not probe existence).
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail=str(exc)) from exc
    except NotFoundError as exc:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=str(exc)) from exc
    return StageStatusOut(**result)


@router.post("/applications/{application_id}/status", response_model=StageStatusOut)
async def set_application_status(
    application_id: UUID,
    payload: StatusUpdatePayload,
    user: User = Depends(current_user),
    pool: asyncpg.Pool = Depends(get_pool),
) -> StageStatusOut:
    """Admin-only: record a decision; accepted/rejected also land on 'decision'."""
    try:
        result = await set_status(pool, application_id, payload.status, user)
    except AdminOnlyError as exc:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail=str(exc)) from exc
    except NotFoundError as exc:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=str(exc)) from exc
    return StageStatusOut(**result)
