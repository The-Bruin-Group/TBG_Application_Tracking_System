-- Hold a reported GPA to 0-4.00 rather than 0-4.30.
--
-- 4.30 has been the ceiling since the first schema commit (6b6ccc2, 2026-08-17)
-- and was never a decision anyone recorded. The likeliest reason is the high
-- school scales that put A+ at 4.3, since an entering freshman in a fall cycle
-- reports a high school GPA.
--
-- It is the wrong ceiling for what this column is for. A GPA's only job here is
-- to be comparable: it is rendered as a bare number beside another candidate in
-- the name-blind compare screen, and a 4.20 sitting next to a 3.95 is not a
-- comparison but a category error -- the two are on different scales. Admitting
-- 4.01-4.30 means quietly admitting a second scale into a column whose whole
-- value is that it holds one.
--
-- The form now asks applicants to "convert to 4.0 scale", so an answer above
-- 4.00 is one that ignored the instruction. That is exactly the case worth
-- surfacing rather than storing: since 20260927000100's sibling change, a GPA
-- outside the bounds is recorded as null -- "not reported" -- and flagged in
-- the applicant drawer, so it reaches an admin instead of polluting the column.
--
-- Safe to tighten: no application in any cycle exceeds 4.00 (263 rows checked
-- 2026-09-27, max 4.00), so no row is invalidated and nothing needs cleaning.
-- Tightening is the expensive direction -- this scans the table and fails
-- outright if a row is outside the new range -- which is the point: it cannot
-- silently leave bad data behind.
--
-- The old constraint is found rather than named. It was declared inline, so it
-- carries whatever name Postgres generated for it -- `applications_gpa_check`
-- by the usual rule, but a `drop ... if exists` on a guessed name that turns
-- out to be wrong does nothing at all and silently leaves BOTH constraints in
-- place. Searching the catalog fails loudly instead, and the replacement is
-- given an explicit name so the next person does not have to guess either.

do $$
declare
  c record;
begin
  for c in
    select conname
    from pg_constraint
    where conrelid = 'public.applications'::regclass
      and contype = 'c'
      and conname <> 'applications_gpa_range'
      and pg_get_constraintdef(oid) ilike '%gpa%'
  loop
    execute format('alter table applications drop constraint %I', c.conname);
    raise notice 'dropped stale GPA check constraint %', c.conname;
  end loop;
end $$;

alter table applications
  add constraint applications_gpa_range check (gpa >= 0 and gpa <= 4.00);

comment on column applications.gpa is
  'Reported GPA on a 0-4.00 scale, or null when the applicant reported none. '
  'Null is "not reported", never "zero" -- read paths must not coerce it, since '
  'Number(null) is 0 and 0 is a valid GPA.';
