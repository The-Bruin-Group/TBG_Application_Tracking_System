"""asyncpg connection pool.

The pool targets Supabase's transaction pooler (port 6543). Two consequences of
the pooler that this module encodes:

  * `statement_cache_size=0` — the transaction pooler multiplexes server
    connections, so prepared statements cached client-side can bind to the wrong
    backend. Disabling the cache avoids "prepared statement does not exist".
  * a small pool — the pooler is the real connection multiplexer; the app just
    needs a handful of slots.
"""

from __future__ import annotations

import asyncpg

from .settings import settings


async def create_pool() -> asyncpg.Pool:
    return await asyncpg.create_pool(
        dsn=settings.database_url,
        min_size=1,
        max_size=10,
        statement_cache_size=0,
        command_timeout=30,
    )
