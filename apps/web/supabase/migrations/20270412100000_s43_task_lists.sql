-- Port slice 43: subtasks and checklists on tasks, and what the copy of 1.0's tasks needs.
--
-- 1.0's tasks had two lists to tick off, subtasks and a checklist; 2.0's had neither. Both are kept in one table. The
-- server decides who may change them (tasks/itemActions.ts), so nobody reads or writes the table directly.
--
-- Calendar reminders copied before 1.0's tasks were are missing the task they are about. The copy may fill that in, and
-- nothing else.

create table if not exists public.forge_task_items (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  task_id uuid not null references public.forge_tasks(id) on delete cascade,
  kind text not null check (kind in ('subtask', 'checklist')),
  title text not null check (char_length(btrim(title)) between 1 and 500),
  sort_order integer not null default 0,
  done_at timestamptz,
  done_by uuid references auth.users(id) on delete set null,
  created_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint forge_task_items_done check (done_by is null or done_at is not null)
);

create index if not exists forge_task_items_task_idx on public.forge_task_items (task_id, kind, sort_order, created_at);
create index if not exists forge_task_items_org_idx on public.forge_task_items (organization_id);

create or replace function public.forge_task_item_guard()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if tg_op = 'UPDATE' and (new.organization_id <> old.organization_id or new.task_id <> old.task_id or new.kind <> old.kind) then
    raise exception 'An item stays on its task.' using errcode = '23514';
  end if;
  if not exists (select 1 from public.forge_tasks where id = new.task_id and organization_id = new.organization_id) then
    raise exception 'That task is not one of this company''s.' using errcode = '23514';
  end if;
  return new;
end;
$$;

drop trigger if exists forge_task_item_guard on public.forge_task_items;
create trigger forge_task_item_guard before insert or update on public.forge_task_items
  for each row execute function public.forge_task_item_guard();

alter table public.forge_task_items enable row level security;
revoke all on public.forge_task_items from public, anon, authenticated;
grant all on public.forge_task_items to service_role;
revoke all on function public.forge_task_item_guard() from public, anon, authenticated;

-- As 20270111100000_s31b_calendar_reminders.sql has it, but for the copy giving a reminder the task it was about.
create or replace function public.forge_calendar_reminder_guard()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if tg_op = 'UPDATE' and current_setting('forge.calendar_workflow', true) = 'on' and old.task_id is null and new.task_id is not null
     and to_jsonb(new) - 'task_id' = to_jsonb(old) - 'task_id'
     and exists (select 1 from public.forge_tasks where id = new.task_id and organization_id = new.organization_id) then
    return new;
  end if;
  new.updated_at := now();
  if new.event_id is not null and not exists (select 1 from public.forge_calendar_events where id = new.event_id and organization_id = new.organization_id) then
    raise exception 'That event is not one of this company''s.' using errcode = '23514';
  end if;
  if new.task_id is not null and not exists (select 1 from public.forge_tasks where id = new.task_id and organization_id = new.organization_id) then
    raise exception 'That task is not one of this company''s.' using errcode = '23514';
  end if;
  if tg_op = 'INSERT' then
    if new.status <> 'pending' and current_setting('forge.calendar_workflow', true) is distinct from 'on' then
      raise exception 'A new reminder is pending.' using errcode = '23514';
    end if;
    return new;
  end if;
  if new.organization_id <> old.organization_id or new.event_id is distinct from old.event_id or new.task_id is distinct from old.task_id or new.kind <> old.kind then
    raise exception 'A reminder stays with its company and what it is about.' using errcode = '23514';
  end if;
  if old.status = 'cancelled' then
    raise exception 'A cancelled reminder can''t be changed.' using errcode = '23514';
  end if;
  if old.status = 'sent' and new.status = 'pending' then
    raise exception 'A sent reminder can''t be sent again.' using errcode = '23514';
  end if;
  return new;
end;
$$;

-- Added to the modules the check already allows (as 20270173100000_s37a_fleet_1x_copy does), so a module another
-- migration added isn't dropped.
do $$
declare
  v_table regclass := to_regclass('forge_legacy_module_cutover');
  v_modules text[];
begin
  select array(
    select distinct module
    from (
      select unnest(string_to_array(btrim(q[1], '{}'), ',')) as module
      from pg_constraint c, regexp_matches(pg_get_constraintdef(c.oid), '''([^'']*)''', 'g') q
      where c.conrelid = v_table and c.conname = 'forge_legacy_module_cutover_module_check'
      union all
      select 'tasks'
    ) m
    order by module
  ) into v_modules;

  execute format('alter table %s drop constraint if exists forge_legacy_module_cutover_module_check', v_table);
  execute format('alter table %s add constraint forge_legacy_module_cutover_module_check check (module = any (%L::text[]))', v_table, v_modules);
end;
$$;
