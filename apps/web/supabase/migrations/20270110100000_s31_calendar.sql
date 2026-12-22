-- Port slice 31a: the company calendar (events and categories).
--
-- 1.0 had a safety calendar (legacy/forge-platform: industrial_calendar_events, industrial_calendar_categories,
-- /modules/calendar): events with a category and an optional site, all-day or timed, repeating daily, weekly or
-- monthly until a day or for a number of times, optionally linked to a task. This carries it over, and fixes:
--   - Events at a location are seen and changed only by people whose calendar rights reach it. 1.0 showed every
--     event to everyone with industrial access, and let all of them change any event. An event with no location is
--     the whole company's: everyone with the calendar sees it, and only company-wide calendar managers change it.
--   - Repeats are worked out in the company's time zone (src/lib/forgeCalendarRules.ts), so a weekly 9:00 meeting
--     stays at 9:00 after a daylight saving change, and a monthly event on the 31st falls on the last day of shorter
--     months. 1.0 used the server's clock, and Jan 31 repeated on Mar 3.
--   - The category, task and location must be the company's own (1.0 checked the category and task, not the site).
--   - Every company gets 1.0's eight starting categories once (forge_calendar_default_categories). 1.0 made them again
--     whenever none were active, so archiving them all brought them back.
-- Reminders (the calendar's and tasks') follow in 31b.
--
-- Changes are made by the server (service role) after checking the person's rights; the tables have row security and
-- no grants to signed-in users.

-- ---------------------------------------------------------------------------
-- Tables
-- ---------------------------------------------------------------------------

create table if not exists public.forge_calendar_categories (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  name text not null check (char_length(btrim(name)) between 1 and 120),
  color text not null default '#696cff' check (color ~ '^#[0-9a-f]{6}$'),
  sort_order integer not null default 100 check (sort_order between 0 and 10000),
  created_by uuid,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  archived_at timestamptz,
  archived_by uuid
);

create unique index if not exists forge_calendar_categories_name_key
  on public.forge_calendar_categories (organization_id, lower(btrim(name))) where archived_at is null;
create index if not exists forge_calendar_categories_org_idx on public.forge_calendar_categories (organization_id, sort_order);

-- One event (the first occurrence of a repeating one). An all-day event runs from local midnight on its first day to
-- local midnight after its last. repeat_until is the last local day it can happen on.
create table if not exists public.forge_calendar_events (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  location_id uuid references public.locations(id),
  category_id uuid references public.forge_calendar_categories(id) on delete set null,
  task_id uuid references public.forge_tasks(id) on delete set null,
  title text not null check (char_length(btrim(title)) between 1 and 500),
  description text check (description is null or char_length(description) <= 5000),
  starts_at timestamptz not null,
  ends_at timestamptz not null,
  all_day boolean not null default false,
  repeat text not null default 'none' check (repeat in ('none', 'daily', 'weekly', 'monthly')),
  repeat_until date,
  repeat_count integer check (repeat_count between 1 and 366),
  created_by uuid,
  updated_by uuid,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  archived_at timestamptz,
  archived_by uuid,
  constraint forge_calendar_events_order check (ends_at >= starts_at),
  constraint forge_calendar_events_length check (ends_at - starts_at <= interval '366 days'),
  constraint forge_calendar_events_repeat_limits check (repeat <> 'none' or (repeat_until is null and repeat_count is null))
);

create index if not exists forge_calendar_events_range_idx on public.forge_calendar_events (organization_id, starts_at) where archived_at is null;
create index if not exists forge_calendar_events_repeating_idx on public.forge_calendar_events (organization_id) where archived_at is null and repeat <> 'none';
create index if not exists forge_calendar_events_task_idx on public.forge_calendar_events (task_id) where task_id is not null;
create index if not exists forge_calendar_events_category_idx on public.forge_calendar_events (category_id) where category_id is not null;

-- ---------------------------------------------------------------------------
-- Guards
-- ---------------------------------------------------------------------------

