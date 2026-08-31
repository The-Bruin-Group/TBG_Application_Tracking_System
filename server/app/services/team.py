"""Team management writes logic."""

import asyncpg

from ..schemas import TeamInvitePayload, TeamSetRolePayload, User
from ._common import ForbiddenError, InvalidRequestError, handle_db_errors, install_request_context


async def invite_staff(pool: asyncpg.Pool, payload: TeamInvitePayload, principal: User) -> None:
    async with pool.acquire() as conn:
        async with handle_db_errors():
            async with conn.transaction():
                await install_request_context(conn, principal)

                is_admin = await conn.fetchval("select current_role_is('admin')")
                if not is_admin:
                    raise ForbiddenError("Only admins may invite staff")

                # Need admin role to upsert to staff_allowlist
                # RLS guards staff_allowlist for admins.
                try:
                    await conn.execute(
                        """
                        INSERT INTO staff_allowlist (email, role, full_name, invited_by)
                        VALUES ($1, $2::role, $3, $4::uuid)
                        ON CONFLICT (email) DO UPDATE
                        SET role = EXCLUDED.role,
                            full_name = EXCLUDED.full_name,
                            invited_at = now()
                        """,
                        payload.email.lower(),
                        payload.role,
                        payload.full_name or None,
                        principal.id,
                    )
                except asyncpg.InsufficientPrivilegeError as exc:
                    raise InvalidRequestError(
                        "That address is not on an approved club email domain."
                    ) from exc


async def revoke_invite(pool: asyncpg.Pool, email: str, principal: User) -> None:
    async with pool.acquire() as conn:
        async with handle_db_errors():
            async with conn.transaction():
                await install_request_context(conn, principal)

                try:
                    await conn.execute(
                        """
                        DELETE FROM staff_allowlist
                        WHERE email = $1
                        """,
                        email.lower(),
                    )
                except asyncpg.InsufficientPrivilegeError as exc:
                    raise ForbiddenError("Only admins may revoke invites") from exc


async def set_user_role(
    pool: asyncpg.Pool, user_id: str, payload: TeamSetRolePayload, principal: User
) -> None:
    async with pool.acquire() as conn:
        async with handle_db_errors():
            async with conn.transaction():
                await install_request_context(conn, principal)

                is_admin = await conn.fetchval("select current_role_is('admin')")
                if not is_admin:
                    raise ForbiddenError("Only admins may change roles")

                try:
                    await conn.execute(
                        """
                        UPDATE users
                        SET role = $2::role
                        WHERE id = $1::uuid
                        """,
                        user_id,
                        payload.role,
                    )
                except asyncpg.InsufficientPrivilegeError as exc:
                    raise InvalidRequestError(
                        "That address is not on an approved club email domain."
                    ) from exc
