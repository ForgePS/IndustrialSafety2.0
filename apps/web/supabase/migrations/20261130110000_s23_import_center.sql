-- Port slice 23: Import Center.
--
-- 1.0's universal import platform (legacy/forge-platform: packages/imports, apps/platform-api/src/modules/imports,
-- apps/worker-service/src/adapters, migrations 0022-0027) moved a file through upload, malware scan, mapping, validation,
-- preview, approval, queued batch execution and rollback, with a row journal, duplicate candidates, per-row errors and
-- retries, and authorized adapters for personnel, fleet vehicles, departments, sites, positions, employment types and
-- training records. Every row result carried a rollback classification (fully reversible, compensating action, manual
-- review, not reversible).
--
-- 2.0 keeps that model on the database side and runs the adapters in the app (src/lib/forgeImport*.ts):
--   - a job per file and import type, with its mapping, options, counts and status;
--   - staged rows with the raw cells, the mapped values, problems, the planned operation (create, update, skip) and the
--     duplicate it matched; then the outcome, the record it touched and what it looked like before (for rollback);
--   - a journal of everything that happened to the job, and saved mappings ("profiles") per import type.
-- Rows are applied in batches by the app; a row is applied at most once, so an interrupted run resumes where it
-- stopped. A completed import can be rolled back within the company's rollback window: created records are removed and
-- updated ones restored, unless something now depends on them (the row is then refused, not forced).
--
-- Jobs, rows and the journal change only inside the functions below (they set forge.import_workflow).

-- ---------------------------------------------------------------------------
-- Feature and menu
-- ---------------------------------------------------------------------------

insert into public.forge_feature_registry
  (feature_key, name, description, category, feature_type, platform_state, tenant_configurable, location_configurable, user_configurable, requires_entitlement, is_sensitive, sort_order)
values
  ('import_center', 'Import Center', 'Validated imports from CSV with column mapping, preview, duplicate handling, approval, resumable runs, history and rollback.', 'Administration', 'module', 'enabled', true, false, true, true, true, 240)
on conflict (feature_key) do update
set name = excluded.name, description = excluded.description, platform_state = excluded.platform_state, updated_at = now();

insert into public.forge_plan_entitlements (plan_id, feature_id, enabled)
select p.id, f.id, true
from public.forge_plans p
cross join public.forge_feature_registry f
where p.plan_key in ('internal-demo', 'enterprise') and f.feature_key = 'import_center'
on conflict (plan_id, feature_id) do update set enabled = excluded.enabled;

insert into public.forge_experience_elements
  (element_key, feature_id, element_type, name, default_label, default_description, route, component_key, category, sort_order, platform_enabled, protection_level, tenant_edit_mode, location_edit_mode, user_edit_mode, can_hide, can_rename, can_reorder, can_duplicate, can_delete, settings)
select 'nav.imports', f.id, 'menu', 'Import Center', 'Import Center', 'Import people, locations, training records, vehicles and chemicals from CSV.', '/imports', 'imports', 'System Tools', 240, true,
  'configurable', 'presentation', 'presentation', 'preference', true, true, true, false, false,
  '{"route_live": true, "required_permission": "imports.view"}'::jsonb
from public.forge_feature_registry f
where f.feature_key = 'import_center'
on conflict (element_key) do update
set feature_id = excluded.feature_id, route = excluded.route, category = excluded.category,
    default_description = excluded.default_description, sort_order = excluded.sort_order,
    settings = coalesce(public.forge_experience_elements.settings, '{}'::jsonb) || excluded.settings,
    updated_at = now();

-- ---------------------------------------------------------------------------
-- Settings
-- ---------------------------------------------------------------------------

create table if not exists public.forge_import_settings (
  organization_id uuid primary key references public.organizations(id) on delete cascade,
  -- Jobs with at least this many rows to apply need approval by someone other than the person who uploaded them.
  approval_row_threshold integer not null default 100 check (approval_row_threshold between 1 and 100000),
  -- How long after completion an import can be rolled back.
  rollback_days integer not null default 30 check (rollback_days between 0 and 365),
  -- Largest file accepted, in rows.
  max_rows integer not null default 5000 check (max_rows between 1 and 50000),
  updated_by uuid references auth.users(id) on delete set null,
  updated_at timestamptz not null default now()
);

create or replace function public.forge_import_settings_for(p_organization_id uuid)
returns public.forge_import_settings
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v public.forge_import_settings;
begin
  select * into v from public.forge_import_settings where organization_id = p_organization_id;
  if not found then
    v.organization_id := p_organization_id;
    v.approval_row_threshold := 100;
    v.rollback_days := 30;
    v.max_rows := 5000;
  end if;
  return v;
end;
$$;

-- The import types the app has adapters for. Keep in step with IMPORT_TYPES in src/lib/forgeImportRules.ts.
create or replace function public.forge_import_type_valid(p_type text)
returns boolean
language sql
immutable
as $$
  select p_type in ('personnel','locations','departments','positions','training_completions','vehicles','chemicals','chemical_containers');
