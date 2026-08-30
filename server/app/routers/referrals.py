"""Referrals routes."""

from fastapi import APIRouter, Body, Depends, Path, status

from ..auth import current_user
from ..deps import get_pool
from ..schemas import ReferralOut, ReferralSavePayload, User
from ..services.referrals import delete_referral, save_referral

router = APIRouter(prefix="/api/referrals", tags=["Referrals"])


@router.put("", response_model=ReferralOut)
async def save_referral_endpoint(
    payload: ReferralSavePayload = Body(...),
    user: User = Depends(current_user),
    pool=Depends(get_pool),
):
    return await save_referral(pool, payload, user)


@router.delete("/{referral_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_referral_endpoint(
    referral_id: str = Path(...),
    user: User = Depends(current_user),
    pool=Depends(get_pool),
):
    await delete_referral(pool, referral_id, user)
