-- Stage 4d.2: drop the unused access-token hook function.
--
-- custom_access_token_hook (migration 20260907120000) was written to stamp
-- app_metadata.user_role into every token, but it was never registered as an
-- Auth hook on this project, so Supabase Auth has never called it. Nothing
-- would read the claim anyway: the client never did, the Worker stopped
-- parsing it in 4d.1, and the app role comes from public.users on every
-- request, so a role change applies at once instead of when a token expires.
--
-- (Were a hook ever pointed at this function, dropping it would make every
-- sign-in fail with "Error running hook URI" — reproduced on a local stack with
-- the hook switched on. Not the case here.)
--
-- supabase_auth_admin was granted USAGE on schema public only so it could call
-- this function; that goes too. Signup doesn't need it: the
-- on_auth_user_created trigger fires handle_new_user by the function's id, not
-- by a name looked up in public (verified on a local stack — signup and an
-- invited staff signup still create the users row). That leaves USAGE on public
-- to its owner, postgres and service_role — the Worker.
--
-- db/schema.sql no longer defines the function or the grant.

begin;

drop function if exists public.custom_access_token_hook(jsonb);
revoke usage on schema public from supabase_auth_admin;

commit;
