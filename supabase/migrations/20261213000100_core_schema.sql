-- ECL Intelligence | Phase 1 | Core schema
-- Approved design: Phase 1 design pack, Step 4 (schema_draft_v0.1), approved 2026-12-11.
-- Conventions: every client-sensitive table carries tenant_id AND client_id; money numeric(20,2);
-- rates numeric(20,12); status changes only through functions in schema app (see 0400).

create extension if not exists pgcrypto with schema extensions;

create schema if not exists app;
create schema if not exists private;

revoke all on schema private from public, anon, authenticated;
revoke all on schema app from public, anon;

-- ---------------------------------------------------------------------------
-- Enumerations
-- ---------------------------------------------------------------------------
create type app.tenant_kind      as enum ('corporate', 'bank_fi', 'audit_firm', 'advisory_firm');
create type app.tenant_role      as enum ('org_admin', 'member');
create type app.environment_kind as enum ('corporate', 'banking');
create type app.engagement_type  as enum ('internal_ecl', 'external_audit', 'internal_audit', 'advisory');
create type app.engagement_role  as enum ('manager', 'preparer', 'reviewer', 'approver',
                                          'model_validator', 'auditor_readonly', 'client_viewer');
create type app.record_status    as enum ('active', 'archived');
create type app.period_status    as enum ('open', 'locked', 'closed');
create type app.review_status    as enum ('draft', 'submitted', 'in_review', 'returned',
                                          'rejected', 'approved', 'superseded');
create type app.comment_kind     as enum ('comment', 'query', 'response');
create type app.job_status       as enum ('queued', 'running', 'succeeded', 'failed', 'cancelled');

-- ---------------------------------------------------------------------------
-- Global reference data
-- ---------------------------------------------------------------------------
create table app.currencies (
  code        char(3) primary key check (code ~ '^[A-Z]{3}$'),
  name        text not null,
  minor_units smallint not null check (minor_units between 0 and 4)
);

create table app.standards_versions (
  id             uuid primary key default gen_random_uuid(),
  framework      text not null,
  version_label  text not null,
  effective_from date not null,
  source_url     text not null,
  notes          text,
  created_at     timestamptz not null default now(),
  unique (framework, version_label)
);

-- Paragraph citations: number + own-words topic + link. No standard text is stored.
create table app.standard_references (
  id                   uuid primary key default gen_random_uuid(),
  standards_version_id uuid not null references app.standards_versions(id),
  standard             text not null,
  paragraph            text not null,
  topic                text not null,
  source_url           text not null,
  verified_by          uuid references auth.users(id),
  verified_at          timestamptz,
  unique (standards_version_id, standard, paragraph)
);

-- ---------------------------------------------------------------------------
-- Tenancy and people
-- ---------------------------------------------------------------------------
create table app.tenants (
  id                     uuid primary key default gen_random_uuid(),
  name                   text not null check (length(trim(name)) between 2 and 200),
  kind                   app.tenant_kind not null,
  admins_see_all_clients boolean not null default false,
  min_distinct_signoffs  smallint not null default 3 check (min_distinct_signoffs in (2, 3)),
  data_region            text not null default 'eu-central-1',
  status                 app.record_status not null default 'active',
  created_by             uuid not null references auth.users(id),
  created_at             timestamptz not null default now()
);

create table app.profiles (
  user_id    uuid primary key references auth.users(id) on delete restrict,
  full_name  text not null check (length(trim(full_name)) between 1 and 200),
  job_title  text,
  created_at timestamptz not null default now()
);

create table app.tenant_memberships (
  tenant_id  uuid not null references app.tenants(id),
  user_id    uuid not null references auth.users(id),
  role       app.tenant_role not null default 'member',
  status     app.record_status not null default 'active',
  created_at timestamptz not null default now(),
  primary key (tenant_id, user_id)
);
create index on app.tenant_memberships (user_id);

-- ---------------------------------------------------------------------------
-- Clients, entities, engagements, periods
-- ---------------------------------------------------------------------------
create table app.clients (
  id           uuid primary key default gen_random_uuid(),
  tenant_id    uuid not null references app.tenants(id),
  name         text not null check (length(trim(name)) between 1 and 200),
  environments app.environment_kind[] not null default '{corporate}'
               check (cardinality(environments) >= 1),
  status       app.record_status not null default 'active',
  created_by   uuid not null references auth.users(id),
  created_at   timestamptz not null default now(),
  unique (tenant_id, name),
  unique (id, tenant_id)
);

