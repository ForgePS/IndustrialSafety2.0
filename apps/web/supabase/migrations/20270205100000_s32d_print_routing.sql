-- Port slice 32d: Labels & Printing, part four (printer groups, routing rules, fallback printers, print supplies and
-- analytics).
--
-- 1.0 (industrial_printer_groups, industrial_print_routing_rules, industrial_print_supplies and the analytics in
-- industrial-print.service.ts):
--   - A group lists printers in order, one of them first; a label sent to the group goes to one of them.
--   - A routing rule sends labels from a module, kind of record, location or division to a printer or a group. The
--     highest priority match wins; without one, the default printer.
--   - A printer can name a fallback to offer when it is unavailable.
--   - A supply (labels, ribbon and so on) counts down as labels print, and tells people when it gets low.
-- See docs/PORT_S32_LABELS_PRINTING.md.

alter table public.forge_printers
  add column if not exists fallback_printer_id uuid references public.forge_printers(id) on delete set null;

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'forge_printers_fallback_other') then
    alter table public.forge_printers add constraint forge_printers_fallback_other
      check (fallback_printer_id is null or fallback_printer_id <> id);
  end if;
end;
$$;

-- A Brady paired straight to a browser over Bluetooth has no bridge; pairing it again finds the same printer.
create unique index if not exists forge_printers_bluetooth_uidx on public.forge_printers (organization_id, bluetooth_saved_id)
  where bridge_id is null and archived_at is null and bluetooth_saved_id is not null;

