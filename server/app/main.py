"""FastAPI application entrypoint.

Run in dev:  uvicorn app.main:app --reload --port 8000
OpenAPI:     http://localhost:8000/openapi.json  (the client generates its typed
             API client from this — see client `npm run gen:api`)
"""

from __future__ import annotations

from contextlib import asynccontextmanager

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware

from .db import create_pool
from .middleware import MaxBodySizeMiddleware
from .routers import applications, pairwise, reviews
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
    allow_credentials=False,  # auth travels in the Authorization header, not cookies
    allow_methods=["*"],
    allow_headers=["*"],
)

app.include_router(applications.router)
app.include_router(reviews.router)
app.include_router(pairwise.router)


@app.get("/health", tags=["meta"])
async def health() -> dict[str, str]:
    return {"status": "ok"}
