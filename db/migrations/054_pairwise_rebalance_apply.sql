-- Migration 054: Collision-safe pairwise reviewer-load rebalance apply.
--
-- Applying a rebalance plan one UPDATE per assignment blew the Cloudflare Worker
-- subrequest cap; a single bulk UPDATE aborts the whole batch the moment one row
-- would collide with `unique (reviewer_id, application_a_id, application_b_id)`;
-- and pre-filtering collisions in the Worker can't be trusted at scale because
-- PostgREST caps reads at 1000 rows (a cycle can hold thousands of comparisons),
-- so the "already-held pairs" set comes back incomplete and collisions slip
-- through. Do the apply in the database instead: one round trip, no row cap,
-- atomic, and each move is skipped rather than the batch failing when it would
-- violate the uniqueness constraint.
--
-- SECURITY INVOKER: the function runs under the caller's RLS, so only an admin
-- (pairwise_admin_write) can actually move another reviewer's comparison and the
-- route's admin gate stays meaningful. Returns the number of comparisons moved.

create or replace function rebalance_pairwise_comparisons(p_moves jsonb)
returns integer
language plpgsql
security invoker
as $$
declare
  moved integer := 0;
  m record;
begin
  for m in
    select (e->>'id')::uuid as id, (e->>'reviewer_id')::uuid as reviewer_id
    from jsonb_array_elements(coalesce(p_moves, '[]'::jsonb)) e
  loop
    update pairwise_comparisons c
      set reviewer_id = m.reviewer_id
    where c.id = m.id
      -- Never move a completed judgment.
      and c.submitted_at is null
      -- No-op moves don't count and needn't touch the row.
      and c.reviewer_id <> m.reviewer_id
      -- Skip if the target reviewer already holds this exact pair (an existing
      -- row, or one moved earlier in this same call), which would violate the
      -- unique constraint. Rows updated earlier in the loop are already visible
      -- here, so intra-batch collisions are caught too.
      and not exists (
        select 1
        from pairwise_comparisons x
        where x.reviewer_id = m.reviewer_id
          and x.application_a_id = c.application_a_id
          and x.application_b_id = c.application_b_id
          and x.id <> c.id
      );
    if found then
      moved := moved + 1;
    end if;
  end loop;
  return moved;
end;
$$;

grant execute on function rebalance_pairwise_comparisons(jsonb) to authenticated;
