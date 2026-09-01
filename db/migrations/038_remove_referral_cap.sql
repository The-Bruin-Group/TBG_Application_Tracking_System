begin;

alter table referrals drop constraint if exists referrals_cycle_id_author_id_key;
alter table referrals add constraint referrals_application_id_author_id_key unique (application_id, author_id);

commit;
