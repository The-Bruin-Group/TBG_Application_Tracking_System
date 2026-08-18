CREATE TABLE cycles (
    cycle_id   UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    label      TEXT NOT NULL
);

CREATE TABLE applications (
    application_id  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    uid             BIGINT NOT NULL,
    cycle_id        UUID NOT NULL REFERENCES cycles(cycle_id),
    first_name      TEXT NOT NULL,
    last_name       TEXT NOT NULL,
    email           TEXT NOT NULL,
    major           TEXT,
    year            TEXT,
    gpa             NUMERIC(3,2),
    responses       TEXT[] NOT NULL DEFAULT '{}',   --PostgreSQL arrays are 1-indexed so need to check with mapping for questions
    UNIQUE (uid, cycle_id)
);

CREATE TABLE application_documents (
    document_id     UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    application_id  UUID NOT NULL REFERENCES applications(application_id) ON DELETE CASCADE,
    doc_type        TEXT NOT NULL CHECK (doc_type IN ('resume','nameblocked_resume','profile')),
    blob_key        TEXT NOT NULL,      
    UNIQUE (application_id, doc_type)
);

CREATE TABLE questions (
    id      INT PRIMARY KEY,
    prompt  TEXT NOT NULL
);

CREATE TABLE tbg_members (
    member_uid   CHAR(9) PRIMARY KEY,
    first_name   TEXT NOT NULL,
    last_name    TEXT NOT NULL
);

CREATE TABLE application_comments (
    comment_id      UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    application_id  UUID NOT NULL REFERENCES applications(application_id) ON DELETE CASCADE,
    member_uid      BIGINT NOT NULL REFERENCES tbg_members(member_uid),
    round           TEXT CHECK (round IN ('coffee_chat','showcase','final')),
    body            TEXT NOT NULL,
    created_at      TIMESTAMPTZ DEFAULT now()
);