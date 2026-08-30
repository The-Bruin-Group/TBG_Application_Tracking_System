"""Application submission endpoint (Slice 1 of the backend migration)."""

from __future__ import annotations

import asyncpg
from fastapi import APIRouter, Depends, HTTPException, status

from ..auth import current_user
from ..deps import get_pool
from ..schemas import ApplicationOut, ApplicationSubmissionPayload, User
from ..services.create_application import ConflictError, create_application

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