create table app.entities (
  id                    uuid primary key default gen_random_uuid(),
  tenant_id             uuid not null,
  client_id             uuid not null,
  parent_entity_id      uuid,
  legal_name            text not null check (length(trim(legal_name)) between 1 and 300),
  registration_id       text,
  jurisdiction          char(2) not null check (jurisdiction ~ '^[A-Z]{2}$'),
  functional_currency   char(3) not null references app.currencies(code),
  fiscal_year_end_month smallint not null check (fiscal_year_end_month between 1 and 12),
  status                app.record_status not null default 'active',
  created_at            timestamptz not null default now(),
  foreign key (client_id, tenant_id) references app.clients(id, tenant_id),
  unique (id, client_id, tenant_id),
  -- a parent must belong to the same client
  foreign key (parent_entity_id, client_id, tenant_id) references app.entities(id, client_id, tenant_id),
  check (parent_entity_id is null or parent_entity_id <> id)
);
create index on app.entities (client_id);

create table app.engagements (
  id          uuid primary key default gen_random_uuid(),
  tenant_id   uuid not null,
  client_id   uuid not null,
  name        text not null check (length(trim(name)) between 1 and 200),
  type        app.engagement_type not null,
  environment app.environment_kind not null,
  starts_on   date,
  ends_on     date,
  status      app.record_status not null default 'active',
  created_by  uuid not null references auth.users(id),
  created_at  timestamptz not null default now(),
  foreign key (client_id, tenant_id) references app.clients(id, tenant_id),
  unique (id, client_id, tenant_id),
  check (ends_on is null or starts_on is null or ends_on >= starts_on)
);
create index on app.engagements (client_id);

create table app.engagement_members (
  engagement_id uuid not null,
  client_id     uuid not null,
  tenant_id     uuid not null,
  user_id       uuid not null references auth.users(id),
  role          app.engagement_role not null,
  added_by      uuid not null references auth.users(id),
  added_at      timestamptz not null default now(),
  removed_at    timestamptz,
  primary key (engagement_id, user_id, role),
  foreign key (engagement_id, client_id, tenant_id)
    references app.engagements(id, client_id, tenant_id)
);
create index on app.engagement_members (user_id) where removed_at is null;
create index on app.engagement_members (client_id) where removed_at is null;

create table app.reporting_periods (
  id                    uuid primary key default gen_random_uuid(),
  tenant_id             uuid not null,
  client_id             uuid not null,
  entity_id             uuid not null,
  engagement_id         uuid not null,
  label                 text not null check (length(trim(label)) between 1 and 50),
  period_start          date not null,
  reporting_date        date not null,
  comparative_period_id uuid references app.reporting_periods(id),
  standards_version_id  uuid not null references app.standards_versions(id),
  status                app.period_status not null default 'open',
  locked_by             uuid references auth.users(id),
  locked_at             timestamptz,
  closed_at             timestamptz,
  created_by            uuid not null references auth.users(id),
  created_at            timestamptz not null default now(),
  foreign key (entity_id, client_id, tenant_id) references app.entities(id, client_id, tenant_id),
  foreign key (engagement_id, client_id, tenant_id) references app.engagements(id, client_id, tenant_id),
  unique (entity_id, label),
  unique (id, client_id, tenant_id),
  check (reporting_date >= period_start),
  check (comparative_period_id is null or comparative_period_id <> id)
);
create index on app.reporting_periods (client_id);

-- ---------------------------------------------------------------------------
-- Evidence files (Supabase Storage objects registered with a server-computed hash)
-- ---------------------------------------------------------------------------
create table app.evidence_files (
  id                uuid primary key default gen_random_uuid(),
  tenant_id         uuid not null,
  client_id         uuid not null,
  engagement_id     uuid not null,
  period_id         uuid references app.reporting_periods(id),
  storage_bucket    text not null default 'client-files',
  storage_path      text not null,
  original_filename text not null check (length(original_filename) between 1 and 255),
  content_type      text,
  sha256            char(64) not null check (sha256 ~ '^[0-9a-f]{64}$'),
  size_bytes        bigint not null check (size_bytes >= 0),
  purpose           text not null check (purpose in ('source_upload', 'report', 'evidence')),
  description       text,
  uploaded_by       uuid not null references auth.users(id),
  uploaded_at       timestamptz not null default now(),
  foreign key (engagement_id, client_id, tenant_id) references app.engagements(id, client_id, tenant_id),
  unique (storage_bucket, storage_path),
  check (storage_path like tenant_id::text || '/' || client_id::text || '/%')
);
create index on app.evidence_files (client_id, uploaded_at desc);

