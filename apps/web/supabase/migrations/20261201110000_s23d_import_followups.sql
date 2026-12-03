-- Port slice 23c (follow-ups): the scheduled worker for background imports (/api/imports/cron).
--
-- background_lease_until: while a worker pass holds a job, no other pass takes it (two overlapping cron calls never
--   apply the same rows at once). A pass that dies leaves the lease to run out.
-- forge_import_claim_background: take a job for one pass (lease of p_lease_seconds), marking its heartbeat.
-- forge_import_release_background: give the lease back at the end of the pass.
-- forge_import_stop_background: the worker hands a job back to the browser with the reason (for example the person
--   who started it lost the right to run it), written to the job's journal.

alter table public.forge_import_jobs add column if not exists background_lease_until timestamptz;

drop function if exists public.forge_import_claim_background(uuid, uuid, integer);

create or replace function public.forge_import_claim_background(p_organization_id uuid, p_job_id uuid, p_lease_seconds integer default 120)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
  v_id uuid;
begin
  perform set_config('forge.import_workflow', 'on', true);
  update public.forge_import_jobs
  set background_heartbeat_at = now(),
      background_lease_until = now() + make_interval(secs => least(greatest(coalesce(p_lease_seconds, 120), 1), 3600))
  where id = p_job_id and organization_id = p_organization_id and run_in_background and status in ('running','rolling_back')
    and (background_lease_until is null or background_lease_until < now())
  returning id into v_id;
  return v_id is not null;
end;
$$;

create or replace function public.forge_import_release_background(p_organization_id uuid, p_job_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  perform set_config('forge.import_workflow', 'on', true);
  update public.forge_import_jobs set background_lease_until = null
  where id = p_job_id and organization_id = p_organization_id and background_lease_until is not null;
end;
$$;

create or replace function public.forge_import_stop_background(p_organization_id uuid, p_job_id uuid, p_reason text)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_job public.forge_import_jobs;
  v_reason text := left(coalesce(nullif(btrim(coalesce(p_reason, '')), ''), 'stopped by the scheduled worker'), 1000);
begin
  perform set_config('forge.import_workflow', 'on', true);
  select * into v_job from public.forge_import_jobs where id = p_job_id and organization_id = p_organization_id for update;
  if not found then
    raise exception 'Import not found.' using errcode = 'P0002';
  end if;
  if not v_job.run_in_background then
    return;
  end if;
  update public.forge_import_jobs set run_in_background = false, background_lease_until = null, updated_at = now() where id = v_job.id;
  perform public.forge_import_log(p_organization_id, v_job.id, 'background', 'Background run stopped: ' || v_reason, null,
    jsonb_build_object('reason', v_reason, 'by', 'scheduled worker'));
end;
$$;

do $$
declare
  v_fn text;
begin
  foreach v_fn in array array[
    'forge_import_claim_background(uuid, uuid, integer)',
    'forge_import_release_background(uuid, uuid)',
    'forge_import_stop_background(uuid, uuid, text)'
  ]
  loop
    execute format('revoke all on function public.%s from public, anon, authenticated', v_fn);
    execute format('grant execute on function public.%s to service_role', v_fn);
  end loop;
end;
$$;
