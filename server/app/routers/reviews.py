"""Reviewer review save endpoint (Slice 4)."""

from __future__ import annotations

import asyncpg
from fastapi import APIRouter, Depends, HTTPException, status

from ..auth import current_user
from ..deps import get_pool
from ..schemas import ReviewOut, ReviewSavePayload, User
from ..services._common import ForbiddenError
from ..services.reviews import save_review

router = APIRouter(prefix="/api", tags=["reviews"])


@router.put("/reviews", response_model=ReviewOut)
async def save_review_endpoint(
    payload: ReviewSavePayload,
    user: User = Depends(current_user),
    pool: asyncpg.Pool = Depends(get_pool),
) -> ReviewOut:
    """Upsert the caller's review. reviewer_id is taken from the token (auth.uid()),
    never the payload; RLS (reviews_write_own) requires the caller be staff."""
    try:
        return await save_review(pool, payload, user)
    except ForbiddenError as exc:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail=exc.message) from exc
