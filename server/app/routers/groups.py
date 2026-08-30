import asyncpg
from fastapi import APIRouter, Depends

from ..auth import current_user
from ..deps import get_pool
from ..schemas import (
    ClaimGroupPayload,
    ClaimGroupResult,
    GenerateGroupsPayload,
    GenerateGroupsResult,
    ResetGroupsPayload,
    ResetGroupsResult,
    User,
)
from ..services import groups as groups_service

router = APIRouter(prefix="/groups", tags=["groups"])


@router.post("/generate", response_model=GenerateGroupsResult)
async def generate_groups(
    payload: GenerateGroupsPayload,
    pool: asyncpg.Pool = Depends(get_pool),
    principal: User = Depends(current_user),
):
    return await groups_service.generate_groups(pool, principal, payload)


@router.post("/claim", response_model=ClaimGroupResult)
async def claim_group(
    payload: ClaimGroupPayload,
    pool: asyncpg.Pool = Depends(get_pool),
    principal: User = Depends(current_user),
):
    return await groups_service.claim_group(pool, principal, payload)


@router.post("/reset", response_model=ResetGroupsResult)
async def reset_groups(
    payload: ResetGroupsPayload,
    pool: asyncpg.Pool = Depends(get_pool),
    principal: User = Depends(current_user),
):
    return await groups_service.reset_groups(pool, principal, payload)