-- The location, category and task are the event's own company's; a category newly chosen is not archived.
create or replace function public.forge_calendar_event_guard()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  new.updated_at := now();
  if new.location_id is not null and not exists (select 1 from public.locations where id = new.location_id and organization_id = new.organization_id) then
    raise exception 'That location is not one of this company''s.' using errcode = '23514';
  end if;
  if new.category_id is not null
     and (tg_op = 'INSERT' or new.category_id is distinct from old.category_id)
     and not exists (select 1 from public.forge_calendar_categories where id = new.category_id and organization_id = new.organization_id and archived_at is null) then
    raise exception 'That category is not one of this company''s.' using errcode = '23514';
  end if;
  if new.task_id is not null and not exists (select 1 from public.forge_tasks where id = new.task_id and organization_id = new.organization_id) then
    raise exception 'That task is not one of this company''s.' using errcode = '23514';
  end if;
  if tg_op = 'UPDATE' and new.organization_id <> old.organization_id then
    raise exception 'An event stays with its company.' using errcode = '23514';
  end if;
  return new;
end;
$$;

drop trigger if exists forge_calendar_event_guard on public.forge_calendar_events;
create trigger forge_calendar_event_guard
  before insert or update on public.forge_calendar_events
  for each row execute function public.forge_calendar_event_guard();

-- Archiving a category takes it off its events (as 1.0 did); a category stays with its company.
create or replace function public.forge_calendar_category_guard()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  new.updated_at := now();
  if tg_op = 'UPDATE' and new.organization_id <> old.organization_id then
    raise exception 'A category stays with its company.' using errcode = '23514';
  end if;
  return new;
end;
$$;

drop trigger if exists forge_calendar_category_guard on public.forge_calendar_categories;
create trigger forge_calendar_category_guard
  before insert or update on public.forge_calendar_categories
  for each row execute function public.forge_calendar_category_guard();

create or replace function public.forge_calendar_category_archived()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if new.archived_at is not null and old.archived_at is null then
    update public.forge_calendar_events set category_id = null where category_id = new.id;
  end if;
  return new;
end;
$$;

drop trigger if exists forge_calendar_category_archived on public.forge_calendar_categories;
create trigger forge_calendar_category_archived
  after update of archived_at on public.forge_calendar_categories
  for each row execute function public.forge_calendar_category_archived();

-- 1.0's eight starting categories, once per company: nothing is added when the company has ever had a category.
create or replace function public.forge_calendar_default_categories(p_organization_id uuid)
returns integer
language plpgsql
set search_path = public
as $$
declare
  v_added integer;
begin
  perform pg_advisory_xact_lock(hashtextextended('forge_calendar_default_categories:' || p_organization_id::text, 0));
  if exists (select 1 from public.forge_calendar_categories where organization_id = p_organization_id) then
    return 0;
  end if;
  insert into public.forge_calendar_categories (organization_id, name, color, sort_order)
  values
    (p_organization_id, 'General', '#696cff', 10),
    (p_organization_id, 'Meeting', '#03c3ec', 20),
    (p_organization_id, 'Training', '#71dd37', 30),
    (p_organization_id, 'Inspection', '#ffab00', 40),
    (p_organization_id, 'Safety', '#ff3e1d', 50),
    (p_organization_id, 'Compliance', '#8592a3', 60),
    (p_organization_id, 'Maintenance', '#233446', 70),
    (p_organization_id, 'Deadline', '#e83e8c', 80);
  get diagnostics v_added = row_count;
  return v_added;
end;
$$;

-- ---------------------------------------------------------------------------
-- No direct access
-- ---------------------------------------------------------------------------

alter table public.forge_calendar_categories enable row level security;
alter table public.forge_calendar_events enable row level security;
revoke all on public.forge_calendar_categories from anon, authenticated;
revoke all on public.forge_calendar_events from anon, authenticated;
grant all on public.forge_calendar_categories to service_role;
grant all on public.forge_calendar_events to service_role;

