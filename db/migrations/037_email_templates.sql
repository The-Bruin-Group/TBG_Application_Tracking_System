create table if not exists email_templates (
  id uuid primary key default gen_random_uuid(),
  cycle_id uuid not null references cycles(id) on delete cascade,
  template_type text not null,
  subject text not null,
  html_body text not null,
  text_body text,
  updated_at timestamptz not null default now(),
  updated_by uuid references users(id),
  unique(cycle_id, template_type)
);

alter table email_templates enable row level security;
