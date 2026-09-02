begin;

-- Admin-only access to a cycle's Google Form webhook secret.
--
-- The secret column was restored in migration 042, but the RPCs that read and
-- rotate it (originally added in 008) were dropped in 037 and never brought
-- back — so there was no way for an admin to see or change it outside the
-- database. These two functions back the Google Form admin page.
--
-- Both are security definer and gated to admins. The secret is intentionally
-- never added to the columns the client selects from `cycles`; it is only ever
-- returned through these functions.

create or replace function get_cycle_webhook_secret(p_cycle uuid default null)
returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  target record;
begin
  if not current_role_is('admin') then
    raise exception 'only administrators may view the webhook secret' using errcode = '42501';
  end if;

  if p_cycle is not null then
    select id, name, webhook_secret, is_active into target from cycles where id = p_cycle;
  else
    select id, name, webhook_secret, is_active into target from cycles where is_active limit 1;
  end if;

  if target.id is null then
    raise exception 'cycle not found' using errcode = '22000';
  end if;

  return jsonb_build_object(
    'cycle_id', target.id,
    'cycle_name', target.name,
    'is_active', target.is_active,
    'webhook_secret', target.webhook_secret
  );
end;
$$;

create or replace function rotate_cycle_webhook_secret(p_cycle uuid)
returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  new_secret text;
begin
  if not current_role_is('admin') then
    raise exception 'only administrators may rotate the webhook secret' using errcode = '42501';
  end if;

  new_secret := encode(gen_random_bytes(16), 'hex');

  update cycles set webhook_secret = new_secret where id = p_cycle;

  if not found then
    raise exception 'cycle not found' using errcode = '22000';
  end if;

  return jsonb_build_object('cycle_id', p_cycle, 'webhook_secret', new_secret);
end;
$$;

revoke all on function get_cycle_webhook_secret(uuid) from public, anon;
revoke all on function rotate_cycle_webhook_secret(uuid) from public, anon;
grant execute on function get_cycle_webhook_secret(uuid) to authenticated;
grant execute on function rotate_cycle_webhook_secret(uuid) to authenticated;

commit;
