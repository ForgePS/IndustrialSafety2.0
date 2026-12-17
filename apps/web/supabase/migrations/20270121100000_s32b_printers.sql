-- Port slice 32b: Labels & Printing, part two (printer bridges, printers and print jobs).
--
-- 1.0 printed labels through the Forge Printer Bridge, a Windows service that pairs with a code, reports the printers it
-- sees, polls for jobs, downloads each label as a PNG (checked against its SHA-256) and reports back how the print went
-- (legacy/forge-platform: industrial_printer_bridges, industrial_bridge_pairing_codes, industrial_printers,
-- industrial_print_jobs, industrial_print_job_events). This part carries that over:
--   - Bridges belong to a location. A pairing code (FPB-123-456) is good for 10 minutes and once; the bridge gets an
--     access token, kept here only as its SHA-256 (as 1.0 did, so the 1.0 copy keeps bridges paired).
--   - Printers a bridge reports stay unpublished until someone who manages printing publishes them.
--   - Print jobs hold the label as a PNG, rendered once when the job is made, with its SHA-256. A bridge claims its
--     jobs (each once, even with two polls at the same moment) and reports their status; finished jobs don't change.
--   - Every change to a job is an event, so the queue shows what happened and who did it.
--   - printing.manage: printers, bridges and every job at the person's locations.
-- 2.0 serves the bridge's API at the same paths as 1.0 (apps/web/src/app/api/v1/printer-bridge/v1). The server writes
-- these rows (service role); the rules below hold whatever writes. See docs/PORT_S32_LABELS_PRINTING.md.

-- ---------------------------------------------------------------------------
-- Bridges and pairing codes
-- ---------------------------------------------------------------------------

create table if not exists public.forge_printer_bridges (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  location_id uuid references public.locations(id) on delete set null,
  name text not null check (length(btrim(name)) between 1 and 200),
  -- The bridge's own id (DEVICE-<computer>-<guid>), or pending:<bridge id> until it pairs.
  device_id text not null check (length(device_id) between 1 and 300),
  status text not null default 'PAIRING' check (status in ('PAIRING', 'ONLINE', 'OFFLINE', 'DISABLED')),
  enabled boolean not null default true,
  access_token_hash text check (access_token_hash is null or access_token_hash ~ '^[0-9a-f]{64}$'),
  computer_name text check (computer_name is null or length(computer_name) <= 300),
  os_version text check (os_version is null or length(os_version) <= 300),
  bridge_version text check (bridge_version is null or length(bridge_version) <= 64),
  registered_at timestamptz,
  last_seen_at timestamptz,
  created_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  archived_at timestamptz
);

create unique index if not exists forge_printer_bridges_device_uidx on public.forge_printer_bridges (device_id);
create index if not exists forge_printer_bridges_org_idx on public.forge_printer_bridges (organization_id, name);

comment on table public.forge_printer_bridges is
  'Port slice 32b: Forge Printer Bridge installs (1.0 industrial_printer_bridges). The access token is kept as its SHA-256.';

create table if not exists public.forge_bridge_pairing_codes (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  bridge_id uuid not null references public.forge_printer_bridges(id) on delete cascade,
  code_hash text not null check (code_hash ~ '^[0-9a-f]{64}$'),
  expires_at timestamptz not null,
  consumed_at timestamptz,
  created_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now()
);

create unique index if not exists forge_bridge_pairing_open_uidx on public.forge_bridge_pairing_codes (code_hash) where consumed_at is null;

comment on table public.forge_bridge_pairing_codes is
  'Port slice 32b: one-time bridge pairing codes (FPB-123-456), kept as SHA-256 of the code; good for 10 minutes.';

-- ---------------------------------------------------------------------------
-- Printers
-- ---------------------------------------------------------------------------

