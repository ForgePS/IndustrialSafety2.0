-- Local stack only, never on Aurora. 2.0's seed inserts users the way Supabase Auth stores them.
-- The shim's forge2_auth.users keeps only what 2.0 reads, so the stack adds Supabase's other
-- columns (all nullable) and an identities table before the translated seed runs.
alter table forge2_auth.users
  add column if not exists instance_id uuid,
  add column if not exists aud text,
  add column if not exists role text,
  add column if not exists encrypted_password text,
  add column if not exists invited_at timestamptz,
  add column if not exists confirmation_token text,
  add column if not exists confirmation_sent_at timestamptz,
  add column if not exists recovery_token text,
  add column if not exists recovery_sent_at timestamptz,
  add column if not exists email_change_token_new text,
  add column if not exists email_change text,
  add column if not exists email_change_sent_at timestamptz,
  add column if not exists last_sign_in_at timestamptz,
  add column if not exists raw_app_meta_data jsonb,
  add column if not exists is_super_admin boolean,
  add column if not exists phone text,
  add column if not exists phone_confirmed_at timestamptz,
  add column if not exists phone_change text,
  add column if not exists phone_change_token text,
  add column if not exists phone_change_sent_at timestamptz,
  add column if not exists email_change_token_current text,
  add column if not exists email_change_confirm_status smallint,
  add column if not exists banned_until timestamptz,
  add column if not exists reauthentication_token text,
  add column if not exists reauthentication_sent_at timestamptz;

create table if not exists forge2_auth.identities (
  id uuid primary key default gen_random_uuid(),
  provider_id text not null,
  user_id uuid not null references forge2_auth.users (id) on delete cascade,
  identity_data jsonb not null,
  provider text not null,
  last_sign_in_at timestamptz,
  created_at timestamptz,
  updated_at timestamptz,
  email text generated always as (lower(identity_data ->> 'email')) stored,
  unique (provider_id, provider)
);

alter table forge2_auth.identities owner to forge2_migrator;
