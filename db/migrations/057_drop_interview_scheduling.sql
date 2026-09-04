-- Migration 057: Drop the unbuilt interview-scheduling tables.
--
-- `interview_slots` and `interview_slot_interviewers` were read in two places
-- (the applicant progress timeline and the deliberation roster) and written in
-- none — no client insert, no server route, no RPC, no seed, no backfill. They
-- have always been empty, so the "Up next · with <interviewers>" card and the
-- per-candidate `slots` array could never render anything, and every
-- deliberation page load paid for a join that returned nothing.
--
-- Interview scheduling is not a feature this system will have. The reads and the
-- dead UI branches were removed from the client in the same change as this
-- migration; nothing references either table by the time it runs.
--
-- Guarded the same way as migration 055: if either table somehow holds rows,
-- abort rather than destroy them.

do $$
declare
  v_slots  integer := 0;
  v_people integer := 0;
begin
  if to_regclass('public.interview_slots') is not null then
    execute 'select count(*) from interview_slots' into v_slots;
  end if;

  if to_regclass('public.interview_slot_interviewers') is not null then
    execute 'select count(*) from interview_slot_interviewers' into v_people;
  end if;

  if v_slots > 0 or v_people > 0 then
    raise exception
      'interview scheduling tables are not empty (interview_slots=%, interview_slot_interviewers=%); audit before dropping',
      v_slots, v_people;
  end if;
end $$;

-- Child first: interview_slot_interviewers carries the FK to interview_slots.
drop index if exists idx_interview_slot_interviewers_user;
drop table if exists interview_slot_interviewers;
drop table if exists interview_slots;
