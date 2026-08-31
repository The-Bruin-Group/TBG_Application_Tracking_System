"""Pairwise comparison submit endpoint (Slice 4)."""

from __future__ import annotations

from uuid import UUID

import asyncpg
from fastapi import APIRouter, Depends, HTTPException, status

from ..auth import current_user
from ..deps import get_pool
from ..schemas import (
    PairwiseAssignmentsOut,
    PairwiseAssignmentsPayload,
    PairwiseSubmitOut,
    PairwiseSubmitPayload,
    User,
)
from ..services._common import AdminOnlyError, ForbiddenError, InvalidRequestError, NotFoundError
from ..services.pairwise import bulk_insert_assignments, submit_comparison

router = APIRouter(prefix="/api/pairwise", tags=["pairwise"])


@router.post("/assignments", response_model=PairwiseAssignmentsOut)
async def bulk_insert_assignments_endpoint(
    payload: PairwiseAssignmentsPayload,
    user: User = Depends(current_user),
    pool: asyncpg.Pool = Depends(get_pool),
) -> PairwiseAssignmentsOut:
    """Bulk insert pairwise assignments (admin only)."""
    try:
        return await bulk_insert_assignments(pool, payload, user)
    except AdminOnlyError as exc:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail=str(exc)) from exc
    except ForbiddenError as exc:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail=exc.message) from exc


@router.post("/comparisons/{comparison_id}/submit", response_model=PairwiseSubmitOut)
async def submit_comparison_endpoint(
    comparison_id: UUID,  # malformed id -> 422 automatically
    payload: PairwiseSubmitPayload,
    user: User = Depends(current_user),
    pool: asyncpg.Pool = Depends(get_pool),
) -> PairwiseSubmitOut:
    """Submit the caller's own comparison (RLS pairwise_own/write_own). A comparison
    that isn't the caller's is 404; a winner not among the two applications is 422."""
    try:
        return await submit_comparison(pool, comparison_id, payload, user)
    except NotFoundError as exc:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=str(exc)) from exc
    except InvalidRequestError as exc:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY, detail=exc.message
        ) from exc
    except ForbiddenError as exc:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail=exc.message) from exc
