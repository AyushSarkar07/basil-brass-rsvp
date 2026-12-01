-- Generated from src/lib/db/schema.ts (0002_google_oauth). Do not edit by hand.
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
