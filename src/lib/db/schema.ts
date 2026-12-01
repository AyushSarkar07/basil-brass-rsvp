/**
 * Database migrations. The same SQL runs on Supabase Postgres (production)
 * and PGlite (local development and tests), so constraints are identical.
 * `npm run db:export` writes these to supabase/migrations/*.sql.
 */
export const MIGRATIONS: { version: string; sql: string }[] = [
  {
    version: "0001_init",
    sql: /* sql */ `
create table if not exists events (
  id uuid primary key default gen_random_uuid(),
  event_id text not null,
  event_name text not null,
  venue_capacity integer not null check (venue_capacity >= 0),
  host_email text not null,
  reminder_gap_minutes integer not null check (reminder_gap_minutes > 0),
  rsvp_window_minutes integer not null check (rsvp_window_minutes > 0 and rsvp_window_minutes <= 120),
  timezone text not null default 'Asia/Kolkata',
  event_status text not null default 'DRAFT'
    check (event_status in ('DRAFT','ACTIVE','CLOSING','CLOSED')),
  created_at timestamptz not null default now(),
  started_at timestamptz,
  closes_at timestamptz,
  closed_at timestamptz,
  total_invited integer not null default 0 check (total_invited >= 0),
  final_headcount integer check (final_headcount is null or final_headcount >= 0),
  clock_offset_minutes integer not null default 0,
  source_filename text,
  report_text text,
  report_json jsonb,
  constraint headcount_within_capacity check (final_headcount is null or final_headcount <= venue_capacity)
);
create unique index if not exists events_event_id_key on events (event_id);

create table if not exists guests (
  id uuid primary key default gen_random_uuid(),
  event_id uuid not null references events(id) on delete cascade,
  guest_id text not null,
  row_index integer not null,
  name text not null,
  email text not null,
  vip boolean not null default false,
  response_token text not null,
  reply_status text not null default 'PENDING'
    check (reply_status in ('PENDING','ATTENDING','DECLINED','AMBIGUOUS','UNRESOLVED','NO_REPLY','WAITLISTED')),
  final_status text check (final_status in ('ATTENDING','DECLINED','WAITLISTED','NO_REPLY')),
  plus_one_count integer check (plus_one_count is null or plus_one_count >= 0),
  party_size integer check (party_size is null or party_size >= 0),
  attendee_dietary_details jsonb,
  reply_timestamp timestamptz,
  first_clear_reply_timestamp timestamptz,
  attending_confirmed_at timestamptz,
  reminder_count integer not null default 0 check (reminder_count between 0 and 2),
  clarification_sent boolean not null default false,
  clarification_sent_at timestamptz,
  do_not_contact boolean not null default false,
  has_unprocessed_reply boolean not null default false,
  allocation_status text check (allocation_status in ('ALLOCATED','WAITLISTED','NOT_APPLICABLE')),
  allocated_seats integer not null default 0 check (allocated_seats >= 0),
  internal_reason text,
  updated_at timestamptz not null default now(),
  constraint guests_event_guest_key unique (event_id, guest_id),
  constraint guests_allocated_le_party check (allocated_seats = 0 or allocated_seats = party_size)
);
create unique index if not exists guests_response_token_key on guests (response_token);
create index if not exists guests_event_idx on guests (event_id, row_index);

create table if not exists email_logs (
  id uuid primary key default gen_random_uuid(),
  event_id uuid references events(id) on delete cascade,
  guest_id uuid references guests(id) on delete cascade,
  event_code text,
  guest_code text,
  email_type text not null
    check (email_type in ('INVITATION','REMINDER','CLARIFICATION','CONFIRMATION','WAITLIST','VIP_ESCALATION','FINAL_REPORT','VALIDATION_FAILURE')),
  recipient text not null,
  reply_to text,
  subject text not null,
  body text not null,
  delivery_status text not null default 'QUEUED'
    check (delivery_status in ('QUEUED','SENDING','SENT','FAILED_RETRYABLE','FAILED_PERMANENT','BLOCKED')),
  provider text,
  provider_message_id text,
  error_code text,
  error_message text,
  attempts integer not null default 0,
  next_attempt_at timestamptz,
  created_at timestamptz not null default now(),
  sent_at timestamptz,
  idempotency_key text not null
);
create unique index if not exists email_logs_idempotency_key on email_logs (idempotency_key);
create index if not exists email_logs_event_idx on email_logs (event_id, created_at);
create index if not exists email_logs_retry_idx on email_logs (delivery_status, next_attempt_at);

create table if not exists reply_logs (
  id uuid primary key default gen_random_uuid(),
  seq bigserial not null,
  event_id uuid references events(id) on delete cascade,
  guest_id uuid references guests(id) on delete cascade,
  raw_reply text,
  cleaned_reply text,
  parsed_result jsonb,
  decision text,
  processing_status text not null default 'RECEIVED'
    check (processing_status in ('RECEIVED','PROCESSING','PROCESSED','FAILED','SUPERSEDED','REJECTED_CLOSED','REJECTED_NOT_STARTED')),
  error_code text,
  attempts integer not null default 0,
  source text not null default 'api',
  received_at timestamptz not null default now(),
  effective_received_at timestamptz,
  processed_at timestamptz,
  locked_at timestamptz,
  provider_message_id text not null
);
create unique index if not exists reply_logs_provider_message_key on reply_logs (provider_message_id);
create index if not exists reply_logs_event_idx on reply_logs (event_id, received_at);
create index if not exists reply_logs_guest_idx on reply_logs (guest_id, received_at);

create table if not exists audit_logs (
  id bigserial primary key,
  event_id uuid references events(id) on delete cascade,
  guest_id uuid references guests(id) on delete cascade,
  action text not null,
  previous_state jsonb,
  new_state jsonb,
  reason text,
  actor text not null default 'system',
  created_at timestamptz not null default now()
);
create index if not exists audit_logs_event_idx on audit_logs (event_id, id);

create table if not exists jobs (
  id uuid primary key default gen_random_uuid(),
  event_id uuid not null references events(id) on delete cascade,
  guest_id uuid references guests(id) on delete cascade,
  job_type text not null check (job_type in ('SEND_INVITATIONS','REMINDER_ROUND','CLOSE_EVENT')),
  payload jsonb not null default '{}'::jsonb,
  scheduled_at timestamptz not null,
  executed_at timestamptz,
  locked_at timestamptz,
  status text not null default 'PENDING'
    check (status in ('PENDING','RUNNING','DONE','FAILED','CANCELLED','SKIPPED')),
  attempts integer not null default 0,
  max_attempts integer not null default 5,
  last_error text,
  created_at timestamptz not null default now(),
  idempotency_key text not null
);
create unique index if not exists jobs_idempotency_key on jobs (idempotency_key);
create index if not exists jobs_due_idx on jobs (status, scheduled_at);

create table if not exists ai_calls (
  id uuid primary key default gen_random_uuid(),
  event_id uuid references events(id) on delete cascade,
  guest_id uuid references guests(id) on delete cascade,
  reply_log_id uuid references reply_logs(id) on delete cascade,
  provider text not null,
  model text,
  status text not null check (status in ('OK','FAILED')),
  error_code text,
  latency_ms integer not null default 0,
  input_tokens integer,
  output_tokens integer,
  estimated_cost_usd numeric(12,8) not null default 0,
  created_at timestamptz not null default now()
);
create index if not exists ai_calls_event_idx on ai_calls (event_id);

-- Least privilege on Supabase: the app connects with a server-side role;
-- the public anon/authenticated API roles get no access (RLS on, no policies).
alter table events enable row level security;
alter table guests enable row level security;
alter table email_logs enable row level security;
alter table reply_logs enable row level security;
alter table audit_logs enable row level security;
alter table jobs enable row level security;
alter table ai_calls enable row level security;
`,
  },
  {
    version: "0002_google_oauth",
    sql: /* sql */ `
-- One connected Google account that sends invitations and receives replies (Gmail API, OAuth).
-- The refresh token is stored encrypted (AES-256-GCM, key from TOKEN_ENCRYPTION_KEY), never in plain text.
create table if not exists oauth_accounts (
  provider text primary key,
  email text not null,
  refresh_token_enc text not null,
  scopes text not null,
  connected_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
-- Single-use CSRF state for the consent redirect (expires after 10 minutes).
create table if not exists oauth_states (
  state text primary key,
  created_at timestamptz not null default now()
);
alter table oauth_accounts enable row level security;
alter table oauth_states enable row level security;
`,
  },
];