-- ---------------------------------------------------------------------------
-- Review and approval workflow (maker-checker), generic over objects and versions
-- ---------------------------------------------------------------------------
create table app.review_items (
  id             uuid primary key default gen_random_uuid(),
  tenant_id      uuid not null,
  client_id      uuid not null,
  engagement_id  uuid not null,
  period_id      uuid references app.reporting_periods(id),
  object_type    text not null check (object_type in
                   ('period_lock', 'period_reopen', 'period_close',
                    'calc_run', 'scenario_set', 'overlay', 'import', 'parameter_set')),
  object_id      uuid not null,
  object_version integer not null check (object_version >= 1),
  title          text not null check (length(trim(title)) between 1 and 300),
  content        jsonb,
  content_sha256 char(64),
  status         app.review_status not null default 'draft',
  preparer_id    uuid not null references auth.users(id),
  reviewer_id    uuid references auth.users(id),
  approver_id    uuid references auth.users(id),
  submitted_at   timestamptz,
  reviewed_at    timestamptz,
  approved_at    timestamptz,
  closed_reason  text,
  supersedes_id  uuid references app.review_items(id),
  created_at     timestamptz not null default now(),
  foreign key (engagement_id, client_id, tenant_id) references app.engagements(id, client_id, tenant_id),
  unique (object_type, object_id, object_version),
  check (reviewer_id is null or reviewer_id <> preparer_id),
  check (approver_id is null or approver_id <> preparer_id),
  check (status <> 'approved' or (approver_id is not null and approved_at is not null
                                  and content_sha256 is not null))
);
create index on app.review_items (client_id, status);
create index on app.review_items (reviewer_id) where status in ('submitted', 'in_review');

create table app.review_events (
  id             bigint generated always as identity primary key,
  review_item_id uuid not null references app.review_items(id),
  tenant_id      uuid not null,
  client_id      uuid not null,
  from_status    app.review_status,
  to_status      app.review_status not null,
  actor_id       uuid not null references auth.users(id),
  reason         text,
  at             timestamptz not null default now()
);
create index on app.review_events (review_item_id, at);

create table app.review_comments (
  id             uuid primary key default gen_random_uuid(),
  review_item_id uuid not null references app.review_items(id),
  tenant_id      uuid not null,
  client_id      uuid not null,
  parent_id      uuid references app.review_comments(id),
  kind           app.comment_kind not null,
  body           text not null check (length(trim(body)) between 1 and 20000),
  anchor         jsonb,
  author_id      uuid not null references auth.users(id),
  created_at     timestamptz not null default now(),
  resolved_by    uuid references auth.users(id),
  resolved_at    timestamptz,
  check ((resolved_at is null) = (resolved_by is null)),
  check (kind = 'query' or resolved_at is null)
);
create index on app.review_comments (review_item_id, created_at);

-- ---------------------------------------------------------------------------
-- Audit log (append-only; written only by trigger and app functions)
-- ---------------------------------------------------------------------------
create table app.audit_log (
  id         bigint generated always as identity primary key,
  tenant_id  uuid,
  client_id  uuid,
  actor_id   uuid,
  action     text not null,
  table_name text,
  row_id     text,
  before     jsonb,
  after      jsonb,
  request_id text,
  at         timestamptz not null default now()
);
create index on app.audit_log (tenant_id, at desc);
create index on app.audit_log (client_id, at desc);

-- ---------------------------------------------------------------------------
-- Background jobs (used from Phase 2; created now so RLS and keys are designed in)
-- ---------------------------------------------------------------------------
create table app.jobs (
  id           uuid primary key default gen_random_uuid(),
  tenant_id    uuid not null,
  client_id    uuid not null,
  kind         text not null,
  payload      jsonb not null,
  status       app.job_status not null default 'queued',
  attempts     smallint not null default 0,
  error        text,
  requested_by uuid not null references auth.users(id),
  created_at   timestamptz not null default now(),
  started_at   timestamptz,
  finished_at  timestamptz,
  foreign key (client_id, tenant_id) references app.clients(id, tenant_id)
);
create index on app.jobs (status, created_at) where status = 'queued';
