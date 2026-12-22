-- Field slice F7a (docs/PORT_F7_FIELD_OFFLINE.md): each thing a phone sends from its offline queue is done once.
--
-- The phone gives every queued item an id and may send it more than once (a lost response, the app closed while
-- sending). The first request claims the id here; a repeat gets the first one's result and does nothing.
-- - The key is a SHA-256 of company, person, kind and item id, made on the server. The person is not stored, so a
--   receipt can't tie an anonymous observation to its reporter, and nobody can claim or read another person's ids.
-- - 'working' while the first request runs. If it died, the claim can be taken over after a couple of minutes.
-- - A refused item leaves no receipt: the person can correct it and send it again.
-- - Service role only: the server checks every item before and after claiming.

create table if not exists public.forge_field_sync_receipts (
  item_key text primary key check (item_key ~ '^[0-9a-f]{64}$'),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  kind text not null check (kind in ('form.submit', 'inspection.answers', 'inspection.complete', 'observation.report', 'photo')),
  state text not null default 'working' check (state in ('working', 'done')),
  claim_id uuid not null,
  claimed_at timestamptz not null default now(),
  finished_at timestamptz,
  result jsonb check (result is null or pg_column_size(result) <= 16384),
  constraint forge_field_sync_receipts_done check ((state = 'done') = (finished_at is not null))
);

create index if not exists forge_field_sync_receipts_claimed_idx on public.forge_field_sync_receipts (claimed_at);

alter table public.forge_field_sync_receipts enable row level security;

revoke all on public.forge_field_sync_receipts from anon, authenticated;
grant all on public.forge_field_sync_receipts to service_role;
