-- Port slice 31b: reminders (calendar events and tasks).
--
-- 1.0 had reminders (legacy/forge-platform: industrial_reminders, /modules/reminders): a title, a time, in-app, email
-- or both, the people to remind, linked to a calendar event or a task. Making an event added a reminder for its maker
-- 15 minutes before (or at the minutes chosen). A sweep run when someone opened the reminders sent the due ones. This
-- carries it over, and fixes:
--   - A reminder before an event goes off before every time a repeating event happens. 1.0 worked out one time, before
--     the first, so a weekly meeting was reminded once.
--   - Changing an event's time moves its reminders (1.0 left them at the old time); cancelling the event cancels them.
--   - Reminders are sent every five minutes by the platform scheduler (/api/calendar/cron), not only when someone
--     happened to open the page; one missed while the server was down is still sent if the event hasn't ended.
--   - A reminder can also stand on its own, with a title, as 2.0's Reminders page lists "personal" reminders.
-- Two kinds:
--   before: minutes before each time the event starts (event required). next_at and occurrence_at are the next
--           reminder and the event time it is for, worked out by the server in the company's time zone.
--   at:     a set time (next_at), about an event, a task or just its title.
--
-- The 1.0 copy (31c) sets forge.calendar_workflow to bring sent and cancelled reminders in as they were.
--
-- Changes are made by the server (service role) after checking the person's rights; the table has row security and no
-- grants to signed-in users.

create table if not exists public.forge_calendar_reminders (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  event_id uuid references public.forge_calendar_events(id) on delete cascade,
  task_id uuid references public.forge_tasks(id) on delete cascade,
  title text check (title is null or char_length(btrim(title)) between 1 and 200),
  kind text not null check (kind in ('before', 'at')),
  offset_minutes integer check (offset_minutes between 0 and 525600),
  next_at timestamptz,
  occurrence_at timestamptz,
  channel text not null default 'in_app' check (channel in ('in_app', 'email', 'both')),
  recipient_user_ids uuid[] not null check (cardinality(recipient_user_ids) between 1 and 50),
  status text not null default 'pending' check (status in ('pending', 'sent', 'cancelled')),
  sent_count integer not null default 0 check (sent_count >= 0),
  last_sent_at timestamptz,
  created_by uuid,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  cancelled_at timestamptz,
  cancelled_by uuid,
  constraint forge_calendar_reminders_kind check (
    (kind = 'before' and event_id is not null and offset_minutes is not null)
    or (kind = 'at' and offset_minutes is null and (event_id is not null or task_id is not null or title is not null))
  ),
  constraint forge_calendar_reminders_pending check (status <> 'pending' or next_at is not null),
  constraint forge_calendar_reminders_cancelled check ((status = 'cancelled') = (cancelled_at is not null))
);

comment on table public.forge_calendar_reminders is 'Port slice 31b: reminders before calendar events (each time a repeating event happens) or at a set time, about an event, a task or on their own.';

create index if not exists forge_calendar_reminders_due on public.forge_calendar_reminders (next_at) where status = 'pending';
create index if not exists forge_calendar_reminders_event on public.forge_calendar_reminders (event_id) where event_id is not null;
create index if not exists forge_calendar_reminders_task on public.forge_calendar_reminders (task_id) where task_id is not null;
create index if not exists forge_calendar_reminders_people on public.forge_calendar_reminders using gin (recipient_user_ids);
create index if not exists forge_calendar_reminders_org on public.forge_calendar_reminders (organization_id, created_at desc);

-- The event and task must be the company's; a reminder stays with its company and what it is about; a sent or
-- cancelled reminder is kept as it was (except that a cancelled one can't come back).
create or replace function public.forge_calendar_reminder_guard()
returns trigger
language plpgsql
set search_path = public
as $$
begin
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

drop trigger if exists forge_calendar_reminder_guard on public.forge_calendar_reminders;
create trigger forge_calendar_reminder_guard
  before insert or update on public.forge_calendar_reminders
  for each row execute function public.forge_calendar_reminder_guard();

-- Cancelling an event cancels its pending reminders (as 1.0 did).
create or replace function public.forge_calendar_event_reminders_cancelled()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if new.archived_at is not null and old.archived_at is null then
    update public.forge_calendar_reminders
    set status = 'cancelled', next_at = null, cancelled_at = now(), cancelled_by = new.archived_by
    where event_id = new.id and status = 'pending';
  end if;
  return new;
end;
$$;

drop trigger if exists forge_calendar_event_reminders_cancelled on public.forge_calendar_events;
create trigger forge_calendar_event_reminders_cancelled
  after update of archived_at on public.forge_calendar_events
  for each row execute function public.forge_calendar_event_reminders_cancelled();

alter table public.forge_calendar_reminders enable row level security;
revoke all on public.forge_calendar_reminders from anon, authenticated;
grant all on public.forge_calendar_reminders to service_role;
revoke all on function public.forge_calendar_reminder_guard() from public, anon, authenticated;
revoke all on function public.forge_calendar_event_reminders_cancelled() from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- Menu: Reminders goes live, for everyone with the calendar
-- ---------------------------------------------------------------------------

update public.forge_feature_registry
set description = 'Reminders before calendar events (each time they happen) or at a set time, about an event, a task or on their own, in the app, by email or both.',
    updated_at = now()
where feature_key = 'reminders';

update public.forge_experience_elements
set default_description = 'Your reminders, and the ones you set for others.',
    settings = coalesce(settings, '{}'::jsonb) || '{"route_live": true, "required_permission": "calendar.view"}'::jsonb,
    updated_at = now()
where element_key = 'nav.reminders';