create table if not exists public.forge_printers (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  bridge_id uuid references public.forge_printer_bridges(id) on delete cascade,
  location_id uuid references public.locations(id) on delete set null,
  media_profile_id uuid references public.forge_label_media_profiles(id) on delete set null,
  -- What the bridge calls it: the Windows queue name, or the Bluetooth id.
  device_identifier text not null check (length(device_identifier) between 1 and 500),
  name text not null check (length(btrim(name)) between 1 and 300),
  display_name text check (display_name is null or length(display_name) <= 300),
  manufacturer text check (manufacturer is null or length(manufacturer) <= 120),
  model text check (model is null or length(model) <= 200),
  serial_number text check (serial_number is null or length(serial_number) <= 120),
  connection_type text check (connection_type is null or length(connection_type) <= 32),
  transport_type text not null default 'WINDOWS_SPOOLER' check (length(transport_type) <= 64),
  windows_queue_name text check (windows_queue_name is null or length(windows_queue_name) <= 500),
  bluetooth_device_id text check (bluetooth_device_id is null or length(bluetooth_device_id) <= 500),
  bluetooth_saved_id text check (bluetooth_saved_id is null or length(bluetooth_saved_id) <= 500),
  dpi integer not null default 300 check (dpi between 72 and 1200),
  max_print_width_in numeric(7, 3) check (max_print_width_in is null or max_print_width_in > 0),
  supports_bitmap boolean not null default true,
  supports_cut boolean not null default false,
  supports_feed boolean not null default true,
  supports_multiple_copies boolean not null default true,
  online boolean not null default false,
  connected boolean not null default false,
  ready boolean not null default false,
  ribbon_ok boolean,
  media_ok boolean,
  battery_percent integer check (battery_percent is null or battery_percent between 0 and 100),
  supply_name text check (supply_name is null or length(supply_name) <= 200),
  last_health_at timestamptz,
  last_seen_at timestamptz,
  -- Published: people can print to it. Printers a bridge reports start unpublished.
  enabled boolean not null default false,
  is_default boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  archived_at timestamptz
);

create unique index if not exists forge_printers_device_uidx on public.forge_printers (bridge_id, device_identifier) where bridge_id is not null;
create unique index if not exists forge_printers_default_uidx
  on public.forge_printers (organization_id, coalesce(location_id, '00000000-0000-0000-0000-000000000000'::uuid))
  where is_default and archived_at is null;
create index if not exists forge_printers_org_idx on public.forge_printers (organization_id, location_id);

comment on table public.forge_printers is
  'Port slice 32b: label printers (1.0 industrial_printers). Reported by a bridge; published (enabled) to print to.';

-- ---------------------------------------------------------------------------
-- Print jobs, their label and their events
-- ---------------------------------------------------------------------------

