-- Port slice 23c: Import Center follow-ups.
--
-- 1. Malware scan gate (1.0 packages/imports/src/security: malware.ts, gate.ts). Every uploaded file is scanned before
--    it can be mapped: the built-in checks (EICAR test signature, binary content in a CSV, macros, external links,
--    zip bombs and unsafe paths in a workbook) and, when the company's server has one configured, ClamAV. The verdict is
--    kept on the job:
--      clean       -> the job goes on as before;
--      infected / suspicious -> the job is quarantined: it can't be mapped, run or overridden, and the app deletes the file;
--      failed      -> the scanner couldn't decide (timeout, scanner down). Fail closed: the job waits until someone with
--                     imports.manage, other than the uploader, overrides it with a note (1.0's OVERRIDE_APPROVED).
--    Jobs from before this migration were CSV text checked at upload; they are marked 'clean' by 'legacy-upload-check'.
-- 2. Excel workbooks: the job records the file format (csv or xlsx) and the sheet read.
-- 3. Background runs: a job (or its rollback) can be left to the scheduled worker (/api/imports/cron), which keeps
--    applying batches as the person who started it. run_by records who started the run.

alter table public.forge_import_jobs
  add column if not exists file_format text not null default 'csv' check (file_format in ('csv','xlsx')),
  add column if not exists sheet_name text check (sheet_name is null or char_length(sheet_name) <= 120),
  add column if not exists scan_verdict text not null default 'clean' check (scan_verdict in ('clean','infected','suspicious','failed','overridden')),
  add column if not exists scan_engine text,
  add column if not exists scan_detail text,
  add column if not exists scanned_at timestamptz,
  add column if not exists scan_override_by uuid references auth.users(id) on delete set null,
  add column if not exists scan_override_at timestamptz,
  add column if not exists scan_override_note text,
  add column if not exists run_by uuid references auth.users(id) on delete set null,
  add column if not exists run_in_background boolean not null default false,
  add column if not exists background_heartbeat_at timestamptz;

update public.forge_import_jobs set scan_engine = 'legacy-upload-check', scanned_at = coalesce(scanned_at, created_at)
where scan_engine is null;

alter table public.forge_import_jobs drop constraint if exists forge_import_jobs_status_check;
alter table public.forge_import_jobs add constraint forge_import_jobs_status_check check (status in (
  'uploaded','validated','awaiting_approval','approved','running','completed','completed_with_errors','failed',
  'rolling_back','rolled_back','partially_rolled_back','canceled','quarantined'));

create index if not exists forge_import_jobs_background_idx on public.forge_import_jobs (status) where run_in_background and status in ('running','rolling_back');

-- Start a job for an uploaded file, with its scan result.
-- p_data adds: file_format, sheet_name, scan_verdict ('clean' | 'infected' | 'suspicious' | 'failed'), scan_engine, scan_detail.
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
  v_format text := coalesce(nullif(p_data->>'file_format', ''), 'csv');
  v_verdict text := nullif(p_data->>'scan_verdict', '');
  v_engine text := nullif(btrim(coalesce(p_data->>'scan_engine', '')), '');
  v_detail text := left(nullif(btrim(coalesce(p_data->>'scan_detail', '')), ''), 500);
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
  if v_format not in ('csv','xlsx') then
    raise exception 'Upload a CSV file or an Excel workbook (.xlsx).' using errcode = '22023';
  end if;
  if v_verdict is null or v_verdict not in ('clean','infected','suspicious','failed') or v_engine is null then
    raise exception 'The file must be scanned before it is imported.' using errcode = '22023';
  end if;
  if v_path is not null and v_path not like p_organization_id::text || '/%' then
    raise exception 'That file doesn''t belong to this company.' using errcode = '22023';
  end if;
  if v_verdict in ('infected','suspicious') then
    v_path := null; -- the app deletes the file; the job only keeps the evidence
  end if;
  perform pg_advisory_xact_lock(hashtext('forge_import_number:' || p_organization_id::text));
  select 'IMP-' || to_char(now(), 'YYYY') || '-' || lpad((coalesce(max(substring(job_number from 10)::integer), 0) + 1)::text, 4, '0') into v_number
  from public.forge_import_jobs where organization_id = p_organization_id and job_number like 'IMP-' || to_char(now(), 'YYYY') || '-%';
  insert into public.forge_import_jobs (organization_id, job_number, import_type, status, file_name, storage_path, file_sha256, file_bytes, headers,
    profile_id, file_format, sheet_name, scan_verdict, scan_engine, scan_detail, scanned_at, created_by)
  values (p_organization_id, v_number, v_type, case when v_verdict in ('infected','suspicious') then 'quarantined' else 'uploaded' end,
    v_name, v_path, nullif(p_data->>'file_sha256', ''), nullif(p_data->>'file_bytes', '')::integer,
    coalesce(array(select jsonb_array_elements_text(coalesce(p_data->'headers', '[]'::jsonb))), '{}'),
    nullif(p_data->>'profile_id', '')::uuid, v_format, nullif(btrim(coalesce(p_data->>'sheet_name', '')), ''),
    v_verdict, v_engine, v_detail, now(), p_actor_user_id)
  returning id into v_id;
  perform public.forge_import_log(p_organization_id, v_id, 'uploaded', 'Uploaded ' || v_name, p_actor_user_id,
    jsonb_build_object('file_sha256', p_data->>'file_sha256', 'file_bytes', p_data->>'file_bytes', 'file_format', v_format, 'sheet_name', p_data->>'sheet_name'));
  perform public.forge_import_log(p_organization_id, v_id, 'scanned',
    case v_verdict
      when 'clean' then 'Scanned: clean'
      when 'failed' then 'Scan didn''t finish: ' || coalesce(v_detail, 'no verdict') || '. A manager must review the file before it is imported.'
      else 'Quarantined: ' || coalesce(v_detail, v_verdict) || '. The file was deleted.'
    end, p_actor_user_id, jsonb_build_object('verdict', v_verdict, 'engine', v_engine, 'detail', v_detail));
  return v_id;
end;
$$;

-- A file the scanner couldn't decide on is released by a manager other than the uploader, with a note.
create or replace function public.forge_import_scan_override(p_organization_id uuid, p_actor_user_id uuid, p_job_id uuid, p_note text)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_job public.forge_import_jobs;
  v_note text := nullif(btrim(coalesce(p_note, '')), '');
begin
  perform set_config('forge.import_workflow', 'on', true);
  select * into v_job from public.forge_import_jobs where id = p_job_id and organization_id = p_organization_id for update;
  if not found then
    raise exception 'Import not found.' using errcode = 'P0002';
  end if;
  if v_job.scan_verdict in ('infected','suspicious') or v_job.status = 'quarantined' then
    raise exception 'A quarantined file can''t be released. Upload a clean copy.' using errcode = '22023';
  end if;
  if v_job.scan_verdict <> 'failed' then
    raise exception 'This file doesn''t need a scan review.' using errcode = '22023';
  end if;
  if v_job.created_by = p_actor_user_id then
    raise exception 'Someone other than the person who uploaded the file must review it.' using errcode = '42501';
  end if;
  if v_note is null then
    raise exception 'Say why the file is safe to import.' using errcode = '22023';
  end if;
  update public.forge_import_jobs set scan_verdict = 'overridden', scan_override_by = p_actor_user_id, scan_override_at = now(),
    scan_override_note = v_note, updated_at = now()
  where id = v_job.id;
  perform public.forge_import_log(p_organization_id, v_job.id, 'scan_override', 'Released after scan review: ' || v_note, p_actor_user_id);
end;
$$;

-- Hand a running import (or its rollback) to the scheduled worker, or take it back.
create or replace function public.forge_import_set_background(p_organization_id uuid, p_actor_user_id uuid, p_job_id uuid, p_on boolean)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_job public.forge_import_jobs;
begin
  perform set_config('forge.import_workflow', 'on', true);
  select * into v_job from public.forge_import_jobs where id = p_job_id and organization_id = p_organization_id for update;
  if not found then
    raise exception 'Import not found.' using errcode = 'P0002';
  end if;
  if coalesce(p_on, false) and v_job.status not in ('running','rolling_back') then
    raise exception 'Only a running import or rollback can be left to run in the background.' using errcode = '22023';
  end if;
  if v_job.run_in_background = coalesce(p_on, false) then
    return;
  end if;
  update public.forge_import_jobs set run_in_background = coalesce(p_on, false), updated_at = now() where id = v_job.id;
  perform public.forge_import_log(p_organization_id, v_job.id, 'background',
    case when p_on then 'Left to run in the background' else 'Background run stopped' end, p_actor_user_id);
end;
$$;

-- The worker marks each pass so a stuck job is visible.
create or replace function public.forge_import_heartbeat(p_organization_id uuid, p_job_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  perform set_config('forge.import_workflow', 'on', true);
  update public.forge_import_jobs set background_heartbeat_at = now()
  where id = p_job_id and organization_id = p_organization_id;
end;
$$;

-- Validation needs a clean (or reviewed) file.
create or replace function public.forge_import_scan_guard()
returns trigger
language plpgsql
as $$
begin
  if new.status is distinct from old.status and new.status in ('validated','awaiting_approval','approved','running')
     and new.scan_verdict not in ('clean','overridden') then
    raise exception 'This file hasn''t passed its malware scan.' using errcode = '42501';
  end if;
  if old.status = 'quarantined' and new.status is distinct from old.status then
    raise exception 'A quarantined import stays quarantined.' using errcode = '42501';
  end if;
  if new.status <> 'quarantined' and new.scan_verdict in ('infected','suspicious') then
    raise exception 'An infected file is quarantined.' using errcode = '42501';
  end if;
  if new.status in ('running','rolling_back') is false then
    new.run_in_background := false;
  end if;
  return new;
end;
$$;

drop trigger if exists forge_import_jobs_scan_guard on public.forge_import_jobs;
create trigger forge_import_jobs_scan_guard before update on public.forge_import_jobs
for each row execute function public.forge_import_scan_guard();

-- forge_import_stage keeps its checks; it also refuses a file that hasn't passed its scan (the trigger above backs it up).
create or replace function public.forge_import_stage_scan_check()
returns trigger
language plpgsql
as $$
begin
  if exists (select 1 from public.forge_import_jobs j where j.id = new.job_id and j.scan_verdict not in ('clean','overridden')) then
    raise exception 'This file hasn''t passed its malware scan.' using errcode = '42501';
  end if;
  return new;
end;
$$;

drop trigger if exists forge_import_rows_scan_check on public.forge_import_rows;
create trigger forge_import_rows_scan_check before insert on public.forge_import_rows
for each row execute function public.forge_import_stage_scan_check();

-- Record who started the run (the background worker acts as that person).
create or replace function public.forge_import_set_run_by()
returns trigger
language plpgsql
as $$
begin
  if new.status = 'running' and old.status is distinct from 'running' and old.status in ('validated','approved') then
    new.run_by := coalesce(nullif(current_setting('forge.import_actor', true), '')::uuid, new.run_by, new.created_by);
  end if;
  return new;
end;
$$;

drop trigger if exists forge_import_jobs_run_by on public.forge_import_jobs;
create trigger forge_import_jobs_run_by before update on public.forge_import_jobs
for each row execute function public.forge_import_set_run_by();

-- forge_import_transition passes its actor to the trigger above.
do $$
declare
  v_src text;
begin
  select pg_get_functiondef('public.forge_import_transition(uuid, uuid, uuid, text, text)'::regprocedure) into v_src;
  if position('forge.import_actor' in v_src) = 0 then
    v_src := replace(v_src,
      'perform set_config(''forge.import_workflow'', ''on'', true);',
      'perform set_config(''forge.import_workflow'', ''on'', true);
  perform set_config(''forge.import_actor'', coalesce(p_actor_user_id::text, ''''), true);');
    execute v_src;
  end if;
end;
$$;

do $$
declare
  v_fn text;
begin
  foreach v_fn in array array[
    'forge_import_create_job(uuid, uuid, jsonb)',
    'forge_import_scan_override(uuid, uuid, uuid, text)',
    'forge_import_set_background(uuid, uuid, uuid, boolean)',
    'forge_import_heartbeat(uuid, uuid)'
  ]
  loop
    execute format('revoke all on function public.%s from public, anon, authenticated', v_fn);
    execute format('grant execute on function public.%s to service_role', v_fn);
  end loop;
end;
$$;

revoke all on function public.forge_import_scan_guard() from public, anon, authenticated;
revoke all on function public.forge_import_stage_scan_check() from public, anon, authenticated;
revoke all on function public.forge_import_set_run_by() from public, anon, authenticated;
