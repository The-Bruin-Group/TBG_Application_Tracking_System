-- Migration 056: Narrow update_cycle_field_config's call surface.
--
-- Migration 043 shipped update_cycle_field_config(uuid, jsonb) without any
-- privilege statements, so PUBLIC kept Postgres' default EXECUTE and the
-- function is reachable with the anon key. The admin gate inside it holds — an
-- unauthenticated call raises 42501 rather than writing anything — so this is
-- not an open door, but it is an inconsistency: every other admin RPC in this
-- schema revokes PUBLIC/anon and grants only authenticated. Match them.
--
-- No behaviour change for any legitimate caller: client/src/api/questions.ts
-- calls this as a signed-in admin.

revoke all on function update_cycle_field_config(uuid, jsonb) from public, anon;
grant execute on function update_cycle_field_config(uuid, jsonb) to authenticated;
