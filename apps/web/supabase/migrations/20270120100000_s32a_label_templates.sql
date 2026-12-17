-- Port slice 32a: Labels & Printing, part one (media profiles and label templates).
--
-- 1.0 designed labels in its print manager (legacy/forge-platform: industrial_label_templates,
-- industrial_label_template_versions, industrial_label_template_fields, industrial_printer_media_profiles). This part
-- carries over:
--   - Media profiles: the label stock a printer takes. A company starts with 1.0's four Brady i4311 profiles.
--   - Label templates with versions. A template has at most one draft and one published version; publishing the draft
--     archives the version that was published before, and a published or archived version never changes. 1.0 kept the
--     fields in their own table; here they live on the version with its layout, so a version is complete on its own.
--   - The printing.* permissions and the Labels & Printing menu entry.
-- Printers, bridges and print jobs follow in 32b. See docs/PORT_S32_LABELS_PRINTING.md.
-- The server writes these rows (service role) after checking the permission; the rules below hold whatever writes.

-- ---------------------------------------------------------------------------
-- Feature and menu
-- ---------------------------------------------------------------------------

insert into public.forge_feature_registry
  (feature_key, name, description, category, feature_type, platform_state, tenant_configurable, location_configurable, user_configurable, requires_entitlement, is_sensitive, sort_order)
values
  ('label_printing', 'Labels & Printing', 'Label templates and media, label printers and the Forge printer bridge, and print jobs.', 'Operations', 'module', 'enabled', true, true, true, true, false, 215)
on conflict (feature_key) do update
set name = excluded.name, description = excluded.description, platform_state = excluded.platform_state, updated_at = now();

insert into public.forge_plan_entitlements (plan_id, feature_id, enabled)
select p.id, f.id, true
from public.forge_plans p
cross join public.forge_feature_registry f
where p.plan_key in ('internal-demo', 'enterprise') and f.feature_key = 'label_printing'
on conflict (plan_id, feature_id) do update set enabled = excluded.enabled;

insert into public.forge_experience_elements
  (element_key, feature_id, element_type, name, default_label, default_description, route, component_key, category, sort_order, platform_enabled, protection_level, tenant_edit_mode, location_edit_mode, user_edit_mode, can_hide, can_rename, can_reorder, can_duplicate, can_delete, settings)
select 'nav.label_printing', f.id, 'menu', 'Labels & Printing', 'Labels & Printing', 'Label templates, media profiles and label printing.', '/printing', 'label_printing', 'System Tools', 215, true,
  'configurable', 'presentation', 'presentation', 'preference', true, true, true, false, false,
  '{"route_live": true, "required_permission": "printing.view"}'::jsonb
from public.forge_feature_registry f
where f.feature_key = 'label_printing'
on conflict (element_key) do update
set feature_id = excluded.feature_id, route = excluded.route, category = excluded.category,
    default_description = excluded.default_description, sort_order = excluded.sort_order,
    settings = coalesce(public.forge_experience_elements.settings, '{}'::jsonb) || excluded.settings,
    updated_at = now();

-- ---------------------------------------------------------------------------
-- Media profiles
-- ---------------------------------------------------------------------------

create table if not exists public.forge_label_media_profiles (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  name text not null check (length(btrim(name)) between 1 and 300),
  manufacturer text not null default 'Brady' check (length(btrim(manufacturer)) between 1 and 120),
  printer_model text not null default 'i4311' check (length(btrim(printer_model)) between 1 and 120),
  part_number text check (part_number is null or length(part_number) <= 120),
  width_in numeric(7, 3) not null check (width_in > 0 and width_in <= 24),
  height_in numeric(7, 3) not null check (height_in > 0 and height_in <= 24),
  continuous boolean not null default false,
  die_cut boolean not null default true,
  printable_width_in numeric(7, 3) check (printable_width_in is null or (printable_width_in > 0 and printable_width_in <= width_in)),
  printable_height_in numeric(7, 3) check (printable_height_in is null or (printable_height_in > 0 and printable_height_in <= height_in)),
  orientation text check (orientation is null or orientation in ('portrait', 'landscape')),
  created_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  archived_at timestamptz
);

create unique index if not exists forge_label_media_name_uidx
  on public.forge_label_media_profiles (organization_id, lower(name)) where archived_at is null;

comment on table public.forge_label_media_profiles is
  'Port slice 32a: label stock a printer takes (1.0 industrial_printer_media_profiles). Sizes are in inches.';

