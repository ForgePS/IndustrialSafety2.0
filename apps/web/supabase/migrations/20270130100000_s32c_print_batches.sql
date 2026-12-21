-- Port slice 32c: Labels & Printing, part three (printing from records, and print batches).
--
-- 1.0's Print Label button printed a record's label from the module (industrial-web forge-print-button.tsx and
-- forge-print-dialog.tsx); several records at once made a print batch (industrial_print_batches): one job per label,
-- with counts of printed and failed labels, and optionally stopping at the first failure. This part carries that over:
--   - Jobs say which kind of record they came from (record_type, next to 32b's source_module and source_record_id).
--   - A batch counts its jobs as they finish. Its status follows: printing, then completed, partly printed or failed
--     (or cancelled). With stop on failure, a failed label cancels the batch's labels the bridge hasn't collected.
-- See docs/PORT_S32_LABELS_PRINTING.md.

create table if not exists public.forge_print_batches (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  printer_id uuid references public.forge_printers(id) on delete set null,
  location_id uuid references public.locations(id) on delete set null,
  name text not null check (length(btrim(name)) between 1 and 300),
  source_module text check (source_module is null or length(source_module) <= 64),
  record_type text check (record_type is null or length(record_type) <= 64),
  copies_per_item integer not null default 1 check (copies_per_item between 1 and 100),
  stop_on_fail boolean not null default false,
  total_jobs integer not null default 0 check (total_jobs between 0 and 200),
  completed_jobs integer not null default 0 check (completed_jobs >= 0),
  failed_jobs integer not null default 0 check (failed_jobs >= 0),
  cancelled_jobs integer not null default 0 check (cancelled_jobs >= 0),
  status text not null default 'QUEUED' check (status in ('QUEUED', 'PRINTING', 'COMPLETED', 'PARTIAL', 'FAILED', 'CANCELLED')),
  requested_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  finished_at timestamptz
);

create index if not exists forge_print_batches_org_idx on public.forge_print_batches (organization_id, created_at desc);

comment on table public.forge_print_batches is
  'Port slice 32c: several records'' labels printed at once (1.0 industrial_print_batches). Counts follow its jobs.';

alter table public.forge_print_jobs add column if not exists batch_id uuid references public.forge_print_batches(id) on delete set null;
alter table public.forge_print_jobs add column if not exists batch_index integer check (batch_index is null or batch_index between 1 and 200);
alter table public.forge_print_jobs add column if not exists record_type text check (record_type is null or length(record_type) <= 64);

create index if not exists forge_print_jobs_batch_idx on public.forge_print_jobs (batch_id, batch_index) where batch_id is not null;

-- 32b's rules, with the batch among the links a finished job loses when the row behind it is deleted.
create or replace function public.forge_print_job_rules()
returns trigger
language plpgsql
set search_path = public
as $$
declare
  v_now timestamptz := now();
  v_links text[] := array['printer_id', 'bridge_id', 'location_id', 'template_id', 'template_version_id', 'reprint_of_id', 'requested_by', 'cancelled_by', 'batch_id'];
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
      and (new.reprint_of_id is null or new.reprint_of_id = old.reprint_of_id)
      and (new.batch_id is null or new.batch_id = old.batch_id) then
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

-- A job's batch is set when it's made and doesn't change (it is cleared only when the batch is deleted).
create or replace function public.forge_print_job_batch_fixed()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if new.batch_id is not null and new.batch_id is distinct from old.batch_id then
    raise exception 'A print job stays in its batch.' using errcode = '23514';
  end if;

  if new.batch_index is distinct from old.batch_index or new.record_type is distinct from old.record_type then
    raise exception 'A print job''s place in its batch and its record don''t change.' using errcode = '23514';
  end if;

  return new;
end;
$$;

drop trigger if exists forge_print_job_batch_fixed on public.forge_print_jobs;
create trigger forge_print_job_batch_fixed
  before update of batch_id, batch_index, record_type on public.forge_print_jobs
  for each row execute function public.forge_print_job_batch_fixed();

-- Counts a batch's jobs and sets its status.
create or replace function public.forge_print_batch_refresh(p_batch_id uuid)
returns void
language plpgsql
set search_path = public
as $$
declare
  v_total integer;
  v_done integer;
  v_failed integer;
  v_cancelled integer;
  v_started integer;
  v_status text;
begin
  select count(*),
         count(*) filter (where status in ('COMPLETED', 'SENT_TO_PRINTER')),
         count(*) filter (where status in ('FAILED', 'EXPIRED')),
         count(*) filter (where status = 'CANCELLED'),
         count(*) filter (where status not in ('CREATED', 'RENDERING', 'QUEUED', 'BRIDGE_ASSIGNED'))
  into v_total, v_done, v_failed, v_cancelled, v_started
  from public.forge_print_jobs
  where batch_id = p_batch_id;

  v_status := case
    when v_total = 0 then 'QUEUED'
    when v_done + v_failed + v_cancelled < v_total then case when v_started > 0 then 'PRINTING' else 'QUEUED' end
    when v_done = v_total then 'COMPLETED'
    when v_done = 0 and v_failed = 0 then 'CANCELLED'
    when v_done = 0 then 'FAILED'
    else 'PARTIAL'
  end;

  update public.forge_print_batches
  set total_jobs = v_total,
      completed_jobs = v_done,
      failed_jobs = v_failed,
      cancelled_jobs = v_cancelled,
      status = v_status,
      updated_at = now(),
      finished_at = case when v_status in ('COMPLETED', 'PARTIAL', 'FAILED', 'CANCELLED') then coalesce(finished_at, now()) else null end
  where id = p_batch_id;
end;
$$;

create or replace function public.forge_print_job_batch_status()
returns trigger
language plpgsql
set search_path = public
as $$
declare
  v_stop boolean;
  v_job record;
begin
  if new.batch_id is null then
    return null;
  end if;

  -- Stop on failure: the labels the bridge hasn't collected are cancelled.
  if tg_op = 'UPDATE' and new.status in ('FAILED', 'EXPIRED') and old.status is distinct from new.status then
    select stop_on_fail into v_stop from public.forge_print_batches where id = new.batch_id;

    if v_stop then
      for v_job in
        update public.forge_print_jobs
        set status = 'CANCELLED', cancel_reason = 'An earlier label in the batch failed.'
        where batch_id = new.batch_id and id <> new.id and status in ('CREATED', 'RENDERING', 'QUEUED', 'BRIDGE_ASSIGNED')
        returning id, organization_id
      loop
        insert into public.forge_print_job_events (organization_id, job_id, event, status, message, source)
        values (v_job.organization_id, v_job.id, 'job.cancelled', 'CANCELLED', 'An earlier label in the batch failed.', 'system');
      end loop;
    end if;
  end if;

  perform public.forge_print_batch_refresh(new.batch_id);

  return null;
end;
$$;

drop trigger if exists forge_print_job_batch_status on public.forge_print_jobs;
create trigger forge_print_job_batch_status
  after insert or update of status on public.forge_print_jobs
  for each row execute function public.forge_print_job_batch_status();

alter table public.forge_print_batches enable row level security;
revoke all on public.forge_print_batches from anon, authenticated;
grant all on public.forge_print_batches to service_role;

revoke all on function public.forge_print_job_batch_fixed() from public, anon, authenticated;
revoke all on function public.forge_print_job_batch_status() from public, anon, authenticated;
revoke all on function public.forge_print_batch_refresh(uuid) from public, anon, authenticated;
grant execute on function public.forge_print_batch_refresh(uuid) to service_role;
