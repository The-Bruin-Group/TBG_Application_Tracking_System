-- Migration: Drop superseded funnel_counts RPC
--
-- Replaced by overview queries and getAdminOverview.
drop function if exists funnel_counts(uuid);
