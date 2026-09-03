-- email_templates had RLS enabled (migration 037) but no policy was ever
-- created, so every read returned zero rows and every write was denied for the
-- authenticated role the Worker uses — surfacing as a 500 on template save.
-- Templates are admin-managed (routes are gated by requireAdminMiddleware), so
-- grant admins full access, matching the convention used by cycles, questions,
-- referrals, etc.
drop policy if exists email_templates_admin_all on email_templates;
create policy email_templates_admin_all on email_templates for all
  using (current_role_is('admin'))
  with check (current_role_is('admin'));