create table if not exists public.forge_print_jobs (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  printer_id uuid references public.forge_printers(id) on delete set null,
  bridge_id uuid references public.forge_printer_bridges(id) on delete set null,
  location_id uuid references public.locations(id) on delete set null,
  template_id uuid references public.forge_label_templates(id) on delete set null,
  template_version_id uuid references public.forge_label_template_versions(id) on delete set null,
  template_version integer,
  label_name text not null check (length(btrim(label_name)) between 1 and 300),
  field_values jsonb not null default '{}'::jsonb check (jsonb_typeof(field_values) = 'object' and pg_column_size(field_values) <= 65536),
  width_in numeric(7, 3) not null check (width_in > 0 and width_in <= 24),
  height_in numeric(7, 3) not null check (height_in > 0 and height_in <= 24),
  dpi integer not null check (dpi between 72 and 1200),
  copies integer not null default 1 check (copies between 1 and 100),
  orientation text not null default 'AUTO' check (orientation in ('AUTO', 'PORTRAIT', 'LANDSCAPE')),
  priority integer not null default 0 check (priority between -10 and 10),
  status text not null default 'QUEUED' check (status in (
    'CREATED', 'RENDERING', 'QUEUED', 'BRIDGE_ASSIGNED', 'DELIVERING', 'RECEIVED', 'VALIDATING', 'WAITING_FOR_PRINTER',
    'SPOOLING', 'TRANSMITTING', 'PRINTING', 'COMPLETED', 'SENT_TO_PRINTER', 'FAILED', 'CANCELLED', 'EXPIRED',
    'PRINT_RESULT_UNKNOWN'
  )),
  artifact_type text not null default 'PNG' check (artifact_type in ('PNG', 'PDF')),
  artifact_sha256 text check (artifact_sha256 is null or artifact_sha256 ~ '^[0-9a-f]{64}$'),
  is_test boolean not null default false,
  source_module text check (source_module is null or length(source_module) <= 64),
  source_record_id text check (source_record_id is null or length(source_record_id) <= 200),
  reprint_of_id uuid references public.forge_print_jobs(id) on delete set null,
  reprint_reason text check (reprint_reason is null or length(reprint_reason) <= 1000),
  requested_by uuid references auth.users(id) on delete set null,
  queued_at timestamptz not null default now(),
  expires_at timestamptz not null default now() + interval '24 hours',
  delivered_at timestamptz,
  received_at timestamptz,
  started_at timestamptz,
  completed_at timestamptz,
  failed_at timestamptz,
  cancelled_at timestamptz,
  cancelled_by uuid references auth.users(id) on delete set null,
  cancel_reason text check (cancel_reason is null or length(cancel_reason) <= 1000),
  error_code text check (error_code is null or length(error_code) <= 120),
  error_message text check (error_message is null or length(error_message) <= 2000),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists forge_print_jobs_claim_idx on public.forge_print_jobs (bridge_id, status, priority desc, queued_at);
create index if not exists forge_print_jobs_org_idx on public.forge_print_jobs (organization_id, queued_at desc);
create index if not exists forge_print_jobs_requester_idx on public.forge_print_jobs (organization_id, requested_by, queued_at desc);

comment on table public.forge_print_jobs is
  'Port slice 32b: print jobs (1.0 industrial_print_jobs). The label is rendered once (forge_print_job_artifacts); '
  'completed, failed, cancelled and expired jobs never change.';

create table if not exists public.forge_print_job_artifacts (
  job_id uuid primary key references public.forge_print_jobs(id) on delete cascade,
  organization_id uuid not null references public.organizations(id) on delete cascade,
  content_type text not null default 'image/png' check (content_type in ('image/png', 'application/pdf')),
  bytes bytea not null check (octet_length(bytes) between 1 and 10485760),
  -- The bridge's download link, issued when it claims the job and good for 15 minutes (like 1.0's signed S3 link).
  -- It opens this one label only; the table is closed to everyone but the server.
  download_token text check (download_token is null or download_token ~ '^[A-Za-z0-9_-]{32,64}$'),
  download_expires_at timestamptz,
  created_at timestamptz not null default now()
);

comment on table public.forge_print_job_artifacts is
  'Port slice 32b: the rendered label of a print job, and the bridge''s current download link (15 minutes).';

create table if not exists public.forge_print_job_events (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  job_id uuid not null references public.forge_print_jobs(id) on delete cascade,
  event text not null check (length(event) between 1 and 120),
  status text,
  message text check (message is null or length(message) <= 2000),
  source text not null default 'user' check (source in ('user', 'bridge', 'system')),
  actor_user_id uuid references auth.users(id) on delete set null,
  metadata jsonb not null default '{}'::jsonb check (jsonb_typeof(metadata) = 'object' and pg_column_size(metadata) <= 16384),
  created_at timestamptz not null default now()
);

create index if not exists forge_print_job_events_job_idx on public.forge_print_job_events (job_id, created_at);

comment on table public.forge_print_job_events is 'Port slice 32b: what happened to each print job (1.0 industrial_print_job_events). Append-only.';

-- ---------------------------------------------------------------------------
-- Rules
-- ---------------------------------------------------------------------------

create or replace function public.forge_print_job_final(p_status text)
returns boolean
language sql
immutable
as $$
  select p_status in ('COMPLETED', 'SENT_TO_PRINTER', 'FAILED', 'CANCELLED', 'EXPIRED')
$$;

create or replace function public.forge_print_job_rules()
returns trigger
language plpgsql
set search_path = public
as $$
declare
  v_now timestamptz := now();
  v_links text[] := array['printer_id', 'bridge_id', 'location_id', 'template_id', 'template_version_id', 'reprint_of_id', 'requested_by', 'cancelled_by'];
