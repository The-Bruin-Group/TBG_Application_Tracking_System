"""FastAPI application entrypoint.

Run in dev:  uvicorn app.main:app --reload --port 8000
OpenAPI:     http://localhost:8000/openapi.json  (the client generates its typed
             API client from this — see client `npm run gen:api`)
"""

from __future__ import annotations

from contextlib import asynccontextmanager

from fastapi import FastAPI, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse

from .db import create_pool
from .middleware import MaxBodySizeMiddleware
from .routers import (
    applications,
    attendance,
    deliberation,
    groups,
    pairwise,
    referrals,
    reviews,
    team,
)
from .services._common import (
    AdminOnlyError,
    ConflictError,
    CycleClosedError,
    ForbiddenError,
    InvalidRequestError,
    NotFoundError,
    StandingLockedError,
)
from .settings import settings


@asynccontextmanager
async def lifespan(app: FastAPI):
    app.state.pool = await create_pool()
    try:
        yield
    finally:
        await app.state.pool.close()


app = FastAPI(title="TBG ATS API", version="0.1.0", lifespan=lifespan)

# Bound the request body before anything buffers it (DoS guard).
app.add_middleware(MaxBodySizeMiddleware)

app.add_middleware(
    CORSMiddleware,
    allow_origins=settings.cors_origins,
    allow_origin_regex=settings.cors_origin_regex,
    allow_credentials=False,  # auth travels in the Authorization header, not cookies
    allow_methods=["*"],
    allow_headers=["*"],
)


@app.exception_handler(NotFoundError)
async def not_found_handler(_: Request, exc: NotFoundError) -> JSONResponse:
    return JSONResponse(status_code=404, content={"detail": str(exc)})


@app.exception_handler(ConflictError)
async def conflict_handler(_: Request, exc: ConflictError) -> JSONResponse:
    return JSONResponse(status_code=409, content={"detail": exc.message})


@app.exception_handler(StandingLockedError)
async def standing_locked_handler(_: Request, exc: StandingLockedError) -> JSONResponse:
    return JSONResponse(status_code=422, content={"detail": str(exc)})


@app.exception_handler(InvalidRequestError)
async def invalid_request_handler(_: Request, exc: InvalidRequestError) -> JSONResponse:
    return JSONResponse(status_code=422, content={"detail": exc.message})


@app.exception_handler(CycleClosedError)
async def cycle_closed_handler(_: Request, exc: CycleClosedError) -> JSONResponse:
    return JSONResponse(status_code=403, content={"detail": str(exc)})


@app.exception_handler(AdminOnlyError)
async def admin_only_handler(_: Request, exc: AdminOnlyError) -> JSONResponse:
    return JSONResponse(status_code=403, content={"detail": str(exc)})


@app.exception_handler(ForbiddenError)
async def forbidden_handler(_: Request, exc: ForbiddenError) -> JSONResponse:
    return JSONResponse(status_code=403, content={"detail": exc.message})


app.include_router(applications.router)
app.include_router(attendance.router)
app.include_router(reviews.router)
app.include_router(referrals.router)
app.include_router(pairwise.router)
app.include_router(team.router)
app.include_router(deliberation.router)
app.include_router(groups.router)


@app.get("/health", tags=["meta"])
async def health() -> dict[str, str]:
    return {"status": "ok"}
