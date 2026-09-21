-- Rank the application round over everyone who was in it.
--
-- application_rankings() drew its pool from applications at stage
-- 'application'. Comparisons are kept only when both sides are in the pool, so
-- advancing a candidate removed them AND discarded every comparison they took
-- part in. The remaining candidates were re-solved over the leftovers and
-- re-centred on the leftovers' (weaker) mean:
--
--   * a candidate's strength rose as a side effect of other people advancing,
--     having changed nothing — the number admins use to decide who advances
--     moved because they advanced someone;
--   * a candidate who had moved on lost their strength outright, so the
--     Applicants roster could not show one for anybody past the round.
--
-- The pool is now every non-withdrawn candidate in the cycle. Every candidate
-- enters at 'application' (the one insert path sets it and imports never send a
-- stage), so that is exactly the application round's cohort. Callers wanting
-- only the candidates still in the round filter the output; deliberation
-- already does, joining against its own candidate list.
--
-- During the application round everyone is at 'application', so nothing
-- changes there. After advancement, scores stop drifting and rank is over the
-- full original cohort rather than whoever is left.
--
-- Signature unchanged, so `create or replace` keeps the existing grants.
-- Independent of the Worker deploy: the return shape is identical.

begin;

create or replace function application_rankings(
  p_cycle uuid,
  p_pool  applicant_pool default null
)
returns table (
  application_id   uuid,
  pool             applicant_pool,
  rank             integer,
  score            numeric,
  wins             integer,
  losses           integer,
  comparison_count integer,
  uncertainty      numeric
)
language plpgsql stable security definer set search_path = public as $$
declare
  pools      applicant_pool[];
  pool_name  applicant_pool;
  v_ids      uuid[];
  v_theta    double precision[];
  v_grad     double precision[];
  v_win_idx  integer[];
  v_lose_idx integer[];
  n          integer;
  m          integer;
  it         integer;
  k          integer;
  i          integer;
  lr         constant double precision := 0.08;
  reg        constant double precision := 0.2;
  iters      constant integer := 200;
  prob       double precision;
  resid      double precision;
  mean_theta double precision;
begin

  -- Results are returned per pool rather than collected in a temp table: a
  -- STABLE function may not write, and rank partitions by pool anyway, so each
  -- pool can be emitted as soon as it is solved.
  pools := case when p_pool is null
                then array['freshman', 'sophomore_plus']::applicant_pool[]
                else array[p_pool] end;

  foreach pool_name in array pools loop
    select array_agg(a.id order by a.id) into v_ids
    from applications a
    where a.cycle_id = p_cycle
      and a.status <> 'withdrawn'
      and a.pool = pool_name;

    n := coalesce(array_length(v_ids, 1), 0);
    continue when n = 0;

    -- Resolve each submitted comparison to a pair of array positions once.
    select
      array_agg(array_position(v_ids, c.winner_application_id)),
      array_agg(array_position(
        v_ids,
        case when c.winner_application_id = c.application_a_id
             then c.application_b_id else c.application_a_id end))
      into v_win_idx, v_lose_idx
    from pairwise_comparisons c
    where c.cycle_id = p_cycle
      and c.pool = pool_name
      and c.submitted_at is not null
      and c.winner_application_id is not null
      and c.application_a_id = any(v_ids)
      and c.application_b_id = any(v_ids);

    m := coalesce(array_length(v_win_idx, 1), 0);

    v_theta := array_fill(0::double precision, array[n]);

    for it in 1..iters loop
      v_grad := array_fill(0::double precision, array[n]);

      for k in 1..m loop
        prob  := 1.0 / (1.0 + exp(v_theta[v_lose_idx[k]] - v_theta[v_win_idx[k]]));
        resid := 1.0 - prob;
        v_grad[v_win_idx[k]]  := v_grad[v_win_idx[k]]  + resid;
        v_grad[v_lose_idx[k]] := v_grad[v_lose_idx[k]] - resid;
      end loop;

      for i in 1..n loop
        v_theta[i] := v_theta[i] + lr * (v_grad[i] - reg * v_theta[i]);
      end loop;
    end loop;

    select avg(t) into mean_theta from unnest(v_theta) t;

    return query
    select
      x.app_id,
      pool_name,
      (row_number() over (
         order by x.sc desc, x.cmp desc, x.app_id
       ))::integer,
      x.sc,
      x.w,
      x.l,
      x.cmp,
      x.unc
    from (
      -- `gs(idx)` rather than `i`: a bare `i` collides with the PL/pgSQL loop
      -- variable of the same name and Postgres refuses the ambiguity.
      select
        v_ids[gs.idx] as app_id,
        (1.0 / (1.0 + exp(-(v_theta[gs.idx] - mean_theta))))::numeric as sc,
        cnt.wins as w,
        cnt.losses as l,
        (cnt.wins + cnt.losses) as cmp,
        (1.0 / sqrt(cnt.wins + cnt.losses + 1))::numeric as unc
      from generate_series(1, n) as gs(idx)
      cross join lateral (
        select
          count(*) filter (where c.winner_application_id = v_ids[gs.idx])::integer as wins,
          count(*) filter (where c.winner_application_id <> v_ids[gs.idx])::integer as losses
        from pairwise_comparisons c
        where c.cycle_id = p_cycle
          and c.pool = pool_name
          and c.submitted_at is not null
          and c.winner_application_id is not null
          and v_ids[gs.idx] in (c.application_a_id, c.application_b_id)
      ) cnt
    ) x;
  end loop;
end;
$$;

commit;