begin
  if tg_op = 'INSERT' then
    if new.printer_id is not null and not exists (
      select 1 from public.forge_printers where id = new.printer_id and organization_id = new.organization_id
    ) then
      raise exception 'That printer isn''t in this company.' using errcode = '23514';
    end if;

    if new.bridge_id is not null and not exists (
      select 1 from public.forge_printer_bridges where id = new.bridge_id and organization_id = new.organization_id
    ) then
      raise exception 'That bridge isn''t in this company.' using errcode = '23514';
    end if;

    new.queued_at := coalesce(new.queued_at, v_now);
    return new;
  end if;

  -- The requester and the template version are cleared if they're deleted; otherwise they stay.
  if new.organization_id is distinct from old.organization_id
    or (new.requested_by is not null and new.requested_by is distinct from old.requested_by)
    or new.created_at is distinct from old.created_at or new.artifact_sha256 is distinct from old.artifact_sha256
    or new.field_values is distinct from old.field_values
    or (new.template_version_id is not null and new.template_version_id is distinct from old.template_version_id) then
    raise exception 'A print job''s company, label and requester don''t change.' using errcode = '23514';
  end if;

  if public.forge_print_job_final(old.status) then
    -- Deleting its printer, bridge, location or template clears the link and nothing else.
    if (to_jsonb(new) - v_links - 'updated_at') = (to_jsonb(old) - v_links - 'updated_at')
      and (new.printer_id is null or new.printer_id = old.printer_id)
      and (new.bridge_id is null or new.bridge_id = old.bridge_id)
      and (new.location_id is null or new.location_id = old.location_id)
      and (new.template_id is null or new.template_id = old.template_id)
      and (new.reprint_of_id is null or new.reprint_of_id = old.reprint_of_id) then
      -- A bridge that reports success twice is told it's done without a change.
      return case when (to_jsonb(new) - 'updated_at') = (to_jsonb(old) - 'updated_at') then old else new end;
    end if;

    raise exception 'This print job is finished (%), so it doesn''t change. Reprint it instead.', lower(old.status) using errcode = '23514';
  end if;

  if new.status is distinct from old.status then
    if new.status = 'RECEIVED' then new.received_at := coalesce(new.received_at, v_now); end if;
    if new.status = 'DELIVERING' then new.delivered_at := coalesce(new.delivered_at, v_now); end if;
    if new.status in ('PRINTING', 'SPOOLING', 'TRANSMITTING') then new.started_at := coalesce(old.started_at, v_now); end if;
    if new.status in ('COMPLETED', 'SENT_TO_PRINTER') then new.completed_at := coalesce(new.completed_at, v_now); end if;
    if new.status = 'FAILED' then new.failed_at := coalesce(new.failed_at, v_now); end if;

    if new.status = 'CANCELLED' then
      new.cancelled_at := coalesce(new.cancelled_at, v_now);
    end if;
  end if;

  new.updated_at := v_now;
  return new;
end;
$$;

drop trigger if exists forge_print_job_rules on public.forge_print_jobs;
create trigger forge_print_job_rules
  before insert or update on public.forge_print_jobs
  for each row execute function public.forge_print_job_rules();

create or replace function public.forge_print_job_events_append_only()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  -- Deleting the job (or the company) takes its events with it; nothing else changes them.
  if tg_op = 'DELETE' and not exists (select 1 from public.forge_print_jobs where id = old.job_id) then
    return old;
  end if;

  raise exception 'Print job events are a record and don''t change.' using errcode = '23514';
end;
$$;

drop trigger if exists forge_print_job_events_append_only on public.forge_print_job_events;
create trigger forge_print_job_events_append_only
  before update or delete on public.forge_print_job_events
  for each row execute function public.forge_print_job_events_append_only();

create or replace function public.forge_printing_touch()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if new.organization_id is distinct from old.organization_id then
    raise exception 'A printer or bridge stays in its company.' using errcode = '23514';
  end if;

  new.updated_at := now();
  return new;
end;
$$;