-- 1.0 gave a company its Brady i4311 profiles the first time it opened media; so does this, once.
create or replace function public.forge_label_media_defaults(p_organization_id uuid)
returns void
language plpgsql
set search_path = public
as $$
begin
  if exists (select 1 from public.forge_label_media_profiles where organization_id = p_organization_id) then
    return;
  end if;

  insert into public.forge_label_media_profiles (organization_id, name, width_in, height_in)
  values
    (p_organization_id, 'Asset Label 4x4', 4, 4),
    (p_organization_id, 'Asset Label 4x2', 4, 2),
    (p_organization_id, 'Asset Label 2x1', 2, 1),
    (p_organization_id, 'Supply Label 3x2', 3, 2)
  on conflict do nothing;
end;
$$;

-- ---------------------------------------------------------------------------
-- Label templates and versions
-- ---------------------------------------------------------------------------

create table if not exists public.forge_label_templates (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  code text not null check (code ~ '^[A-Za-z0-9._-]{1,120}$'),
  name text not null check (length(btrim(name)) between 1 and 300),
  category text not null default 'Custom Labels' check (length(btrim(category)) between 1 and 120),
  description text check (description is null or length(description) <= 2000),
  enabled boolean not null default true,
  created_by uuid references auth.users(id) on delete set null,
  updated_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  archived_at timestamptz
);

create unique index if not exists forge_label_templates_code_uidx
  on public.forge_label_templates (organization_id, lower(code));

comment on table public.forge_label_templates is
  'Port slice 32a: a label template (1.0 industrial_label_templates). Its layouts are in forge_label_template_versions.';

create table if not exists public.forge_label_template_versions (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  template_id uuid not null references public.forge_label_templates(id) on delete cascade,
  version integer not null check (version > 0),
  status text not null default 'draft' check (status in ('draft', 'published', 'archived')),
  width_in numeric(7, 3) not null default 4 check (width_in > 0 and width_in <= 24),
  height_in numeric(7, 3) not null default 2 check (height_in > 0 and height_in <= 24),
  dpi integer not null default 300 check (dpi between 72 and 1200),
  layout jsonb not null default '{"kind": "ELEMENTS", "elements": []}'::jsonb,
  fields jsonb not null default '[]'::jsonb,
  published_at timestamptz,
  published_by uuid references auth.users(id) on delete set null,
  created_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint forge_label_version_layout_shape check (
    jsonb_typeof(layout) = 'object'
    and layout->>'kind' in ('ELEMENTS', 'FIELDS', 'TEST_PRINT', 'HTML')
    and (layout->'elements' is null or jsonb_typeof(layout->'elements') = 'array')
    and pg_column_size(layout) <= 262144
  ),
  constraint forge_label_version_fields_shape check (jsonb_typeof(fields) = 'array' and jsonb_array_length(fields) <= 100),
  constraint forge_label_version_published check ((status = 'draft') = (published_at is null))
);

create unique index if not exists forge_label_versions_number_uidx
  on public.forge_label_template_versions (template_id, version);
create unique index if not exists forge_label_versions_one_draft_uidx
  on public.forge_label_template_versions (template_id) where status = 'draft';
create unique index if not exists forge_label_versions_one_published_uidx
  on public.forge_label_template_versions (template_id) where status = 'published';

comment on table public.forge_label_template_versions is
  'Port slice 32a: a version of a label template: size, DPI, layout (ELEMENTS or FIELDS; HTML is kept but not printed '
  'until 32d) and fields. Only a draft changes; publishing archives the previous published version.';

create or replace function public.forge_label_template_rules()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if tg_op = 'UPDATE' and (new.organization_id is distinct from old.organization_id or new.code is distinct from old.code) then
    raise exception 'A label template''s company and code don''t change.' using errcode = '23514';
  end if;

  new.updated_at := now();
  return new;
end;
$$;

drop trigger if exists forge_label_template_rules on public.forge_label_templates;
create trigger forge_label_template_rules
  before update on public.forge_label_templates
  for each row execute function public.forge_label_template_rules();

create or replace function public.forge_label_version_rules()
returns trigger
language plpgsql
set search_path = public
as $$
declare
  v_template_org uuid;