revoke all on function public.forge_calendar_default_categories(uuid) from public, anon, authenticated;
grant execute on function public.forge_calendar_default_categories(uuid) to service_role;
revoke all on function public.forge_calendar_event_guard() from public, anon, authenticated;
revoke all on function public.forge_calendar_category_guard() from public, anon, authenticated;
revoke all on function public.forge_calendar_category_archived() from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- Menu and permissions
-- ---------------------------------------------------------------------------

update public.forge_feature_registry
set description = 'Company safety calendar: meetings, training, inspections and deadlines, by category and location, repeating daily, weekly or monthly, with the tasks due.',
    updated_at = now()
where feature_key = 'calendar';

update public.forge_experience_elements
set default_description = 'The company safety calendar, with the tasks due.',
    settings = coalesce(settings, '{}'::jsonb) || '{"route_live": true, "required_permission": "calendar.view"}'::jsonb,
    updated_at = now()
where element_key = 'nav.calendar';

insert into public.forge_permission_registry
  (permission_key, feature_key, name, description, permission_group, action, tenant_assignable, tenant_can_scope, default_scope, is_sensitive, requires_confirmation, audit_use, danger_level, sort_order)
values
  ('calendar.view', 'calendar', 'View Calendar', 'See the company''s events and those at the locations the scope reaches.', 'Calendar', 'view', true, true, 'location', false, false, true, 'normal', 10),
  ('calendar.manage', 'calendar', 'Manage Calendar', 'Add, change and cancel events at the locations the scope reaches. At company-wide scope, also the company''s own events and the categories.', 'Calendar', 'manage', true, true, 'location', false, false, true, 'normal', 20)
on conflict (permission_key) do update
set feature_key = excluded.feature_key, name = excluded.name, description = excluded.description, permission_group = excluded.permission_group,
    action = excluded.action, tenant_can_scope = excluded.tenant_can_scope, default_scope = excluded.default_scope,
    is_sensitive = excluded.is_sensitive, danger_level = excluded.danger_level, sort_order = excluded.sort_order, updated_at = now();

insert into public.forge_role_template_permissions (template_id, permission_id, allowed, scope)
select rt.id, p.id, true, v.scope
from (values
  ('read-only', 'calendar.view', 'organization'),
  ('standard-user', 'calendar.view', 'location'),
  ('supervisor', 'calendar.view', 'location'),
  ('supervisor', 'calendar.manage', 'location'),
  ('safety-manager', 'calendar.view', 'organization'),
  ('safety-manager', 'calendar.manage', 'organization'),
  ('company-admin', 'calendar.view', 'organization'),
  ('company-admin', 'calendar.manage', 'organization')
) as v(template_key, permission_key, scope)
join public.forge_role_templates rt on rt.template_key = v.template_key
join public.forge_permission_registry p on p.permission_key = v.permission_key
on conflict (template_id, permission_id) do update set allowed = true, scope = excluded.scope;

insert into public.forge_tenant_role_permissions (role_id, permission_id, allowed, scope)
select r.id, p.id, true, v.scope
from (values
  ('read-only', 'calendar.view', 'organization'),
  ('employee', 'calendar.view', 'location'),
  ('supervisor', 'calendar.view', 'location'),
  ('supervisor', 'calendar.manage', 'location'),
  ('location-administrator', 'calendar.view', 'location'),
  ('location-administrator', 'calendar.manage', 'location'),
  ('company-administrator', 'calendar.view', 'organization'),
  ('company-administrator', 'calendar.manage', 'organization'),
  ('company-owner', 'calendar.view', 'organization'),
  ('company-owner', 'calendar.manage', 'organization')
) as v(role_key, permission_key, scope)
join public.forge_tenant_roles r on r.role_key = v.role_key
join public.forge_permission_registry p on p.permission_key = v.permission_key
on conflict (role_id, permission_id) do update set allowed = true, scope = excluded.scope;
