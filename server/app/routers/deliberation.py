from typing import Any

from fastapi import APIRouter, Depends

from app.auth import current_user
from app.deps import get_pool
from app.schemas import (
    DeliberationAdvancePayload,
    DeliberationResetPayload,
    DeliberationStatusPayload,
    User,
)
from app.services import deliberation

router = APIRouter(prefix="/api/deliberation", tags=["deliberation"])


@router.post("/advance", response_model=None)
async def advance_candidates(
    payload: DeliberationAdvancePayload,
    principal: User = Depends(current_user),
    pool: Any = Depends(get_pool),
) -> None:
    await deliberation.advance_candidates(pool, principal, payload)


@router.post("/status", response_model=None)
async def set_candidate_status(
    payload: DeliberationStatusPayload,
    principal: User = Depends(current_user),
    pool: Any = Depends(get_pool),
) -> None:
    await deliberation.set_candidate_status(pool, principal, payload)


@router.post("/reset", response_model=None)
async def reset_candidate_status(
    payload: DeliberationResetPayload,
    principal: User = Depends(current_user),
    pool: Any = Depends(get_pool),
) -> None:
    await deliberation.reset_candidate_status(pool, principal, payload)
