-- Port slice 44: 1.0's forklift, crane and machine safety records, kept to read.
--
-- 1.0 kept these modules as titled rows with a free-text status and whatever else was typed or imported. 2.0's trucks,
-- cranes, machines, qualifications and lift plans need facts those rows don't have (a truck's class, a crane's rated
-- capacity), so they aren't turned into any of them. Each is shown as it was, on its module's "Records from 1.0" page.
-- Only the copy writes here, and a record never changes. The server decides who sees it (lib/forgeLegacyRecords.ts).

create table if not exists public.forge_legacy_records (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  module text not null check (module in ('forklifts', 'cranes', 'machines')),
  title text not null check (char_length(btrim(title)) between 1 and 500),
  category text check (char_length(category) <= 200),
  status text check (char_length(status) <= 100),
  record_date date,
  location_id uuid references public.locations(id) on delete set null,
  location_text text check (char_length(location_text) <= 500),
  personnel_id uuid references public.forge_personnel(id) on delete set null,
  person_name text check (char_length(person_name) <= 300),
  -- Every other 1.0 field, by name: [{"label": "...", "value": "..."}].
  details jsonb not null default '[]'::jsonb check (jsonb_typeof(details) = 'array'),
  search_text text not null default '',
  created_at timestamptz not null,
  updated_at timestamptz not null,
  copied_at timestamptz not null default now()
);

create index if not exists forge_legacy_records_list_idx on public.forge_legacy_records (organization_id, module, updated_at desc, id);
create index if not exists forge_legacy_records_person_idx on public.forge_legacy_records (personnel_id) where personnel_id is not null;
create index if not exists forge_legacy_records_location_idx on public.forge_legacy_records (location_id) where location_id is not null;

create or replace function public.forge_legacy_record_guard()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if tg_op = 'UPDATE' then
    -- Deleting a location or person clears the link to it; nothing else changes.
    if to_jsonb(new) - array['location_id', 'personnel_id'] = to_jsonb(old) - array['location_id', 'personnel_id']
       and (new.location_id is null or new.location_id = old.location_id)
       and (new.personnel_id is null or new.personnel_id = old.personnel_id) then
      return new;
    end if;
    raise exception 'A record from Forge 1.0 can''t be changed.' using errcode = '23514';
  end if;
  if new.location_id is not null and not exists (select 1 from public.locations where id = new.location_id and organization_id = new.organization_id) then
    raise exception 'That location is not one of this company''s.' using errcode = '23514';
  end if;
  if new.personnel_id is not null and not exists (select 1 from public.forge_personnel where id = new.personnel_id and organization_id = new.organization_id) then
    raise exception 'That person is not one of this company''s.' using errcode = '23514';
  end if;
  return new;
end;
$$;

drop trigger if exists forge_legacy_record_guard on public.forge_legacy_records;
create trigger forge_legacy_record_guard before insert or update on public.forge_legacy_records
  for each row execute function public.forge_legacy_record_guard();

alter table public.forge_legacy_records enable row level security;
revoke all on public.forge_legacy_records from public, anon, authenticated;
grant all on public.forge_legacy_records to service_role;
revoke all on function public.forge_legacy_record_guard() from public, anon, authenticated;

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
      select unnest(array['forklifts', 'cranes', 'machines'])
    ) m
    order by module
  ) into v_modules;

  execute format('alter table %s drop constraint if exists forge_legacy_module_cutover_module_check', v_table);
  execute format('alter table %s add constraint forge_legacy_module_cutover_module_check check (module = any (%L::text[]))', v_table, v_modules);
end;
$$;