begin
  if tg_op = 'DELETE' then
    -- Deleting the template or the company takes its versions with it; otherwise only a draft goes.
    if old.status <> 'draft' and exists (
      select 1 from public.forge_label_templates t join public.organizations o on o.id = t.organization_id where t.id = old.template_id
    ) then
      raise exception 'Only a draft version can be deleted.' using errcode = '23514';
    end if;

    return old;
  end if;

  select organization_id into v_template_org from public.forge_label_templates where id = new.template_id;

  if v_template_org is distinct from new.organization_id then
    raise exception 'A label template version belongs to its template''s company.' using errcode = '23514';
  end if;

  if tg_op = 'INSERT' then
    -- Versions start as drafts; the 1.0 copy (forge.label_copy) brings published and archived ones as they were.
    if new.status <> 'draft' and coalesce(current_setting('forge.label_copy', true), '') <> 'on' then
      raise exception 'A new version starts as a draft.' using errcode = '23514';
    end if;

    return new;
  end if;

  if new.template_id is distinct from old.template_id or new.version is distinct from old.version
    or new.organization_id is distinct from old.organization_id or new.created_at is distinct from old.created_at
    or new.created_by is distinct from old.created_by then
    raise exception 'A version''s template, number and author don''t change.' using errcode = '23514';
  end if;

  if old.status = 'draft' then
    if new.status = 'archived' then
      raise exception 'A draft is published or deleted, not archived.' using errcode = '23514';
    end if;

    if new.status = 'published' then
      new.published_at := coalesce(new.published_at, now());
    end if;
  else
    -- Published and archived versions are kept as they were printed; a published one can only be archived.
    if (new.width_in, new.height_in, new.dpi, new.layout, new.fields, new.published_at, new.published_by)
      is distinct from (old.width_in, old.height_in, old.dpi, old.layout, old.fields, old.published_at, old.published_by) then
      raise exception 'A published or archived version doesn''t change. Make a new draft.' using errcode = '23514';
    end if;

    if not (new.status = old.status or (old.status = 'published' and new.status = 'archived')) then
      raise exception 'A published version can only be archived.' using errcode = '23514';
    end if;
  end if;

  new.updated_at := now();
  return new;
end;
$$;

drop trigger if exists forge_label_version_rules on public.forge_label_template_versions;
create trigger forge_label_version_rules
  before insert or update or delete on public.forge_label_template_versions
  for each row execute function public.forge_label_version_rules();

-- A new draft copies the latest version (or starts empty), numbered after it.
create or replace function public.forge_label_new_draft(p_template_id uuid, p_user_id uuid)
returns public.forge_label_template_versions
language plpgsql
set search_path = public
as $$
declare
  v_template public.forge_label_templates;
  v_latest public.forge_label_template_versions;
  v_row public.forge_label_template_versions;
begin
  select * into v_template from public.forge_label_templates where id = p_template_id for update;

  if v_template.id is null or v_template.archived_at is not null then
    raise exception 'Label template not found.' using errcode = 'P0002';
  end if;

  if exists (select 1 from public.forge_label_template_versions where template_id = p_template_id and status = 'draft') then
    raise exception 'This template already has a draft.' using errcode = '23505';
  end if;

  select * into v_latest from public.forge_label_template_versions where template_id = p_template_id order by version desc limit 1;

  insert into public.forge_label_template_versions (organization_id, template_id, version, width_in, height_in, dpi, layout, fields, created_by)
  values (
    v_template.organization_id,
    p_template_id,
    coalesce(v_latest.version, 0) + 1,
    coalesce(v_latest.width_in, 4),
    coalesce(v_latest.height_in, 2),
    coalesce(v_latest.dpi, 300),
    coalesce(v_latest.layout, '{"kind": "ELEMENTS", "elements": []}'::jsonb),
    coalesce(v_latest.fields, '[]'::jsonb),
    p_user_id
  )
  returning * into v_row;

  return v_row;
end;
$$;

-- Publishing the draft archives the version published before it, in one step.
create or replace function public.forge_label_publish(p_template_id uuid, p_user_id uuid)
returns public.forge_label_template_versions
language plpgsql
set search_path = public
as $$
declare
  v_template public.forge_label_templates;
  v_draft public.forge_label_template_versions;
begin
  select * into v_template from public.forge_label_templates where id = p_template_id for update;

  if v_template.id is null or v_template.archived_at is not null then
    raise exception 'Label template not found.' using errcode = 'P0002';
  end if;

  select * into v_draft from public.forge_label_template_versions where template_id = p_template_id and status = 'draft';

  if v_draft.id is null then
    raise exception 'There is no draft to publish.' using errcode = 'P0002';
  end if;

  if v_draft.layout->>'kind' = 'ELEMENTS' and jsonb_array_length(coalesce(v_draft.layout->'elements', '[]'::jsonb)) = 0 then
    raise exception 'Add something to the label before publishing it.' using errcode = '23514';
  end if;

  update public.forge_label_template_versions set status = 'archived'
  where template_id = p_template_id and status = 'published';

  update public.forge_label_template_versions
  set status = 'published', published_at = now(), published_by = p_user_id
  where id = v_draft.id
  returning * into v_draft;

  update public.forge_label_templates set updated_by = p_user_id where id = p_template_id;

  return v_draft;
