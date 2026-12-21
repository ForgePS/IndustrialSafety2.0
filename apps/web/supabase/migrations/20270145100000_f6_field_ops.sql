-- Field slice F6 (docs/PORT_F6_FIELD_OPS.md): operations, emergency and messages in the Field app.
--
-- The F6 screens reuse each module's own tables, actions and permissions. The one thing 2.0 lacked was 1.0's plant
-- emergency number (1.0 kept it in the emergency alert settings bag as plantEmergencyNumber / emergencyPhone). This
-- adds it as real records:
-- - A company-wide number, and numbers per location. A location's numbers come before the company-wide ones.
-- - Each has a label ("Plant emergency line", "Security", "Nurse") and a phone number. One per place can be the main
--   number, shown large at the top of the Field app's Emergency screen with a tap-to-call button.
-- - People with emergency_management.edit keep them, within their scope; everyone with field.access sees them.
-- - Service role only, like the rest of slice 14: the server checks every read and write.

create table if not exists public.forge_emergency_numbers (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  -- Blank = company-wide.
  location_id uuid references public.locations(id) on delete cascade,
  label text not null check (char_length(btrim(label)) between 1 and 80),
  -- Digits with the usual separators, an optional leading +, and an extension ("x123", "ext. 123").
  phone text not null check (
    char_length(phone) between 3 and 40
    and phone ~* '^\+?[0-9 ()./-]+((x|ext\.?) ?[0-9]{1,6})?$'
    and char_length(regexp_replace(phone, '[^0-9]', '', 'g')) between 3 and 20
  ),
  is_primary boolean not null default false,
  sort_order integer not null default 0 check (sort_order between 0 and 1000),
  created_by uuid references auth.users(id) on delete set null,
  updated_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists forge_emergency_numbers_org_idx on public.forge_emergency_numbers (organization_id, location_id, sort_order);

-- One main number per place (per location, and one company-wide).
create unique index if not exists forge_emergency_numbers_one_primary
  on public.forge_emergency_numbers (organization_id, coalesce(location_id, '00000000-0000-0000-0000-000000000000'::uuid))
  where is_primary;

-- No more than 20 numbers per place, so the screen stays readable.
create or replace function public.forge_emergency_numbers_guard()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  v_org uuid;
begin
  if new.location_id is not null then
    select organization_id into v_org from public.locations where id = new.location_id;
    if v_org is distinct from new.organization_id then
      raise exception 'Emergency numbers must stay in one company.' using errcode = '23514';
    end if;
  end if;

  if tg_op = 'INSERT' or new.location_id is distinct from old.location_id or new.organization_id is distinct from old.organization_id then
    if (
      select count(*) from public.forge_emergency_numbers
      where organization_id = new.organization_id and location_id is not distinct from new.location_id and id <> new.id
    ) >= 20 then
      raise exception 'A place can have at most 20 emergency numbers.' using errcode = '23514';
    end if;
  end if;

  if tg_op = 'UPDATE' and new.organization_id is distinct from old.organization_id then
    raise exception 'An emergency number cannot move to another company.' using errcode = '23514';
  end if;

  new.label := btrim(new.label);
  new.phone := btrim(new.phone);
  new.updated_at := now();

  return new;
end;
$$;

drop trigger if exists forge_emergency_numbers_guard on public.forge_emergency_numbers;
create trigger forge_emergency_numbers_guard
  before insert or update on public.forge_emergency_numbers
  for each row execute function public.forge_emergency_numbers_guard();

alter table public.forge_emergency_numbers enable row level security;

revoke all on public.forge_emergency_numbers from anon, authenticated;
grant all on public.forge_emergency_numbers to service_role;

revoke all on function public.forge_emergency_numbers_guard() from public, anon, authenticated;