$$;

-- ---------------------------------------------------------------------------
-- Tables
-- ---------------------------------------------------------------------------

create table if not exists public.forge_import_profiles (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  import_type text not null check (public.forge_import_type_valid(import_type)),
  name text not null check (char_length(btrim(name)) between 1 and 120),
  -- { "<source header>": "<field key>" | null }
  mapping jsonb not null default '{}'::jsonb check (jsonb_typeof(mapping) = 'object'),
  options jsonb not null default '{}'::jsonb check (jsonb_typeof(options) = 'object'),
  archived_at timestamptz,
  created_by uuid references auth.users(id) on delete set null,
  updated_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create unique index if not exists forge_import_profiles_name_idx on public.forge_import_profiles (organization_id, import_type, lower(name)) where archived_at is null;

create table if not exists public.forge_import_jobs (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  job_number text not null,
  import_type text not null check (public.forge_import_type_valid(import_type)),
  status text not null default 'uploaded' check (status in (
    'uploaded','validated','awaiting_approval','approved','running','completed','completed_with_errors','failed',
    'rolling_back','rolled_back','partially_rolled_back','canceled')),
  file_name text not null check (char_length(file_name) between 1 and 300),
  storage_path text,
  file_sha256 text check (file_sha256 is null or file_sha256 ~ '^[0-9a-f]{64}$'),
  file_bytes integer check (file_bytes >= 0),
  headers text[] not null default '{}',
  mapping jsonb not null default '{}'::jsonb check (jsonb_typeof(mapping) = 'object'),
  -- duplicate_mode: 'skip' | 'update'; plus adapter options (for example a default location).
  options jsonb not null default '{"duplicate_mode": "skip"}'::jsonb check (jsonb_typeof(options) = 'object'),
  profile_id uuid references public.forge_import_profiles(id) on delete set null,
  total_rows integer not null default 0,
  valid_rows integer not null default 0,
  invalid_rows integer not null default 0,
  duplicate_rows integer not null default 0,
  to_create integer not null default 0,
  to_update integer not null default 0,
  to_skip integer not null default 0,
  created_count integer not null default 0,
  updated_count integer not null default 0,
  skipped_count integer not null default 0,
  failed_count integer not null default 0,
  rolled_back_count integer not null default 0,
  rollback_refused_count integer not null default 0,
  needs_approval boolean not null default false,
  approved_by uuid references auth.users(id) on delete set null,
  approved_at timestamptz,
  approval_note text,
  started_at timestamptz,
  completed_at timestamptz,
  rollback_requested_by uuid references auth.users(id) on delete set null,
  rollback_reason text,
  rolled_back_at timestamptz,
  canceled_reason text,
  error_summary text,
  created_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (organization_id, job_number)
);

create index if not exists forge_import_jobs_org_idx on public.forge_import_jobs (organization_id, created_at desc);
create index if not exists forge_import_jobs_hash_idx on public.forge_import_jobs (organization_id, import_type, file_sha256);

create table if not exists public.forge_import_rows (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  job_id uuid not null references public.forge_import_jobs(id) on delete cascade,
  row_number integer not null check (row_number >= 1),
  raw jsonb not null default '{}'::jsonb check (jsonb_typeof(raw) = 'object'),
  mapped jsonb not null default '{}'::jsonb check (jsonb_typeof(mapped) = 'object'),
  problems text[] not null default '{}',
  warnings text[] not null default '{}',
  -- The planned operation after validation and duplicate matching.
  operation text not null default 'create' check (operation in ('create','update','skip')),
  duplicate_of uuid,
  duplicate_reason text,
  status text not null default 'staged' check (status in (
    'staged','invalid','pending','created','updated','skipped','failed','rolled_back','rollback_refused')),
  target_table text,
  target_id uuid,
  -- The touched record before an update (for rollback) and after the write.
  before_data jsonb,
  after_data jsonb,
  rollback_class text check (rollback_class in ('reversible','compensating','manual_review','not_reversible')),
  error text,
  attempts integer not null default 0,
  applied_at timestamptz,
  rolled_back_at timestamptz,
  rollback_note text,
  unique (job_id, row_number)
);

create index if not exists forge_import_rows_status_idx on public.forge_import_rows (job_id, status, row_number);
create index if not exists forge_import_rows_target_idx on public.forge_import_rows (organization_id, target_table, target_id) where target_id is not null;

create table if not exists public.forge_import_journal (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  job_id uuid not null references public.forge_import_jobs(id) on delete cascade,
  action text not null,
  message text not null,
  actor_user_id uuid references auth.users(id) on delete set null,
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default clock_timestamp()
);

create index if not exists forge_import_journal_idx on public.forge_import_journal (job_id, created_at);

create or replace function public.forge_import_log(p_organization_id uuid, p_job_id uuid, p_action text, p_message text, p_actor uuid, p_metadata jsonb default '{}'::jsonb)
returns void
language sql
security definer
set search_path = public
as $$
  insert into public.forge_import_journal (organization_id, job_id, action, message, actor_user_id, metadata)
  values (p_organization_id, p_job_id, p_action, p_message, p_actor, coalesce(p_metadata, '{}'::jsonb));
$$;

-- Recount a job's rows into its counters.
create or replace function public.forge_import_recount(p_job_id uuid)
returns void
language sql
security definer
set search_path = public
as $$
  update public.forge_import_jobs j set
    total_rows = c.total, valid_rows = c.valid, invalid_rows = c.invalid, duplicate_rows = c.dups,
    to_create = c.to_create, to_update = c.to_update, to_skip = c.to_skip,
    created_count = c.created, updated_count = c.updated, skipped_count = c.skipped, failed_count = c.failed,
    rolled_back_count = c.rolled_back, rollback_refused_count = c.refused, updated_at = now()
  from (
    select count(*) as total,
           count(*) filter (where status <> 'invalid') as valid,
           count(*) filter (where status = 'invalid') as invalid,
           count(*) filter (where duplicate_of is not null or duplicate_reason is not null) as dups,
           count(*) filter (where status <> 'invalid' and operation = 'create') as to_create,
           count(*) filter (where status <> 'invalid' and operation = 'update') as to_update,
           count(*) filter (where status <> 'invalid' and operation = 'skip') as to_skip,
           count(*) filter (where status = 'created' or (status in ('rolled_back','rollback_refused') and before_data is null and target_id is not null)) as created,
           count(*) filter (where status = 'updated' or (status in ('rolled_back','rollback_refused') and before_data is not null)) as updated,
           count(*) filter (where status = 'skipped') as skipped,
           count(*) filter (where status = 'failed') as failed,
           count(*) filter (where status = 'rolled_back') as rolled_back,
           count(*) filter (where status = 'rollback_refused') as refused
    from public.forge_import_rows where job_id = p_job_id
  ) c
  where j.id = p_job_id;
$$;

-- ---------------------------------------------------------------------------
-- Workflow functions
-- ---------------------------------------------------------------------------

-- Start a job for an uploaded file.
create or replace function public.forge_import_create_job(p_organization_id uuid, p_actor_user_id uuid, p_data jsonb)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_type text := p_data->>'import_type';
  v_name text := nullif(btrim(coalesce(p_data->>'file_name', '')), '');
  v_path text := nullif(btrim(coalesce(p_data->>'storage_path', '')), '');
  v_number text;
  v_id uuid;
begin
  perform set_config('forge.import_workflow', 'on', true);
  if v_type is null or not public.forge_import_type_valid(v_type) then
    raise exception 'Choose what to import.' using errcode = '22023';
  end if;
  if v_name is null then
    raise exception 'Choose the file to import.' using errcode = '22023';
  end if;
  if v_path is not null and v_path not like p_organization_id::text || '/%' then
    raise exception 'That file doesn''t belong to this company.' using errcode = '22023';
  end if;
  perform pg_advisory_xact_lock(hashtext('forge_import_number:' || p_organization_id::text));
  select 'IMP-' || to_char(now(), 'YYYY') || '-' || lpad((coalesce(max(substring(job_number from 10)::integer), 0) + 1)::text, 4, '0') into v_number
  from public.forge_import_jobs where organization_id = p_organization_id and job_number like 'IMP-' || to_char(now(), 'YYYY') || '-%';
  insert into public.forge_import_jobs (organization_id, job_number, import_type, file_name, storage_path, file_sha256, file_bytes, headers, profile_id, created_by)
  values (p_organization_id, v_number, v_type, v_name, v_path, nullif(p_data->>'file_sha256', ''), nullif(p_data->>'file_bytes', '')::integer,
    coalesce(array(select jsonb_array_elements_text(coalesce(p_data->'headers', '[]'::jsonb))), '{}'),
    nullif(p_data->>'profile_id', '')::uuid, p_actor_user_id)
  returning id into v_id;
  perform public.forge_import_log(p_organization_id, v_id, 'uploaded', 'Uploaded ' || v_name, p_actor_user_id,
    jsonb_build_object('file_sha256', p_data->>'file_sha256', 'file_bytes', p_data->>'file_bytes'));
  return v_id;
end;
$$;

-- Replace the staged rows with a fresh validation result (the app parses, maps, validates and matches duplicates).
-- p_rows: [{ row_number, raw, mapped, problems[], warnings[], operation, duplicate_of, duplicate_reason }]
create or replace function public.forge_import_stage(
  p_organization_id uuid, p_actor_user_id uuid, p_job_id uuid, p_mapping jsonb, p_options jsonb, p_rows jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_settings public.forge_import_settings := public.forge_import_settings_for(p_organization_id);
  v_job public.forge_import_jobs;
  v_count integer := jsonb_array_length(coalesce(p_rows, '[]'::jsonb));
  v_apply integer;
begin
  perform set_config('forge.import_workflow', 'on', true);
  select * into v_job from public.forge_import_jobs where id = p_job_id and organization_id = p_organization_id for update;
  if not found then
    raise exception 'Import not found.' using errcode = 'P0002';
  end if;
  if v_job.status not in ('uploaded','validated','awaiting_approval') then
    raise exception 'This import is %; it can''t be validated again.', replace(v_job.status, '_', ' ') using errcode = '22023';
  end if;
  if v_count = 0 then
    raise exception 'The file has no rows to import.' using errcode = '22023';
  end if;
  if v_count > v_settings.max_rows then
    raise exception 'The file has % rows; the most an import can take is %.', v_count, v_settings.max_rows using errcode = '22023';
  end if;
  if coalesce(p_options->>'duplicate_mode', 'skip') not in ('skip','update') then
    raise exception 'Choose whether duplicates are skipped or updated.' using errcode = '22023';
  end if;

  delete from public.forge_import_rows where job_id = v_job.id;
  insert into public.forge_import_rows (organization_id, job_id, row_number, raw, mapped, problems, warnings, operation, duplicate_of, duplicate_reason, status)
  select p_organization_id, v_job.id, (r->>'row_number')::integer, coalesce(r->'raw', '{}'::jsonb), coalesce(r->'mapped', '{}'::jsonb),
         coalesce(array(select jsonb_array_elements_text(coalesce(r->'problems', '[]'::jsonb))), '{}'),
         coalesce(array(select jsonb_array_elements_text(coalesce(r->'warnings', '[]'::jsonb))), '{}'),
         coalesce(nullif(r->>'operation', ''), 'create'), nullif(r->>'duplicate_of', '')::uuid, nullif(r->>'duplicate_reason', ''),
         case when jsonb_array_length(coalesce(r->'problems', '[]'::jsonb)) > 0 then 'invalid' else 'staged' end
  from jsonb_array_elements(p_rows) r;

  update public.forge_import_jobs set mapping = coalesce(p_mapping, '{}'::jsonb),
    options = coalesce(p_options, '{}'::jsonb) || jsonb_build_object('duplicate_mode', coalesce(p_options->>'duplicate_mode', 'skip')),
    status = 'validated', approved_by = null, approved_at = null, approval_note = null, updated_at = now()
  where id = v_job.id;
  perform public.forge_import_recount(v_job.id);
  select * into v_job from public.forge_import_jobs where id = p_job_id;
  v_apply := v_job.to_create + v_job.to_update;
  update public.forge_import_jobs set needs_approval = v_apply >= v_settings.approval_row_threshold where id = v_job.id;
  perform public.forge_import_log(p_organization_id, v_job.id, 'validated',
    'Validated ' || v_job.total_rows || ' rows: ' || v_job.to_create || ' to create, ' || v_job.to_update || ' to update, ' || v_job.to_skip || ' to skip, ' || v_job.invalid_rows || ' with problems',
    p_actor_user_id, jsonb_build_object('mapping', p_mapping, 'options', p_options));
  return jsonb_build_object('total', v_job.total_rows, 'invalid', v_job.invalid_rows, 'to_create', v_job.to_create, 'to_update', v_job.to_update,
    'to_skip', v_job.to_skip, 'needs_approval', v_apply >= v_settings.approval_row_threshold);
end;
$$;

-- Move a job along: submit (for approval), approve, reject, start, finish, fail, cancel.
create or replace function public.forge_import_transition(p_organization_id uuid, p_actor_user_id uuid, p_job_id uuid, p_action text, p_note text default null)
returns text
language plpgsql
security definer
set search_path = public
as $$
declare
  v_job public.forge_import_jobs;
  v_note text := nullif(btrim(coalesce(p_note, '')), '');
  v_next text;
  v_pending integer;
begin
  perform set_config('forge.import_workflow', 'on', true);
  select * into v_job from public.forge_import_jobs where id = p_job_id and organization_id = p_organization_id for update;
  if not found then
    raise exception 'Import not found.' using errcode = 'P0002';
  end if;

  if p_action = 'submit' then
    if v_job.status <> 'validated' then
      raise exception 'Validate the file before sending it for approval.' using errcode = '22023';
    end if;
    if not v_job.needs_approval then
      raise exception 'This import is small enough to run without approval.' using errcode = '22023';
    end if;
    v_next := 'awaiting_approval';
  elsif p_action = 'approve' then
    if v_job.status <> 'awaiting_approval' then
      raise exception 'This import isn''t waiting for approval.' using errcode = '22023';
    end if;
    if v_job.created_by = p_actor_user_id then
      raise exception 'Someone other than the person who uploaded the file must approve it.' using errcode = '42501';
    end if;
    v_next := 'approved';
  elsif p_action = 'reject' then
    if v_job.status <> 'awaiting_approval' then
      raise exception 'This import isn''t waiting for approval.' using errcode = '22023';
    end if;
    if v_note is null then
      raise exception 'Say why the import is sent back.' using errcode = '22023';
    end if;
    v_next := 'validated';
  elsif p_action = 'start' then
    if v_job.status = 'running' then
      return 'running';
    end if;
    if v_job.status not in ('validated','approved') then
      raise exception 'This import is %; it can''t be run.', replace(v_job.status, '_', ' ') using errcode = '22023';
    end if;
    if v_job.status = 'validated' and v_job.needs_approval then
      raise exception 'This import needs approval before it runs.' using errcode = '22023';
    end if;
    if v_job.to_create + v_job.to_update = 0 then
      raise exception 'There is nothing to import: every row has problems or is skipped.' using errcode = '22023';
    end if;
    update public.forge_import_rows set status = case when operation = 'skip' then 'skipped' else 'pending' end
    where job_id = v_job.id and status = 'staged';
    v_next := 'running';
  elsif p_action = 'finish' then
    if v_job.status <> 'running' then
      raise exception 'This import isn''t running.' using errcode = '22023';
    end if;
    select count(*) into v_pending from public.forge_import_rows where job_id = v_job.id and status = 'pending';
    if v_pending > 0 then
      raise exception '% rows haven''t been applied yet.', v_pending using errcode = '22023';
    end if;
    perform public.forge_import_recount(v_job.id);
    select * into v_job from public.forge_import_jobs where id = p_job_id;
    v_next := case when v_job.failed_count = 0 then 'completed' when v_job.created_count + v_job.updated_count = 0 then 'failed' else 'completed_with_errors' end;
  elsif p_action = 'fail' then
    if v_job.status <> 'running' then
      raise exception 'This import isn''t running.' using errcode = '22023';
    end if;
    v_next := 'failed';
  elsif p_action = 'cancel' then
    if v_job.status not in ('uploaded','validated','awaiting_approval','approved') then
      raise exception 'This import is %; it can''t be canceled.', replace(v_job.status, '_', ' ') using errcode = '22023';
    end if;
    v_next := 'canceled';
  else
    raise exception 'Unknown action.' using errcode = '22023';
  end if;

  update public.forge_import_jobs set status = v_next,
    approved_by = case when p_action = 'approve' then p_actor_user_id when p_action = 'reject' then null else approved_by end,
    approved_at = case when p_action = 'approve' then now() when p_action = 'reject' then null else approved_at end,
    approval_note = case when p_action in ('approve','reject') then v_note else approval_note end,
    started_at = case when p_action = 'start' then coalesce(started_at, now()) else started_at end,
    completed_at = case when p_action in ('finish','fail') then now() else completed_at end,
    canceled_reason = case when p_action = 'cancel' then v_note else canceled_reason end,
    error_summary = case when p_action = 'fail' then v_note else error_summary end,
    updated_at = now()
  where id = v_job.id;
  perform public.forge_import_recount(v_job.id);
  perform public.forge_import_log(p_organization_id, v_job.id, p_action,
    case p_action when 'submit' then 'Sent for approval' when 'approve' then 'Approved' when 'reject' then 'Sent back' when 'start' then 'Run started'
      when 'finish' then 'Finished: ' || replace(v_next, '_', ' ') when 'fail' then 'Failed' else 'Canceled' end || coalesce(': ' || v_note, ''),
    p_actor_user_id);
  return v_next;
end;
$$;

-- Record the result of applying one row. A row is applied once: only a pending row takes a result.
create or replace function public.forge_import_record_row(
  p_organization_id uuid, p_job_id uuid, p_row_id uuid, p_outcome text, p_target_table text, p_target_id uuid,
  p_before jsonb, p_after jsonb, p_rollback_class text, p_error text
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_row public.forge_import_rows;
  v_job_status text;
begin
  perform set_config('forge.import_workflow', 'on', true);
  select status into v_job_status from public.forge_import_jobs where id = p_job_id and organization_id = p_organization_id;
  if v_job_status is null then
    raise exception 'Import not found.' using errcode = 'P0002';
  end if;
  if v_job_status <> 'running' then
    raise exception 'This import isn''t running.' using errcode = '22023';
  end if;
  select * into v_row from public.forge_import_rows where id = p_row_id and job_id = p_job_id for update;
  if not found then
    raise exception 'Import row not found.' using errcode = 'P0002';
  end if;
  if v_row.status <> 'pending' then
    raise exception 'Row % was already applied.', v_row.row_number using errcode = '23505';
  end if;
  if p_outcome not in ('created','updated','skipped','failed') then
    raise exception 'Unknown row outcome.' using errcode = '22023';
  end if;
  if p_outcome in ('created','updated') and (p_target_table is null or p_target_id is null) then
    raise exception 'A created or updated row needs the record it wrote.' using errcode = '22023';
  end if;
  if p_outcome = 'updated' and p_before is null then
    raise exception 'An updated row needs the record as it was, for rollback.' using errcode = '22023';
  end if;
  if p_outcome = 'failed' and nullif(btrim(coalesce(p_error, '')), '') is null then
    raise exception 'A failed row needs the error.' using errcode = '22023';
  end if;
  update public.forge_import_rows set status = p_outcome, target_table = p_target_table, target_id = p_target_id,
    before_data = p_before, after_data = p_after,
    rollback_class = case when p_outcome in ('created','updated') then coalesce(p_rollback_class, 'reversible') end,
    error = nullif(btrim(coalesce(p_error, '')), ''), attempts = attempts + 1, applied_at = now()
  where id = v_row.id;
end;
$$;

-- Put a failed row back to pending so the next batch retries it (only while the job is running or just finished with errors).
create or replace function public.forge_import_retry_row(p_organization_id uuid, p_actor_user_id uuid, p_job_id uuid, p_row_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_job public.forge_import_jobs;
  v_row public.forge_import_rows;
begin
  perform set_config('forge.import_workflow', 'on', true);
  select * into v_job from public.forge_import_jobs where id = p_job_id and organization_id = p_organization_id for update;
  if not found then
    raise exception 'Import not found.' using errcode = 'P0002';
  end if;
  if v_job.status not in ('running','completed_with_errors','failed') then
    raise exception 'Only rows of an import that ran with errors can be retried.' using errcode = '22023';
  end if;
  select * into v_row from public.forge_import_rows where id = p_row_id and job_id = v_job.id for update;
  if not found or v_row.status <> 'failed' then
    raise exception 'Only a failed row can be retried.' using errcode = '22023';
  end if;
  if v_row.attempts >= 5 then
    raise exception 'Row % has been tried 5 times. Fix the file and import it again.', v_row.row_number using errcode = '22023';
  end if;
  update public.forge_import_rows set status = 'pending', error = null where id = v_row.id;
  if v_job.status <> 'running' then
    update public.forge_import_jobs set status = 'running', updated_at = now() where id = v_job.id;
  end if;
  perform public.forge_import_recount(v_job.id);
  perform public.forge_import_log(p_organization_id, v_job.id, 'retry', 'Row ' || v_row.row_number || ' queued again', p_actor_user_id);
end;
$$;

-- Ask for a rollback; the app then reverses rows (forge_import_record_rollback) and finishes it.
create or replace function public.forge_import_begin_rollback(p_organization_id uuid, p_actor_user_id uuid, p_job_id uuid, p_reason text)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_settings public.forge_import_settings := public.forge_import_settings_for(p_organization_id);
  v_job public.forge_import_jobs;
begin
  perform set_config('forge.import_workflow', 'on', true);
  select * into v_job from public.forge_import_jobs where id = p_job_id and organization_id = p_organization_id for update;
  if not found then
    raise exception 'Import not found.' using errcode = 'P0002';
  end if;
  if v_job.status = 'rolling_back' then
    return;
  end if;
  if v_job.status not in ('completed','completed_with_errors') then
    raise exception 'Only a finished import can be rolled back.' using errcode = '22023';
  end if;
  if v_job.completed_at < now() - make_interval(days => v_settings.rollback_days) then
    raise exception 'This import finished more than % days ago; it can no longer be rolled back.', v_settings.rollback_days using errcode = '22023';
  end if;
  if nullif(btrim(coalesce(p_reason, '')), '') is null then
    raise exception 'Say why the import is rolled back.' using errcode = '22023';
  end if;
  if exists (
    select 1 from public.forge_import_rows r
    join public.forge_import_jobs j on j.id = r.job_id
    where r.organization_id = p_organization_id and j.id <> v_job.id and j.created_at > v_job.created_at
      and r.status = 'updated' and (r.target_table, r.target_id) in (select target_table, target_id from public.forge_import_rows where job_id = v_job.id and status in ('created','updated'))
  ) then
    raise exception 'A later import changed records from this one. Roll that import back first.' using errcode = '22023';
  end if;
  update public.forge_import_jobs set status = 'rolling_back', rollback_requested_by = p_actor_user_id, rollback_reason = btrim(p_reason), updated_at = now()
  where id = v_job.id;
  perform public.forge_import_log(p_organization_id, v_job.id, 'rollback_requested', 'Rollback started: ' || btrim(p_reason), p_actor_user_id);
end;
$$;

create or replace function public.forge_import_record_rollback(p_organization_id uuid, p_job_id uuid, p_row_id uuid, p_reversed boolean, p_note text)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_row public.forge_import_rows;
begin
  perform set_config('forge.import_workflow', 'on', true);
  if not exists (select 1 from public.forge_import_jobs where id = p_job_id and organization_id = p_organization_id and status = 'rolling_back') then
    raise exception 'This import isn''t being rolled back.' using errcode = '22023';
  end if;
  select * into v_row from public.forge_import_rows where id = p_row_id and job_id = p_job_id for update;
  if not found or v_row.status not in ('created','updated') then
    raise exception 'Only a created or updated row can be rolled back.' using errcode = '22023';
  end if;
  if not p_reversed and nullif(btrim(coalesce(p_note, '')), '') is null then
    raise exception 'Say why the row can''t be rolled back.' using errcode = '22023';
  end if;
  update public.forge_import_rows set status = case when p_reversed then 'rolled_back' else 'rollback_refused' end,
    rolled_back_at = case when p_reversed then now() end, rollback_note = nullif(btrim(coalesce(p_note, '')), '')
  where id = v_row.id;
end;
$$;

create or replace function public.forge_import_finish_rollback(p_organization_id uuid, p_actor_user_id uuid, p_job_id uuid)
returns text
language plpgsql
security definer
set search_path = public
as $$
declare
  v_job public.forge_import_jobs;
  v_left integer;
  v_next text;
begin
  perform set_config('forge.import_workflow', 'on', true);
  select * into v_job from public.forge_import_jobs where id = p_job_id and organization_id = p_organization_id for update;
  if not found or v_job.status <> 'rolling_back' then
    raise exception 'This import isn''t being rolled back.' using errcode = '22023';
  end if;
  select count(*) into v_left from public.forge_import_rows where job_id = v_job.id and status in ('created','updated');
  if v_left > 0 then
    raise exception '% rows haven''t been rolled back yet.', v_left using errcode = '22023';
  end if;
  perform public.forge_import_recount(v_job.id);
  select * into v_job from public.forge_import_jobs where id = p_job_id;
  v_next := case when v_job.rollback_refused_count = 0 then 'rolled_back' else 'partially_rolled_back' end;
  update public.forge_import_jobs set status = v_next, rolled_back_at = now(), updated_at = now() where id = v_job.id;
  perform public.forge_import_log(p_organization_id, v_job.id, 'rolled_back',
    case when v_next = 'rolled_back' then 'Rolled back: ' || v_job.rolled_back_count || ' rows reversed'
      else 'Partly rolled back: ' || v_job.rolled_back_count || ' rows reversed, ' || v_job.rollback_refused_count || ' kept because other records depend on them' end,
    p_actor_user_id);
  return v_next;
end;
$$;

-- ---------------------------------------------------------------------------
-- Guards
-- ---------------------------------------------------------------------------

create or replace function public.forge_import_workflow_guard()
returns trigger
language plpgsql
as $$
begin
  if coalesce(current_setting('forge.import_workflow', true), '') <> 'on' and pg_trigger_depth() <= 1 then
    raise exception 'Imports change only through the Import Center workflow.' using errcode = '42501';
  end if;
  return coalesce(new, old);
end;
$$;

-- Once applied, a row's data and result are fixed; only rollback moves it on.
create or replace function public.forge_import_row_guard()
returns trigger
language plpgsql
as $$
begin
  if pg_trigger_depth() > 1 then
    return coalesce(new, old);
  end if;
  if tg_op = 'DELETE' then
    if old.status not in ('staged','invalid') then
      raise exception 'Applied import rows are kept.' using errcode = '42501';
    end if;
    return old;
  end if;
  if new.organization_id <> old.organization_id or new.job_id <> old.job_id or new.row_number <> old.row_number then
    raise exception 'An import row can''t move.' using errcode = '42501';
  end if;
  if old.status in ('created','updated','skipped','rolled_back','rollback_refused')
     and (new.raw is distinct from old.raw or new.mapped is distinct from old.mapped or new.target_id is distinct from old.target_id
          or new.before_data is distinct from old.before_data or new.after_data is distinct from old.after_data) then
    raise exception 'An applied import row can''t be changed.' using errcode = '42501';
  end if;
  if old.status in ('rolled_back','rollback_refused','skipped') and new.status <> old.status then
    raise exception 'This import row is final.' using errcode = '42501';
  end if;
  if old.status in ('created','updated') and new.status not in ('created','updated','rolled_back','rollback_refused') then
    raise exception 'An applied import row can only be rolled back.' using errcode = '42501';
  end if;
  return new;
end;
$$;

create or replace function public.forge_import_journal_guard()
returns trigger
language plpgsql
as $$
begin
  if pg_trigger_depth() > 1 then
    return coalesce(new, old);
  end if;
  raise exception 'The import journal can''t be changed.' using errcode = '42501';
end;
$$;

drop trigger if exists forge_import_jobs_workflow on public.forge_import_jobs;
create trigger forge_import_jobs_workflow before insert or update or delete on public.forge_import_jobs
for each row execute function public.forge_import_workflow_guard();
drop trigger if exists forge_import_rows_workflow on public.forge_import_rows;
create trigger forge_import_rows_workflow before insert or update or delete on public.forge_import_rows
for each row execute function public.forge_import_workflow_guard();
drop trigger if exists forge_import_rows_guard on public.forge_import_rows;
create trigger forge_import_rows_guard before update or delete on public.forge_import_rows
for each row execute function public.forge_import_row_guard();
drop trigger if exists forge_import_journal_guard on public.forge_import_journal;
create trigger forge_import_journal_guard before update or delete on public.forge_import_journal
for each row execute function public.forge_import_journal_guard();

-- Import files.
insert into storage.buckets (id, name, public, file_size_limit)
values ('forge-imports', 'forge-imports', false, 10485760)
on conflict (id) do update set public = false, file_size_limit = excluded.file_size_limit;

-- ---------------------------------------------------------------------------
-- Access: server only
-- ---------------------------------------------------------------------------

alter table public.forge_import_settings enable row level security;
alter table public.forge_import_profiles enable row level security;
alter table public.forge_import_jobs enable row level security;
alter table public.forge_import_rows enable row level security;
alter table public.forge_import_journal enable row level security;
revoke all on public.forge_import_settings, public.forge_import_profiles, public.forge_import_jobs, public.forge_import_rows, public.forge_import_journal from anon, authenticated;
grant all on public.forge_import_settings, public.forge_import_profiles, public.forge_import_jobs, public.forge_import_rows, public.forge_import_journal to service_role;

do $$
declare
  v_fn text;
begin
  foreach v_fn in array array[
    'forge_import_settings_for(uuid)',
    'forge_import_log(uuid, uuid, text, text, uuid, jsonb)',
    'forge_import_recount(uuid)',
    'forge_import_create_job(uuid, uuid, jsonb)',
    'forge_import_stage(uuid, uuid, uuid, jsonb, jsonb, jsonb)',
    'forge_import_transition(uuid, uuid, uuid, text, text)',
    'forge_import_record_row(uuid, uuid, uuid, text, text, uuid, jsonb, jsonb, text, text)',
    'forge_import_retry_row(uuid, uuid, uuid, uuid)',
    'forge_import_begin_rollback(uuid, uuid, uuid, text)',
    'forge_import_record_rollback(uuid, uuid, uuid, boolean, text)',
    'forge_import_finish_rollback(uuid, uuid, uuid)'
  ]
  loop
    execute format('revoke all on function public.%s from public, anon, authenticated', v_fn);
    execute format('grant execute on function public.%s to service_role', v_fn);
  end loop;
end;
$$;

revoke all on function public.forge_import_workflow_guard() from public, anon, authenticated;
revoke all on function public.forge_import_row_guard() from public, anon, authenticated;
revoke all on function public.forge_import_journal_guard() from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- Permissions (company-wide: an import writes across locations)
-- ---------------------------------------------------------------------------

insert into public.forge_permission_registry
  (permission_key, feature_key, name, description, permission_group, action, tenant_assignable, tenant_can_scope, default_scope, is_sensitive, requires_confirmation, audit_use, danger_level, sort_order)
values
  ('imports.view', 'import_center', 'View Import Center', 'See imports, their rows, results and history.', 'Import Center', 'view', true, false, 'organization', false, false, true, 'normal', 10),
  ('imports.run', 'import_center', 'Run Imports', 'Upload, map, validate and run imports for the records they may also manage.', 'Import Center', 'run', true, false, 'organization', true, true, true, 'sensitive', 20),
  ('imports.approve', 'import_center', 'Approve Imports', 'Approve large imports uploaded by someone else.', 'Import Center', 'approve', true, false, 'organization', true, true, true, 'sensitive', 30),
  ('imports.manage', 'import_center', 'Manage Import Center', 'Roll back imports, manage saved mappings and change the Import Center settings.', 'Import Center', 'manage', true, false, 'organization', true, true, true, 'critical', 40)
on conflict (permission_key) do update
set feature_key = excluded.feature_key, name = excluded.name, description = excluded.description, permission_group = excluded.permission_group,
    action = excluded.action, tenant_can_scope = excluded.tenant_can_scope, default_scope = excluded.default_scope,
    requires_confirmation = excluded.requires_confirmation, is_sensitive = excluded.is_sensitive, danger_level = excluded.danger_level,
    sort_order = excluded.sort_order, updated_at = now();

insert into public.forge_role_template_permissions (template_id, permission_id, allowed, scope)
select rt.id, p.id, true, 'organization'
from (values
  ('safety-manager', 'imports.view'), ('safety-manager', 'imports.run'), ('safety-manager', 'imports.approve'),
  ('company-admin', 'imports.view'), ('company-admin', 'imports.run'), ('company-admin', 'imports.approve'), ('company-admin', 'imports.manage')
) as v(template_key, permission_key)
join public.forge_role_templates rt on rt.template_key = v.template_key
join public.forge_permission_registry p on p.permission_key = v.permission_key
on conflict (template_id, permission_id) do update set allowed = true, scope = excluded.scope;

insert into public.forge_tenant_role_permissions (role_id, permission_id, allowed, scope)
select r.id, p.id, true, 'organization'
from (values
  ('company-administrator', 'imports.view'), ('company-administrator', 'imports.run'), ('company-administrator', 'imports.approve'), ('company-administrator', 'imports.manage'),
  ('company-owner', 'imports.view'), ('company-owner', 'imports.run'), ('company-owner', 'imports.approve'), ('company-owner', 'imports.manage')
) as v(role_key, permission_key)
join public.forge_tenant_roles r on r.role_key = v.role_key
join public.forge_permission_registry p on p.permission_key = v.permission_key
on conflict (role_id, permission_id) do update set allowed = true, scope = excluded.scope;
