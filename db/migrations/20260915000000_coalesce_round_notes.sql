-- ===========================================================================
-- Coalesce each interview round's notes into one `notes` field.
--
-- Coffee chat and group showcase asked for notes in three boxes, and final
-- round still carries two older keys from before it had one. The grading screen
-- now shows a single Notes box for all three rounds, so every other key is
-- folded into `notes`: what was already there first, then each old field in the
-- order it was shown, under the heading it had — "Concerns / follow-ups" still
-- reads as a concern. Empty fields are dropped, and so are the old keys: the
-- deliberation word cloud and keyword search read every value in note_fields,
-- so keeping them beside the merged copy would count each note twice.
--
-- The Worker folds the same keys on save (LEGACY_NOTE_FIELDS in
-- server/src/data/reviews.ts) for tabs left open across the release; the two
-- tables below and there must stay in step.
--
-- Nothing is truncated. Each old field could hold 5,000 characters and so can
-- the one Notes box, so a note merged from two or three can run past the
-- limit; it keeps every word, and the grading screen asks the reviewer to
-- shorten it before it will save again. The notice at the end says how many.
--
-- Every row changed is copied to reviews_note_fields_pre_coalesce first. It is
-- a one-off backup, deliberately not in schema.sql (a fresh database has no old
-- notes to back up) — drop it in a later migration once the merge is confirmed.
-- ===========================================================================

begin;

create temporary table legacy_note_fields (
  stage   stage not null,
  key     text  not null,
  heading text  not null,
  ord     int   not null
) on commit drop;

insert into legacy_note_fields (stage, key, heading, ord) values
  ('coffee_chat',    'cc_topics',       'What you talked about',      1),
  ('coffee_chat',    'general',         'What you talked about',      2),
  ('coffee_chat',    'cc_impressions',  'Impressions & fit',          3),
  ('coffee_chat',    'fit',             'Impressions & fit',          4),
  ('coffee_chat',    'cc_flags',        'Concerns / follow-ups',      5),
  ('group_showcase', 'gi_contribution', 'What they did in the group', 1),
  ('group_showcase', 'collaboration',   'What they did in the group', 2),
  ('group_showcase', 'gi_impressions',  'Impressions',                3),
  ('group_showcase', 'problem_solving', 'Impressions',                4),
  ('group_showcase', 'gi_flags',        'Concerns / follow-ups',      5),
  ('final_round',    'case_notes',      'Case notes',                 1),
  ('final_round',    'behavioral',      'Behavioral',                 2);

-- 1. Back up every review that has an old key, exactly as it stands.
create table reviews_note_fields_pre_coalesce (
  review_id    uuid primary key references reviews(id) on delete cascade,
  stage        stage not null,
  note_fields  jsonb not null,
  backed_up_at timestamptz not null default now()
);

-- Only the Worker's service key reads anything now; a new table would otherwise
-- pick up the platform's default grants to the client roles. RLS with no
-- policies is the house backstop behind that (test_table_grants W10).
revoke all on table reviews_note_fields_pre_coalesce from public, anon, authenticated;
alter table reviews_note_fields_pre_coalesce enable row level security;

comment on table reviews_note_fields_pre_coalesce is
  'One-off backup of reviews.note_fields from before 20260915000000_coalesce_round_notes. Drop once the merged notes are confirmed.';

insert into reviews_note_fields_pre_coalesce (review_id, stage, note_fields)
select r.id, r.stage, r.note_fields
from reviews r
where exists (
  select 1 from legacy_note_fields l
  where l.stage = r.stage and r.note_fields ? l.key
);

-- 2. Merge. updated_at records the reviewer's last edit, and this is not one.
alter table reviews disable trigger reviews_updated_at;

with merged as (
  select
    r.id,
    concat_ws(
      E'\n\n',
      nullif(btrim(r.note_fields ->> 'notes'), ''),
      string_agg(l.heading || E'\n' || btrim(r.note_fields ->> l.key), E'\n\n' order by l.ord)
        filter (where coalesce(btrim(r.note_fields ->> l.key), '') <> '')
    ) as notes,
    array_agg(l.key) as old_keys
  from reviews r
  join legacy_note_fields l on l.stage = r.stage and r.note_fields ? l.key
  group by r.id
)
update reviews r
set note_fields = (r.note_fields - m.old_keys) || jsonb_build_object('notes', m.notes)
from merged m
where m.id = r.id;

alter table reviews enable trigger reviews_updated_at;

-- 3. Say what happened, and how many notes a reviewer will need to shorten.
do $$
declare
  v_merged int;
  v_over   int;
begin
  select count(*) into v_merged from reviews_note_fields_pre_coalesce;
  select count(*) into v_over
  from reviews r
  join reviews_note_fields_pre_coalesce b on b.review_id = r.id
  where length(r.note_fields ->> 'notes') > 5000;
  raise notice 'coalesce_round_notes: merged % review(s); % now over the 5,000-character Notes limit', v_merged, v_over;
end;
$$;

commit;
