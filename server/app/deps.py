"""Shared FastAPI dependencies."""

from __future__ import annotations

import asyncpg
from fastapi import Request


def get_pool(request: Request) -> asyncpg.Pool:
    """The asyncpg pool opened at startup (see main.lifespan)."""
    return request.app.state.pool
