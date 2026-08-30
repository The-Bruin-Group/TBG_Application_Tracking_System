"""Attendance routes."""

from fastapi import APIRouter, Body, Depends, status

from ..auth import current_user
from ..deps import get_pool
from ..schemas import AttendanceCheckInPayload, AttendanceUndoPayload, User
from ..services.attendance import check_in, undo_check_in

router = APIRouter(prefix="/api/attendance", tags=["Attendance"])


@router.post("", status_code=status.HTTP_204_NO_CONTENT)
async def check_in_endpoint(
    payload: AttendanceCheckInPayload = Body(...),
    user: User = Depends(current_user),
    pool=Depends(get_pool),
):
    await check_in(pool, payload, user)


@router.delete("", status_code=status.HTTP_204_NO_CONTENT)
async def undo_check_in_endpoint(
    payload: AttendanceUndoPayload = Body(...),
    user: User = Depends(current_user),
    pool=Depends(get_pool),
):
    await undo_check_in(pool, payload, user)
