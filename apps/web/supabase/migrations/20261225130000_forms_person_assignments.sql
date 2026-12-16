-- Forms assigned to individual people.
--
-- A supervisor or admin with forms.assign picks a published form and one or more employees by employee number.
-- Each employee then owes that form: it is listed on /forms/assigned for an app user linked to the person
-- (forge_personnel.auth_user_id) and on the employee kiosk after they sign in with their employee number.
-- A submission made against the assignment (forge_form_submissions.assignment_id) completes it once it leaves
-- draft (submitted, or waiting for a supervisor / EHS Director signature).
--
-- 1.0 had no per-person form assignment (its nearest feature assigned training by employee number); this is new.
--
-- Access: assignments are written only by the server (service role) after the app's permission and scope checks.
-- Members may read only their own assignments in their own organization.

create table if not exists public.forge_form_assignments (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  template_id uuid not null references public.forge_form_templates(id) on delete cascade,
  personnel_id uuid not null references public.forge_personnel(id) on delete cascade,
  status text not null default 'open' check (status in ('open', 'completed', 'cancelled')),
  due_date date,
  note text check (note is null or char_length(note) <= 1000),
  -- The person's location and division when assigned, so location / division scoped assigners see their rows.
  location_id uuid references public.locations(id) on delete set null,
  division_id uuid references public.divisions(id) on delete set null,
  assigned_by uuid references auth.users(id) on delete set null,
  assigned_at timestamptz not null default now(),
  completed_at timestamptz,
  completed_submission_id uuid references public.forge_form_submissions(id) on delete set null,
  cancelled_at timestamptz,
  cancelled_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (status <> 'completed' or completed_at is not null),
  check (status <> 'cancelled' or cancelled_at is not null)
);

-- A person owes a form once: assigning it again while it is open is reported, not duplicated.
create unique index if not exists forge_form_assignments_open_idx
  on public.forge_form_assignments (template_id, personnel_id)
  where status = 'open';

create index if not exists forge_form_assignments_org_idx
  on public.forge_form_assignments (organization_id, status, assigned_at desc);

create index if not exists forge_form_assignments_personnel_idx
  on public.forge_form_assignments (personnel_id, status);

alter table public.forge_form_submissions
  add column if not exists assignment_id uuid references public.forge_form_assignments(id) on delete set null;

create index if not exists forge_form_submissions_assignment_idx
  on public.forge_form_submissions (assignment_id)
  where assignment_id is not null;

-- ---------------------------------------------------------------------------
-- Row-level security
-- ---------------------------------------------------------------------------

alter table public.forge_form_assignments enable row level security;

drop policy if exists forge_form_assignments_own_select on public.forge_form_assignments;
create policy forge_form_assignments_own_select
on public.forge_form_assignments for select to authenticated
using (
  public.is_org_member(organization_id)
  and exists (
    select 1 from public.forge_personnel p
    where p.id = personnel_id
      and p.organization_id = forge_form_assignments.organization_id
      and p.auth_user_id = auth.uid()
  )
);

revoke all on public.forge_form_assignments from anon, authenticated;
grant select on public.forge_form_assignments to authenticated;
grant all on public.forge_form_assignments to service_role;

-- ---------------------------------------------------------------------------
-- Permission
-- ---------------------------------------------------------------------------

insert into public.forge_permission_registry
  (permission_key, feature_key, name, description, permission_group, action, tenant_assignable, tenant_can_scope, default_scope, is_sensitive, requires_confirmation, audit_use, danger_level, sort_order)
values
  ('forms.assign', 'forms', 'Assign Forms to People', 'Assign published forms to employees by employee number and follow up on open assignments within the assigned scope.', 'Forms', 'assign', true, true, 'location', false, false, true, 'normal', 25)
on conflict (permission_key) do update
set feature_key = excluded.feature_key, name = excluded.name, description = excluded.description, permission_group = excluded.permission_group,
    action = excluded.action, tenant_assignable = excluded.tenant_assignable, tenant_can_scope = excluded.tenant_can_scope,
    default_scope = excluded.default_scope, is_sensitive = excluded.is_sensitive, requires_confirmation = excluded.requires_confirmation,
    audit_use = excluded.audit_use, danger_level = excluded.danger_level, sort_order = excluded.sort_order, updated_at = now();

insert into public.forge_role_template_permissions (template_id, permission_id, allowed, scope)
select rt.id, p.id, true, 'location'
from public.forge_role_templates rt
join public.forge_permission_registry p on p.permission_key = 'forms.assign'
where rt.template_key = 'supervisor'
on conflict (template_id, permission_id) do update set allowed = true, scope = excluded.scope;

insert into public.forge_role_template_permissions (template_id, permission_id, allowed, scope)
select rt.id, p.id, true, 'organization'
from public.forge_role_templates rt
join public.forge_permission_registry p on p.permission_key = 'forms.assign'
where rt.template_key in ('safety-manager', 'company-admin')
on conflict (template_id, permission_id) do update set allowed = true, scope = excluded.scope;

insert into public.forge_tenant_role_permissions (role_id, permission_id, allowed, scope)
select r.id, p.id, true, 'location'
from public.forge_tenant_roles r
join public.forge_permission_registry p on p.permission_key = 'forms.assign'
where r.role_key in ('supervisor', 'location-administrator')
on conflict (role_id, permission_id) do update set allowed = true, scope = excluded.scope;

insert into public.forge_tenant_role_permissions (role_id, permission_id, allowed, scope)
select r.id, p.id, true, 'organization'
from public.forge_tenant_roles r
join public.forge_permission_registry p on p.permission_key = 'forms.assign'
where r.role_key in ('company-administrator', 'company-owner')
on conflict (role_id, permission_id) do update set allowed = true, scope = excluded.scope;