drop trigger if exists forge_printers_touch on public.forge_printers;
create trigger forge_printers_touch before update on public.forge_printers for each row execute function public.forge_printing_touch();
drop trigger if exists forge_printer_bridges_touch on public.forge_printer_bridges;
create trigger forge_printer_bridges_touch before update on public.forge_printer_bridges for each row execute function public.forge_printing_touch();

-- ---------------------------------------------------------------------------
-- The bridge's side
-- ---------------------------------------------------------------------------

-- Pairs a bridge: the code is good once and for 10 minutes; the device can't already belong to another bridge.
create or replace function public.forge_bridge_pair(
  p_code_hash text, p_device_id text, p_token_hash text, p_computer_name text, p_os_version text, p_bridge_version text, p_name text
)
returns public.forge_printer_bridges
language plpgsql
set search_path = public
as $$
declare
  v_code public.forge_bridge_pairing_codes;
  v_bridge public.forge_printer_bridges;
begin
  select * into v_code from public.forge_bridge_pairing_codes where code_hash = p_code_hash and consumed_at is null for update;

  if v_code.id is null then
    raise exception 'Pairing code not found or already used.' using errcode = 'P0002';
  end if;

  if v_code.expires_at <= now() then
    raise exception 'Pairing code expired.' using errcode = '22023';
  end if;

  if exists (select 1 from public.forge_printer_bridges where device_id = p_device_id and id <> v_code.bridge_id) then
    raise exception 'Device is already paired to another bridge.' using errcode = '23505';
  end if;

  update public.forge_printer_bridges
  set device_id = p_device_id,
      access_token_hash = p_token_hash,
      computer_name = nullif(left(btrim(coalesce(p_computer_name, '')), 300), ''),
      os_version = nullif(left(btrim(coalesce(p_os_version, '')), 300), ''),
      bridge_version = nullif(left(btrim(coalesce(p_bridge_version, '')), 64), ''),
      name = coalesce(nullif(left(btrim(coalesce(p_name, '')), 200), ''), name),
      status = 'ONLINE',
      enabled = true,
      registered_at = now(),
      last_seen_at = now()
  where id = v_code.bridge_id and archived_at is null
  returning * into v_bridge;

  if v_bridge.id is null then
    raise exception 'Pairing code not found or already used.' using errcode = 'P0002';
  end if;

  update public.forge_bridge_pairing_codes set consumed_at = now() where id = v_code.id;

  return v_bridge;
end;
$$;

-- Hands a bridge its waiting jobs, highest priority and oldest first. Jobs past their time expire instead; jobs for
-- unpublished printers wait. Two polls at once never get the same job (skip locked).
create or replace function public.forge_bridge_claim_jobs(p_bridge_id uuid, p_limit integer)
returns setof public.forge_print_jobs
language plpgsql
set search_path = public
as $$
declare
  v_job public.forge_print_jobs;
  v_row record;
begin
  for v_job in
    update public.forge_print_jobs j
    set status = 'EXPIRED', error_message = 'Not printed within its time.'
    where j.bridge_id = p_bridge_id and j.status in ('QUEUED', 'BRIDGE_ASSIGNED') and j.expires_at <= now()
    returning j.*
  loop
    insert into public.forge_print_job_events (organization_id, job_id, event, status, message, source)
    values (v_job.organization_id, v_job.id, 'job.expired', 'EXPIRED', 'Not printed within its time.', 'system');
  end loop;

  for v_row in
    with next_jobs as (
      select j.id, j.status as was
      from public.forge_print_jobs j
      left join public.forge_printers p on p.id = j.printer_id
      where j.bridge_id = p_bridge_id
        and j.status in ('QUEUED', 'BRIDGE_ASSIGNED', 'DELIVERING')
        and (j.printer_id is null or (p.enabled and p.archived_at is null))
      order by j.priority desc, j.queued_at
      limit greatest(1, least(coalesce(p_limit, 10), 25))
      for update of j skip locked
    )
    update public.forge_print_jobs j
    set status = 'DELIVERING'
    from next_jobs
    where j.id = next_jobs.id
    returning j.id, j.organization_id, next_jobs.was
  loop
    -- A job the bridge hasn't reported on yet is handed out again (as 1.0 did); that isn't news.
    if v_row.was <> 'DELIVERING' then
      insert into public.forge_print_job_events (organization_id, job_id, event, status, message, source)
      values (v_row.organization_id, v_row.id, 'job.delivering', 'DELIVERING', 'Claimed by the bridge.', 'bridge');
    end if;

    select * into v_job from public.forge_print_jobs where id = v_row.id;
    return next v_job;
  end loop;