create table if not exists public.forge_printer_groups (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  name text not null check (length(btrim(name)) between 1 and 200),
  location_id uuid references public.locations(id) on delete cascade,
  enabled boolean not null default true,
  created_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists forge_printer_groups_org_idx on public.forge_printer_groups (organization_id, name);

create table if not exists public.forge_printer_group_members (
  group_id uuid not null references public.forge_printer_groups(id) on delete cascade,
  printer_id uuid not null references public.forge_printers(id) on delete cascade,
  -- 1 is tried first (1.0's primary), then 2, and so on.
  position integer not null check (position between 1 and 50),
  primary key (group_id, printer_id),
  unique (group_id, position)
);

create index if not exists forge_printer_group_members_printer_idx on public.forge_printer_group_members (printer_id);

create table if not exists public.forge_print_routing_rules (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  name text not null check (length(btrim(name)) between 1 and 200),
  priority integer not null default 100 check (priority between 0 and 1000),
  enabled boolean not null default true,
  -- Conditions: empty ones match everything. A rule goes with its location or division, never becomes company-wide.
  location_id uuid references public.locations(id) on delete cascade,
  division_id uuid references public.divisions(id) on delete cascade,
  source_module text check (source_module is null or length(source_module) between 1 and 64),
  record_type text check (record_type is null or length(record_type) between 1 and 64),
  printer_id uuid references public.forge_printers(id) on delete cascade,
  group_id uuid references public.forge_printer_groups(id) on delete cascade,
  created_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint forge_print_routing_rules_target check (num_nonnulls(printer_id, group_id) = 1)
);

create index if not exists forge_print_routing_rules_org_idx on public.forge_print_routing_rules (organization_id, enabled, priority desc);

create table if not exists public.forge_print_supplies (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  printer_id uuid references public.forge_printers(id) on delete set null,
  -- 1.0 counted a supply with no printer against every job. That is a choice here, so removing a printer never turns
  -- its ribbon into the whole company's.
  all_printers boolean not null default false,
  supply_type text not null default 'LABELS'
    check (supply_type in ('PAPER', 'LABELS', 'RIBBON', 'TONER', 'INK', 'CARDS', 'SPECIALTY_MEDIA', 'OTHER')),
  name text not null check (length(btrim(name)) between 1 and 200),
  sku text check (sku is null or length(sku) <= 120),
  unit text not null default 'labels' check (length(btrim(unit)) between 1 and 64),
  starting_quantity integer not null default 0 check (starting_quantity between 0 and 10000000),
  estimated_remaining integer not null default 0 check (estimated_remaining between 0 and 10000000),
  units_consumed bigint not null default 0 check (units_consumed >= 0),
  warning_threshold integer not null default 50 check (warning_threshold between 0 and 10000000),
  critical_threshold integer not null default 15 check (critical_threshold between 0 and 10000000),
  alert_level text not null default 'NONE' check (alert_level in ('NONE', 'LOW', 'CRITICAL', 'EMPTY')),
  alert_user_ids uuid[] not null default '{}' check (cardinality(alert_user_ids) <= 50),
  enabled boolean not null default true,
  last_replaced_at timestamptz,
  created_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint forge_print_supplies_target check (not (all_printers and printer_id is not null)),
  constraint forge_print_supplies_thresholds check (critical_threshold <= warning_threshold)
);

create index if not exists forge_print_supplies_org_idx on public.forge_print_supplies (organization_id, enabled);
create index if not exists forge_print_supplies_printer_idx on public.forge_print_supplies (printer_id) where printer_id is not null;

-- Everything a group, rule, fallback or supply points at belongs to the same company.
create or replace function public.forge_print_routing_company()
returns trigger
language plpgsql
set search_path = public
as $$
declare
  v_row jsonb := to_jsonb(new);
  v_org uuid;
begin
  if tg_table_name = 'forge_printer_group_members' then
    select organization_id into v_org from public.forge_printer_groups where id = new.group_id;
  else
    v_org := (v_row ->> 'organization_id')::uuid;
  end if;

  if exists (
       select 1 from public.forge_printers p
       where p.id in ((v_row ->> 'printer_id')::uuid, (v_row ->> 'fallback_printer_id')::uuid) and p.organization_id <> v_org)
     or exists (
       select 1 from public.forge_printer_groups g
       where tg_table_name = 'forge_print_routing_rules' and g.id = (v_row ->> 'group_id')::uuid and g.organization_id <> v_org)
     or exists (
       select 1 from public.locations l
       where tg_table_name in ('forge_print_routing_rules', 'forge_printer_groups')
         and l.id = (v_row ->> 'location_id')::uuid and l.organization_id <> v_org)
     or exists (
       select 1 from public.divisions d
       where d.id = (v_row ->> 'division_id')::uuid and d.organization_id <> v_org) then
    raise exception 'That belongs to another company.' using errcode = '23514';
  end if;

  return new;
end;
$$;

drop trigger if exists forge_printer_fallback_company on public.forge_printers;
create trigger forge_printer_fallback_company
  before insert or update of fallback_printer_id on public.forge_printers
  for each row when (new.fallback_printer_id is not null) execute function public.forge_print_routing_company();
drop trigger if exists forge_printer_groups_company on public.forge_printer_groups;
create trigger forge_printer_groups_company
  before insert or update on public.forge_printer_groups
  for each row execute function public.forge_print_routing_company();
drop trigger if exists forge_printer_group_members_company on public.forge_printer_group_members;
create trigger forge_printer_group_members_company
  before insert or update on public.forge_printer_group_members
  for each row execute function public.forge_print_routing_company();
drop trigger if exists forge_print_routing_rules_company on public.forge_print_routing_rules;
create trigger forge_print_routing_rules_company
  before insert or update on public.forge_print_routing_rules
  for each row execute function public.forge_print_routing_company();
drop trigger if exists forge_print_supplies_company on public.forge_print_supplies;
create trigger forge_print_supplies_company
  before insert or update on public.forge_print_supplies
  for each row execute function public.forge_print_routing_company();

-- Saves a group and its printers (in order) together.
create or replace function public.forge_printer_group_save(
  p_organization_id uuid, p_group_id uuid, p_name text, p_location_id uuid, p_enabled boolean, p_printer_ids uuid[], p_user_id uuid
)
returns uuid
language plpgsql
set search_path = public
as $$
declare
  v_id uuid := p_group_id;
begin
  if coalesce(cardinality(p_printer_ids), 0) = 0 then
    raise exception 'A printer group needs a printer.' using errcode = '23514';
  end if;

  if v_id is null then
    insert into public.forge_printer_groups (organization_id, name, location_id, enabled, created_by)
    values (p_organization_id, p_name, p_location_id, p_enabled, p_user_id)
    returning id into v_id;
  else
    update public.forge_printer_groups
    set name = p_name, location_id = p_location_id, enabled = p_enabled, updated_at = now()
    where id = v_id and organization_id = p_organization_id;

    if not found then
      raise exception 'That printer group wasn''t found.' using errcode = 'P0002';
    end if;

    delete from public.forge_printer_group_members where group_id = v_id;
  end if;

  insert into public.forge_printer_group_members (group_id, printer_id, position)
  select v_id, printer_id, ordinality::integer from unnest(p_printer_ids) with ordinality as t(printer_id, ordinality);

  return v_id;
end;
$$;

-- 1.0's computeSupplyAlertLevel: empty, then critical, then low, thresholds included.
create or replace function public.forge_print_supply_level(p_remaining integer, p_warning integer, p_critical integer)
returns text
language sql
immutable
set search_path = public
as $$
  select case
    when p_remaining <= 0 then 'EMPTY'
    when p_remaining <= p_critical then 'CRITICAL'
    when p_remaining <= p_warning then 'LOW'
    else 'NONE'
  end;
$$;

create or replace function public.forge_print_supply_rules()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  new.alert_level := public.forge_print_supply_level(new.estimated_remaining, new.warning_threshold, new.critical_threshold);
  new.updated_at := now();

  return new;
end;
$$;

drop trigger if exists forge_print_supply_rules on public.forge_print_supplies;
create trigger forge_print_supply_rules
  before insert or update on public.forge_print_supplies
  for each row execute function public.forge_print_supply_rules();

-- A printed job uses its copies of the printer's supplies, and of the ones shared by all printers. Toner, ink and
-- "other" aren't used label by label, so they are counted by hand (as in 1.0). Finished jobs never change (32b), so a
-- job counts once. When the level gets worse, the people named on the supply get a notification.
create or replace function public.forge_print_job_supplies()
returns trigger
language plpgsql
set search_path = public
as $$
declare
  v_supply public.forge_print_supplies%rowtype;
  v_level text;
  v_was text;
  v_printer text;
  v_event uuid;
  v_title text;
  v_body text;
begin
  if new.status not in ('COMPLETED', 'SENT_TO_PRINTER') or old.status in ('COMPLETED', 'SENT_TO_PRINTER') then
    return null;
  end if;

  for v_supply in
    select * from public.forge_print_supplies s
    where s.organization_id = new.organization_id and s.enabled
      and (s.printer_id = new.printer_id or s.all_printers)
      and s.supply_type in ('LABELS', 'PAPER', 'SPECIALTY_MEDIA', 'CARDS', 'RIBBON')
    order by s.id
    for update
  loop
    v_was := v_supply.alert_level;

    update public.forge_print_supplies
    set estimated_remaining = greatest(0, estimated_remaining - new.copies), units_consumed = units_consumed + new.copies
    where id = v_supply.id
    returning alert_level, estimated_remaining into v_level, v_supply.estimated_remaining;

    if array_position(array['NONE', 'LOW', 'CRITICAL', 'EMPTY'], v_level) > array_position(array['NONE', 'LOW', 'CRITICAL', 'EMPTY'], v_was)
       and exists (
         select 1 from public.organization_memberships m
         where m.organization_id = new.organization_id and m.user_id = any (v_supply.alert_user_ids) and m.is_active) then
      select coalesce(display_name, name) into v_printer from public.forge_printers where id = v_supply.printer_id;
      v_title := case v_level when 'EMPTY' then 'Print supply empty' when 'CRITICAL' then 'Print supply critically low' else 'Print supply low' end;
      v_body := left(v_supply.name || coalesce(' on ' || v_printer, '') || ' has about ' || v_supply.estimated_remaining || ' ' || v_supply.unit || ' left.', 2000);

      insert into public.forge_notification_events (organization_id, source_module, event_type, visibility, resource_type, resource_id, title, body, payload)
      values (new.organization_id, 'printing', 'supply_' || lower(v_level), 'customer', 'print_supply', v_supply.id, v_title, v_body,
        jsonb_build_object('alert_level', v_level, 'estimated_remaining', v_supply.estimated_remaining))
      returning id into v_event;

      insert into public.forge_notification_deliveries (event_id, organization_id, recipient_user_id, recipient_audience, channel, status, title, body, link_path, sent_at)
      select distinct v_event, new.organization_id, m.user_id, 'customer', 'in_app', 'sent', v_title, v_body, '/printing/supplies', now()
      from public.organization_memberships m
      where m.organization_id = new.organization_id and m.user_id = any (v_supply.alert_user_ids) and m.is_active;
    end if;
  end loop;

  return null;
end;
$$;

drop trigger if exists forge_print_job_supplies on public.forge_print_jobs;
create trigger forge_print_job_supplies
  after update of status on public.forge_print_jobs
  for each row execute function public.forge_print_job_supplies();

-- 1.0's four analytics reports in one: totals, modules, days, error codes, printers. Days are the company's, both ends
-- included. p_locations null: everywhere.
create or replace function public.forge_print_analytics(
  p_organization_id uuid, p_from date, p_to date, p_time_zone text,
  p_locations uuid[] default null, p_module text default null, p_printer_id uuid default null
)
returns jsonb
language sql
stable
set search_path = public
as $$
  with jobs as (
    select j.*, j.status in ('COMPLETED', 'SENT_TO_PRINTER') as done, j.status = 'FAILED' as bad,
      extract(epoch from j.completed_at - j.started_at) as print_seconds,
      extract(epoch from j.started_at - j.queued_at) as queue_seconds
    from public.forge_print_jobs j
    where j.organization_id = p_organization_id and j.created_at >= (p_from::timestamp at time zone p_time_zone)
      and j.created_at < ((p_to + 1)::timestamp at time zone p_time_zone)
      and (p_locations is null or j.location_id = any (p_locations))
      and (p_module is null or j.source_module = p_module)
      and (p_printer_id is null or j.printer_id = p_printer_id)
  )
  select jsonb_build_object(
    'jobs', (select count(*) from jobs),
    'completed', (select count(*) from jobs where done),
    'failed', (select count(*) from jobs where bad),
    'cancelled', (select count(*) from jobs where status = 'CANCELLED'),
    'reprints', (select count(*) from jobs where reprint_of_id is not null),
    'labels', (select coalesce(sum(copies), 0) from jobs where done),
    'queue_seconds', (select round(avg(queue_seconds)::numeric, 1) from jobs where queue_seconds >= 0),
    'print_seconds', (select round(avg(print_seconds)::numeric, 1) from jobs where print_seconds >= 0),
    'modules', (select coalesce(jsonb_agg(jsonb_build_object('module', m, 'count', n) order by n desc, m), '[]'::jsonb)
      from (select source_module as m, count(*) as n from jobs group by 1) x),
    'days', (select coalesce(jsonb_agg(jsonb_build_object('date', d, 'jobs', n, 'labels', l, 'failed', f) order by d), '[]'::jsonb)
      from (select (created_at at time zone p_time_zone)::date as d, count(*) as n,
              coalesce(sum(copies) filter (where done), 0) as l, count(*) filter (where bad) as f
            from jobs group by 1) x),
    'errors', (select coalesce(jsonb_agg(jsonb_build_object('code', c, 'count', n) order by n desc, c), '[]'::jsonb)
      from (select error_code as c, count(*) as n from jobs where bad group by 1) x),
    'printers', (select coalesce(jsonb_agg(jsonb_build_object('id', x.printer_id, 'name', coalesce(p.display_name, p.name),
        'jobs', x.n, 'completed', x.c, 'failed', x.f, 'labels', x.l, 'print_seconds', x.s) order by x.n desc, x.printer_id), '[]'::jsonb)
      from (select printer_id, count(*) as n, count(*) filter (where done) as c, count(*) filter (where bad) as f,
              coalesce(sum(copies) filter (where done), 0) as l, round(avg(print_seconds) filter (where done)::numeric, 1) as s
            from jobs group by 1) x
      left join public.forge_printers p on p.id = x.printer_id)
  );
$$;

alter table public.forge_printer_groups enable row level security;
alter table public.forge_printer_group_members enable row level security;
alter table public.forge_print_routing_rules enable row level security;
alter table public.forge_print_supplies enable row level security;
revoke all on public.forge_printer_groups, public.forge_printer_group_members, public.forge_print_routing_rules, public.forge_print_supplies from anon, authenticated;
grant all on public.forge_printer_groups, public.forge_printer_group_members, public.forge_print_routing_rules, public.forge_print_supplies to service_role;

revoke all on function public.forge_print_routing_company() from public, anon, authenticated;
revoke all on function public.forge_printer_group_save(uuid, uuid, text, uuid, boolean, uuid[], uuid) from public, anon, authenticated;
revoke all on function public.forge_print_supply_level(integer, integer, integer) from public, anon, authenticated;
revoke all on function public.forge_print_supply_rules() from public, anon, authenticated;
revoke all on function public.forge_print_job_supplies() from public, anon, authenticated;
revoke all on function public.forge_print_analytics(uuid, date, date, text, uuid[], text, uuid) from public, anon, authenticated;
grant execute on function public.forge_printer_group_save(uuid, uuid, text, uuid, boolean, uuid[], uuid) to service_role;
grant execute on function public.forge_print_supply_level(integer, integer, integer) to service_role;
grant execute on function public.forge_print_analytics(uuid, date, date, text, uuid[], text, uuid) to service_role;