end;
$$;

alter table public.forge_label_media_profiles enable row level security;
alter table public.forge_label_templates enable row level security;
alter table public.forge_label_template_versions enable row level security;
revoke all on public.forge_label_media_profiles, public.forge_label_templates, public.forge_label_template_versions from anon, authenticated;
grant all on public.forge_label_media_profiles, public.forge_label_templates, public.forge_label_template_versions to service_role;
revoke all on function public.forge_label_template_rules() from public, anon, authenticated;
revoke all on function public.forge_label_version_rules() from public, anon, authenticated;
revoke all on function public.forge_label_media_defaults(uuid) from public, anon, authenticated;
revoke all on function public.forge_label_new_draft(uuid, uuid) from public, anon, authenticated;
revoke all on function public.forge_label_publish(uuid, uuid) from public, anon, authenticated;
grant execute on function public.forge_label_media_defaults(uuid) to service_role;
grant execute on function public.forge_label_new_draft(uuid, uuid) to service_role;
grant execute on function public.forge_label_publish(uuid, uuid) to service_role;

-- ---------------------------------------------------------------------------
-- Permissions
-- ---------------------------------------------------------------------------

insert into public.forge_permission_registry
  (permission_key, feature_key, name, description, permission_group, action, tenant_assignable, tenant_can_scope, default_scope, is_sensitive, requires_confirmation, audit_use, danger_level, sort_order)
values
  ('printing.view', 'label_printing', 'View Labels & Printing', 'See label templates, media profiles, printers and print jobs.', 'Labels & Printing', 'view', true, true, 'organization', false, false, false, 'normal', 10),
  ('printing.print', 'label_printing', 'Print Labels', 'Print labels, and reprint or cancel their own print jobs.', 'Labels & Printing', 'print', true, true, 'organization', false, false, true, 'normal', 20),
  ('printing.templates', 'label_printing', 'Manage Label Templates', 'Design, version and publish label templates, and manage media profiles.', 'Labels & Printing', 'manage_templates', true, false, 'organization', false, false, true, 'normal', 30)
on conflict (permission_key) do update
set feature_key = excluded.feature_key, name = excluded.name, description = excluded.description, permission_group = excluded.permission_group,
    action = excluded.action, tenant_can_scope = excluded.tenant_can_scope, default_scope = excluded.default_scope,
    is_sensitive = excluded.is_sensitive, danger_level = excluded.danger_level, sort_order = excluded.sort_order, updated_at = now();

insert into public.forge_role_template_permissions (template_id, permission_id, allowed, scope)
select rt.id, p.id, true, v.scope
from (values
  ('read-only', 'printing.view', 'organization'),
  ('supervisor', 'printing.view', 'organization'),
  ('supervisor', 'printing.print', 'location'),
  ('safety-manager', 'printing.view', 'organization'),
  ('safety-manager', 'printing.print', 'organization'),
  ('safety-manager', 'printing.templates', 'organization'),
  ('company-admin', 'printing.view', 'organization'),
  ('company-admin', 'printing.print', 'organization'),
  ('company-admin', 'printing.templates', 'organization')
) as v(template_key, permission_key, scope)
join public.forge_role_templates rt on rt.template_key = v.template_key
join public.forge_permission_registry p on p.permission_key = v.permission_key
on conflict (template_id, permission_id) do update set allowed = true, scope = excluded.scope;

insert into public.forge_tenant_role_permissions (role_id, permission_id, allowed, scope)
select r.id, p.id, true, v.scope
from (values
  ('read-only', 'printing.view', 'organization'),
  ('supervisor', 'printing.view', 'organization'),
  ('supervisor', 'printing.print', 'location'),
  ('location-administrator', 'printing.view', 'organization'),
  ('location-administrator', 'printing.print', 'location'),
  ('company-administrator', 'printing.view', 'organization'),
  ('company-administrator', 'printing.print', 'organization'),
  ('company-administrator', 'printing.templates', 'organization'),
  ('company-owner', 'printing.view', 'organization'),
  ('company-owner', 'printing.print', 'organization'),
  ('company-owner', 'printing.templates', 'organization')
) as v(role_key, permission_key, scope)
join public.forge_tenant_roles r on r.role_key = v.role_key
join public.forge_permission_registry p on p.permission_key = v.permission_key
on conflict (role_id, permission_id) do update set allowed = true, scope = excluded.scope;