end;
$$;

-- ---------------------------------------------------------------------------
-- Access
-- ---------------------------------------------------------------------------

alter table public.forge_printer_bridges enable row level security;
alter table public.forge_bridge_pairing_codes enable row level security;
alter table public.forge_printers enable row level security;
alter table public.forge_print_jobs enable row level security;
alter table public.forge_print_job_artifacts enable row level security;
alter table public.forge_print_job_events enable row level security;
revoke all on public.forge_printer_bridges, public.forge_bridge_pairing_codes, public.forge_printers, public.forge_print_jobs,
  public.forge_print_job_artifacts, public.forge_print_job_events from anon, authenticated;
grant all on public.forge_printer_bridges, public.forge_bridge_pairing_codes, public.forge_printers, public.forge_print_jobs,
  public.forge_print_job_artifacts, public.forge_print_job_events to service_role;

revoke all on function public.forge_print_job_rules() from public, anon, authenticated;
revoke all on function public.forge_print_job_events_append_only() from public, anon, authenticated;
revoke all on function public.forge_printing_touch() from public, anon, authenticated;
revoke all on function public.forge_bridge_pair(text, text, text, text, text, text, text) from public, anon, authenticated;
revoke all on function public.forge_bridge_claim_jobs(uuid, integer) from public, anon, authenticated;
grant execute on function public.forge_bridge_pair(text, text, text, text, text, text, text) to service_role;
grant execute on function public.forge_bridge_claim_jobs(uuid, integer) to service_role;
grant execute on function public.forge_print_job_final(text) to service_role;

-- ---------------------------------------------------------------------------
-- Permissions
-- ---------------------------------------------------------------------------

insert into public.forge_permission_registry
  (permission_key, feature_key, name, description, permission_group, action, tenant_assignable, tenant_can_scope, default_scope, is_sensitive, requires_confirmation, audit_use, danger_level, sort_order)
values
  ('printing.manage', 'label_printing', 'Manage Printers', 'Pair printer bridges, publish printers, and see, cancel and reprint every print job at their locations.', 'Labels & Printing', 'manage', true, true, 'location', false, false, true, 'sensitive', 40)
on conflict (permission_key) do update
set feature_key = excluded.feature_key, name = excluded.name, description = excluded.description, permission_group = excluded.permission_group,
    action = excluded.action, tenant_can_scope = excluded.tenant_can_scope, default_scope = excluded.default_scope,
    danger_level = excluded.danger_level, sort_order = excluded.sort_order, updated_at = now();

insert into public.forge_role_template_permissions (template_id, permission_id, allowed, scope)
select rt.id, p.id, true, v.scope
from (values
  ('safety-manager', 'printing.manage', 'organization'),
  ('company-admin', 'printing.manage', 'organization')
) as v(template_key, permission_key, scope)
join public.forge_role_templates rt on rt.template_key = v.template_key
join public.forge_permission_registry p on p.permission_key = v.permission_key
on conflict (template_id, permission_id) do update set allowed = true, scope = excluded.scope;

insert into public.forge_tenant_role_permissions (role_id, permission_id, allowed, scope)
select r.id, p.id, true, v.scope
from (values
  ('location-administrator', 'printing.manage', 'location'),
  ('company-administrator', 'printing.manage', 'organization'),
  ('company-owner', 'printing.manage', 'organization')
) as v(role_key, permission_key, scope)
join public.forge_tenant_roles r on r.role_key = v.role_key
join public.forge_permission_registry p on p.permission_key = v.permission_key
on conflict (role_id, permission_id) do update set allowed = true, scope = excluded.scope;
