-- Allow email templates to be global (not tied to a specific cycle)
ALTER TABLE email_templates ALTER COLUMN cycle_id DROP NOT NULL;

-- Since the unique constraint is on (cycle_id, template_type), 
-- and Postgres treats NULLs as distinct by default (in older versions) or not (in v15+ with NULLS NOT DISTINCT).
-- To safely ensure we can only have one global template of a specific type,
-- we'll create a partial unique index for global templates.
CREATE UNIQUE INDEX IF NOT EXISTS email_templates_global_type_idx 
ON email_templates (template_type) 
WHERE cycle_id IS NULL;
