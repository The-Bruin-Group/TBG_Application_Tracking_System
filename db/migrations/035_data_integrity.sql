COMMIT;
ALTER TYPE school ADD VALUE IF NOT EXISTS 'undisclosed';
BEGIN;

ALTER TABLE demographics ALTER COLUMN school SET DEFAULT 'undisclosed';

CREATE OR REPLACE FUNCTION compute_word_count()
RETURNS TRIGGER AS $$
BEGIN
    IF NEW.answer IS NULL OR btrim(NEW.answer) = '' THEN
        NEW.word_count := 0;
    ELSE
        NEW.word_count := coalesce(array_length(regexp_split_to_array(btrim(NEW.answer), '\s+'), 1), 0);
    END IF;
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER trg_compute_word_count
BEFORE INSERT OR UPDATE ON application_responses
FOR EACH ROW
EXECUTE FUNCTION compute_word_count();

CREATE OR REPLACE FUNCTION prevent_audit_mutation()
RETURNS TRIGGER AS $$
BEGIN
    RAISE EXCEPTION 'application_events is append-only';
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER trg_prevent_audit_mutation
BEFORE UPDATE ON application_events
FOR EACH ROW
EXECUTE FUNCTION prevent_audit_mutation();

COMMIT;
