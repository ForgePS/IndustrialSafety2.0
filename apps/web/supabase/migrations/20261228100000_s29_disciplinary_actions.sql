-- Port slice 29: Disciplinary Actions on the personnel file.
--
-- 1.0 kept disciplinary actions on a person's file (legacy/forge-platform: industrial_personnel_disciplinary_actions,
-- personnel-discipline-helpers.ts): documented coaching through termination, each worth a fixed number of points that
-- lower the person's safety score for 12 months from the action date; edited while active, rescinded with a reason,
-- with signed write-ups attached. This slice carries that over:
--   - Points and the date an action stops counting are set here from the action type and date, so they can't drift
--     (1.0 derived them the same way in the API).
--   - A rescinded action can't be edited or brought back; it stays on the file, marked rescinded, and stops counting.
--   - Attachments are record evidence on the action (resource type disciplinary_action), as on other 2.0 records.
--   - Seeing actions and recording them are two sensitive permissions, scoped like the personnel file.
-- The server writes these rows (service role) after checking the permission and the person's scope.

-- ---------------------------------------------------------------------------
-- Table
-- ---------------------------------------------------------------------------

create table if not exists public.forge_personnel_disciplinary_actions (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  personnel_id uuid not null references public.forge_personnel(id) on delete cascade,
  action_type text not null check (action_type in ('coaching', 'verbal_warning', 'written_warning', 'final_warning', 'suspension', 'termination')),
  category text not null default 'safety' check (category in ('safety', 'ppe', 'attendance', 'conduct', 'policy', 'other')),
  action_date date not null,
  reason text not null check (length(btrim(reason)) between 1 and 4000),
  details text check (details is null or length(details) <= 8000),
  issued_by_name text check (issued_by_name is null or length(issued_by_name) <= 200),
  points integer not null default 0,
  counts_until date not null,
  status text not null default 'active' check (status in ('active', 'rescinded')),
  rescinded_at timestamptz,
  rescinded_reason text check (rescinded_reason is null or length(rescinded_reason) <= 4000),
  rescinded_by uuid references auth.users(id) on delete set null,
  created_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  archived_at timestamptz,
  constraint forge_discipline_rescinded check (
    (status = 'active' and rescinded_at is null and rescinded_reason is null)
    or (status = 'rescinded' and rescinded_at is not null and length(btrim(coalesce(rescinded_reason, ''))) > 0)
  )
);

create index if not exists forge_discipline_person_idx
  on public.forge_personnel_disciplinary_actions (organization_id, personnel_id, action_date desc);

comment on table public.forge_personnel_disciplinary_actions is
  'Port slice 29: disciplinary actions on a personnel file. Points and counts_until come from the type and date; active, '
  'unarchived actions lower the safety score until counts_until.';

/** Points per action type (1.0's defaults). */
create or replace function public.forge_discipline_points(p_action_type text)
returns integer
language sql
immutable
set search_path = public
as $$
  select case p_action_type
    when 'coaching' then 2
    when 'verbal_warning' then 5
    when 'written_warning' then 10
    when 'final_warning' then 15
    when 'suspension' then 20
    when 'termination' then 25
    else 0
  end
$$;

create or replace function public.forge_discipline_rules()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if tg_op = 'UPDATE' then
    if new.organization_id <> old.organization_id or new.personnel_id <> old.personnel_id then
      raise exception 'A disciplinary action stays on the file it was recorded on.' using errcode = '23514';
    end if;

    if old.status = 'rescinded' and (
      new.status <> old.status or new.action_type <> old.action_type or new.category <> old.category
      or new.action_date <> old.action_date or new.reason <> old.reason
      or new.details is distinct from old.details or new.issued_by_name is distinct from old.issued_by_name
      or new.rescinded_at is distinct from old.rescinded_at or new.rescinded_reason is distinct from old.rescinded_reason
    ) then
      raise exception 'A rescinded disciplinary action can''t be changed.' using errcode = '23514';
    end if;

    new.updated_at := now();
  end if;

  if not exists (select 1 from public.forge_personnel p where p.id = new.personnel_id and p.organization_id = new.organization_id) then
    raise exception 'That person isn''t in this company.' using errcode = '23514';
  end if;

  new.points := public.forge_discipline_points(new.action_type);
  -- Postgres clamps Feb 29 to Feb 28, as 1.0 did.
  new.counts_until := (new.action_date + interval '12 months')::date;

  return new;
