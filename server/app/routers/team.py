"""Team management routes."""

from fastapi import APIRouter, Body, Depends, Path, status

from ..auth import current_user
from ..deps import get_pool
from ..schemas import TeamInvitePayload, TeamSetRolePayload, User
from ..services.team import invite_staff, revoke_invite, set_user_role

router = APIRouter(prefix="/api/team", tags=["Team"])


@router.post("/invite", status_code=status.HTTP_204_NO_CONTENT)
async def invite_staff_endpoint(
    payload: TeamInvitePayload = Body(...),
    user: User = Depends(current_user),
    pool=Depends(get_pool),
):
    await invite_staff(pool, payload, user)


@router.delete("/invite/{email}", status_code=status.HTTP_204_NO_CONTENT)
async def revoke_invite_endpoint(
    email: str = Path(...),
    user: User = Depends(current_user),
    pool=Depends(get_pool),
):
    await revoke_invite(pool, email, user)


@router.patch("/roles/{user_id}", status_code=status.HTTP_204_NO_CONTENT)
async def set_user_role_endpoint(
    user_id: str = Path(...),
    payload: TeamSetRolePayload = Body(...),
    user: User = Depends(current_user),
    pool=Depends(get_pool),
):
    await set_user_role(pool, user_id, payload, user)
