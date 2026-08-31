"""Application configuration, loaded from the environment (server/.env in dev).

Nothing here may ever reach the browser: DATABASE_URL and SUPABASE_JWT_SECRET are
server-side only. The client's public config lives in client/.env instead.
"""

from __future__ import annotations

from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_file=".env", env_file_encoding="utf-8", extra="ignore")

    # Postgres connection string. Connect as the dedicated `app_backend` login role
    # (NOT owner, NOBYPASSRLS, NOINHERIT — see db/migrations/034): the service
    # `SET LOCAL ROLE authenticated` per request, so RLS always applies. Prefer
    # Supabase's TRANSACTION pooler (port 6543); the per-request role/claims are
    # transaction-local and therefore pooler-safe.
    database_url: str

    # The secret Supabase signs its auth JWTs with (Dashboard → Settings → API →
    # JWT Secret). Used to VERIFY the bearer token on every request. If the project
    # is on asymmetric (RS256/ES256) keys instead, this path needs the JWKS flow —
    # see auth.py.
    supabase_jwt_secret: str

    # Comma-separated list of allowed browser origins for CORS (the Cloudflare Pages
    # URL, plus http://localhost:5173 in dev).
    cors_origin: str = "http://localhost:5173"

    # Optional regex pattern for allowed origins (e.g. Cloudflare Pages preview deployments)
    cors_origin_regex: str | None = r"^https:\/\/(?:[a-zA-Z0-9-]+\.)*pages\.dev$"

    port: int = 8000
    env: str = "development"

    @property
    def cors_origins(self) -> list[str]:
        return [o.strip() for o in self.cors_origin.split(",") if o.strip()]


settings = Settings()  # type: ignore[call-arg]
