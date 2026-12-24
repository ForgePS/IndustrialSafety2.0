-- Port slice 41: Emergency Alerts copied from Forge 1.0.
--
-- A finished 1.0 alert becomes a cleared 2.0 alert with its timeline. 1.0 kept a line for every employee an alert was
-- for, with or without a login, whether they were texted, and an "acknowledged" that isn't 2.0's "I'm safe": those are
-- kept as 1.0 had them in forge_emergency_alert_legacy_people, and shown in place of the roll call.

-- ---------------------------------------------------------------------------
-- 1.0's numbers end in 8 characters, and its messages could be longer. 2.0's forms keep their own, shorter limits.
-- ---------------------------------------------------------------------------

alter table public.forge_emergency_alerts drop constraint if exists forge_emergency_alerts_alert_number_check;
alter table public.forge_emergency_alerts add constraint forge_emergency_alerts_alert_number_check check (alert_number ~ '^EA-[0-9]{8}-[0-9A-F]{6}([0-9A-F]{2})?$');
alter table public.forge_emergency_alerts drop constraint if exists forge_emergency_alerts_headline_check;
alter table public.forge_emergency_alerts add constraint forge_emergency_alerts_headline_check check (char_length(btrim(headline)) between 1 and 300);
alter table public.forge_emergency_alerts drop constraint if exists forge_emergency_alerts_instructions_check;
alter table public.forge_emergency_alerts add constraint forge_emergency_alerts_instructions_check check (instructions is null or char_length(instructions) <= 100000);
alter table public.forge_emergency_alert_templates drop constraint if exists forge_emergency_alert_templates_headline_check;
alter table public.forge_emergency_alert_templates add constraint forge_emergency_alert_templates_headline_check check (char_length(btrim(headline)) between 1 and 300);
alter table public.forge_emergency_alert_templates drop constraint if exists forge_emergency_alert_templates_instructions_check;
alter table public.forge_emergency_alert_templates add constraint forge_emergency_alert_templates_instructions_check check (instructions is null or char_length(instructions) <= 100000);

-- ---------------------------------------------------------------------------
-- Who a 1.0 alert was for
-- ---------------------------------------------------------------------------

create table if not exists public.forge_emergency_alert_legacy_people (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  alert_id uuid not null references public.forge_emergency_alerts(id) on delete cascade,
  personnel_id uuid references public.forge_personnel(id) on delete set null,
  user_id uuid references auth.users(id) on delete set null,
  name text not null check (char_length(btrim(name)) between 1 and 300),
  -- 1.0 notified them in the app.
  in_app boolean not null default false,
  -- Null: the alert didn't go out by text.
  text_status text check (text_status is null or text_status in ('delivered', 'sent', 'failed', 'not_sent')),
  text_note text check (text_note is null or char_length(text_note) <= 300),
  acknowledged_at timestamptz,
  acknowledgment_note text,
  created_at timestamptz not null default now()
);

create index if not exists forge_emergency_alert_legacy_people_alert_idx on public.forge_emergency_alert_legacy_people (alert_id, name);

create or replace function public.forge_emergency_legacy_people_guard()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  v_org uuid;
begin
  if tg_op = 'UPDATE' then
    -- Only a deleted person or login may drop out of the line; what 1.0 recorded stays.
    if (to_jsonb(new) - 'personnel_id' - 'user_id') is distinct from (to_jsonb(old) - 'personnel_id' - 'user_id')
      or (new.personnel_id is distinct from old.personnel_id and new.personnel_id is not null)
      or (new.user_id is distinct from old.user_id and new.user_id is not null) then
      raise exception 'Emergency alert history can''t be changed.' using errcode = '42501';
    end if;

    return new;
  end if;

  select organization_id into v_org from public.forge_emergency_alerts where id = new.alert_id;
  if v_org is distinct from new.organization_id then
    raise exception 'Emergency records must stay in one company.' using errcode = '23514';
  end if;
  if new.personnel_id is not null then
    select organization_id into v_org from public.forge_personnel where id = new.personnel_id;
    if v_org is distinct from new.organization_id then
      raise exception 'Emergency records must stay in one company.' using errcode = '23514';
    end if;
  end if;

  return new;
end;
$$;

drop trigger if exists forge_emergency_alert_legacy_people_guard on public.forge_emergency_alert_legacy_people;
create trigger forge_emergency_alert_legacy_people_guard
before insert or update on public.forge_emergency_alert_legacy_people
for each row execute function public.forge_emergency_legacy_people_guard();

-- Read by the server only, which checks who may see the alert.
alter table public.forge_emergency_alert_legacy_people enable row level security;
revoke all on public.forge_emergency_alert_legacy_people from public, anon, authenticated;
grant all on public.forge_emergency_alert_legacy_people to service_role;
revoke all on function public.forge_emergency_legacy_people_guard() from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- The copy's modules
-- ---------------------------------------------------------------------------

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
      select 'emergency_alerts'
    ) m
    order by module
  ) into v_modules;

  execute format('alter table %s drop constraint if exists forge_legacy_module_cutover_module_check', v_table);
  execute format('alter table %s add constraint forge_legacy_module_cutover_module_check check (module = any (%L::text[]))', v_table, v_modules);
end;
$$;
