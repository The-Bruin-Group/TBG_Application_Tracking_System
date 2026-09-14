-- Stage 4d.2: retire the custom access token hook.
--
-- ⚠️ PRECONDITION: the hook must already be switched OFF in the Supabase
-- dashboard (Authentication → Auth Hooks → "Customize Access Token (JWT)
-- Claims"). Supabase Auth calls this function by name on every sign-in and
-- token refresh; drop it while the hook is still on and nobody can sign in.
-- Postgres can't see that setting, so this migration can't check it.
--
-- custom_access_token_hook stamped app_metadata.user_role into every token.
-- Nothing reads it: the client never did, and the Worker stopped parsing it in
-- 4d.1 — the app role comes from public.users on every request, so a role
-- change applies at once instead of when a token expires.
--
-- With the hook gone, supabase_auth_admin no longer needs USAGE on schema
-- public (granted for the hook in 20260907120000). Signup doesn't need it:
-- the on_auth_user_created trigger fires handle_new_user by the function's id,
-- not by a name looked up in public (verified on a local stack — signup and an
-- invited staff signup still create the users row). That leaves USAGE on
-- public to its owner, postgres and service_role — the Worker.
--
-- db/schema.sql no longer defines the hook or the grant.

begin;

drop function if exists public.custom_access_token_hook(jsonb);
revoke usage on schema public from supabase_auth_admin;

commit;