end;
$$;

drop trigger if exists forge_discipline_rules on public.forge_personnel_disciplinary_actions;
create trigger forge_discipline_rules
  before insert or update on public.forge_personnel_disciplinary_actions
  for each row execute function public.forge_discipline_rules();

alter table public.forge_personnel_disciplinary_actions enable row level security;
revoke all on public.forge_personnel_disciplinary_actions from anon, authenticated;
grant all on public.forge_personnel_disciplinary_actions to service_role;
revoke all on function public.forge_discipline_rules() from public, anon, authenticated;
grant execute on function public.forge_discipline_points(text) to service_role;

-- The 1.0 copy (scripts/legacy-migration) moves disciplinary actions as their own module, switched on its own.
alter table public.forge_legacy_module_cutover drop constraint if exists forge_legacy_module_cutover_module_check;
alter table public.forge_legacy_module_cutover
  add constraint forge_legacy_module_cutover_module_check
  check (module in ('structure', 'users', 'personnel', 'incidents', 'osha', 'corrective_actions', 'forms', 'supplies', 'training', 'equipment', 'scan', 'discipline'));

-- ---------------------------------------------------------------------------
-- Permissions (sensitive; scoped like the personnel file)
-- ---------------------------------------------------------------------------

insert into public.forge_permission_registry
  (permission_key, feature_key, name, description, permission_group, action, tenant_assignable, tenant_can_scope, default_scope, is_sensitive, requires_confirmation, audit_use, danger_level, sort_order)
values
  ('personnel.discipline.view', 'personnel', 'View Disciplinary Actions', 'See disciplinary actions on personnel files and the points they take from the safety score.', 'Personnel', 'discipline_view', true, true, 'organization', true, false, true, 'sensitive', 80),
  ('personnel.discipline.manage', 'personnel', 'Manage Disciplinary Actions', 'Record, edit and rescind disciplinary actions on personnel files, and attach write-ups.', 'Personnel', 'discipline_manage', true, true, 'organization', true, false, true, 'sensitive', 90)
on conflict (permission_key) do update
set feature_key = excluded.feature_key, name = excluded.name, description = excluded.description, permission_group = excluded.permission_group,
    action = excluded.action, tenant_can_scope = excluded.tenant_can_scope, default_scope = excluded.default_scope,
    is_sensitive = excluded.is_sensitive, danger_level = excluded.danger_level, sort_order = excluded.sort_order, updated_at = now();

-- 1.0 gave both to its admin roles.
insert into public.forge_role_template_permissions (template_id, permission_id, allowed, scope)
select rt.id, p.id, true, v.scope
from (values
  ('safety-manager', 'personnel.discipline.view', 'organization'),
  ('safety-manager', 'personnel.discipline.manage', 'organization'),
  ('company-admin', 'personnel.discipline.view', 'organization'),
  ('company-admin', 'personnel.discipline.manage', 'organization')
) as v(template_key, permission_key, scope)
join public.forge_role_templates rt on rt.template_key = v.template_key
join public.forge_permission_registry p on p.permission_key = v.permission_key
on conflict (template_id, permission_id) do update set allowed = true, scope = excluded.scope;

insert into public.forge_tenant_role_permissions (role_id, permission_id, allowed, scope)
select r.id, p.id, true, v.scope
from (values
  ('company-administrator', 'personnel.discipline.view', 'organization'),
  ('company-administrator', 'personnel.discipline.manage', 'organization'),
  ('company-owner', 'personnel.discipline.view', 'organization'),
  ('company-owner', 'personnel.discipline.manage', 'organization')
) as v(role_key, permission_key, scope)
join public.forge_tenant_roles r on r.role_key = v.role_key
join public.forge_permission_registry p on p.permission_key = v.permission_key
on conflict (role_id, permission_id) do update set allowed = true, scope = excluded.scope;
