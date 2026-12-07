-- Port slice 28: Safety Supplies (28a: catalog, supply rooms, stock, issue, returns, transfers, adjustments, PPE).
--
-- 1.0 had a Safety Supplies module (legacy/forge-platform: industrial_supply_*, /modules/safety-supplies). This slice
-- carries over its catalog, stock and PPE workflows, and fixes what 1.0 got wrong:
--   - Stock is one row per item, size and supply room. Every change goes through forge_supply_apply, which locks the
--     row, writes one movement to an append-only ledger and refuses to go below zero (unless the company allows it).
--     Available = on hand - reserved is computed, never stored. 1.0 compared the new on-hand with the old reserved
--     quantity, so fulfilling a reservation needed twice the stock; the check here uses both new values.
--   - Lots are kept in step with stock: an issue takes from lots first-expiring-first (FEFO), skips expired and
--     quarantined lots, and a transfer moves only the quantity sent (1.0 moved the whole lot).
--   - Serialized items get one asset number per unit received (1.0 made one serial whatever the quantity).
--   - Average cost is weighted by quantity (1.0 overwrote it with the last cost).
--   - An item can require training courses. Issuing it to someone without them current is refused, unless the company
--     allows an override and the person issuing gives a reason (1.0 had the flags but never checked them).
--   - An issue is one record with the recipient, their printed name and signature, and a line per item.
--   - Supply rooms belong to a company location, so location-scoped permissions work as in every other module.
--   - Document numbers come from a counter, not count(*) + 1.
-- Requests and QR request stations (28b), purchasing, counts, kits and inspections (28c), and reports, reminders,
-- imports and the 1.0 data copy (28d) follow.
--
-- Every table changes only inside the functions below (they set forge.supply_workflow).

-- ---------------------------------------------------------------------------
-- Feature and menu
-- ---------------------------------------------------------------------------

insert into public.forge_feature_registry
  (feature_key, name, description, category, feature_type, platform_state, tenant_configurable, location_configurable, user_configurable, requires_entitlement, is_sensitive, sort_order)
values
  ('safety_supplies', 'Safety Supplies', 'Safety supply and PPE inventory: catalog, supply rooms, stock, lots and expiry, serialized equipment, issue with signature, returns, transfers and PPE assignments.', 'Operations', 'module', 'enabled', true, true, true, true, false, 188)
on conflict (feature_key) do update
set name = excluded.name, description = excluded.description, platform_state = excluded.platform_state, updated_at = now();

insert into public.forge_plan_entitlements (plan_id, feature_id, enabled)
select p.id, f.id, true
from public.forge_plans p
cross join public.forge_feature_registry f
where p.plan_key in ('internal-demo', 'enterprise') and f.feature_key = 'safety_supplies'
on conflict (plan_id, feature_id) do update set enabled = excluded.enabled;

insert into public.forge_experience_elements
  (element_key, feature_id, element_type, name, default_label, default_description, route, component_key, category, sort_order, platform_enabled, protection_level, tenant_edit_mode, location_edit_mode, user_edit_mode, can_hide, can_rename, can_reorder, can_duplicate, can_delete, settings)
select 'nav.supplies', f.id, 'menu', 'Safety Supplies', 'Safety Supplies', 'Supply and PPE stock, issue and returns, transfers and PPE assignments.', '/supplies', 'supplies', 'Equipment & Operations', 188, true,
  'configurable', 'presentation', 'presentation', 'preference', true, true, true, false, false,
  '{"route_live": true, "required_permission": "supplies.view"}'::jsonb
from public.forge_feature_registry f
where f.feature_key = 'safety_supplies'
on conflict (element_key) do update
set feature_id = excluded.feature_id, route = excluded.route, category = excluded.category,
    default_description = excluded.default_description, sort_order = excluded.sort_order,
    settings = coalesce(public.forge_experience_elements.settings, '{}'::jsonb) || excluded.settings,
    updated_at = now();

-- ---------------------------------------------------------------------------
-- Settings and helpers
-- ---------------------------------------------------------------------------

create table if not exists public.forge_supply_settings (
  organization_id uuid primary key references public.organizations(id) on delete cascade,
  allow_negative_stock boolean not null default false,
  require_signature boolean not null default true,
  allow_training_override boolean not null default false,
  expiry_warning_days integer not null default 30 check (expiry_warning_days between 1 and 365),
  updated_by uuid references auth.users(id) on delete set null,
  updated_at timestamptz not null default now()
);

comment on table public.forge_supply_settings is 'Safety Supplies settings, one row per company (defaults apply without one).';

create or replace function public.forge_supply_settings_for(p_organization_id uuid)
returns public.forge_supply_settings
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v public.forge_supply_settings;
begin
  select * into v from public.forge_supply_settings where organization_id = p_organization_id;
  if not found then
    v.organization_id := p_organization_id;
    v.allow_negative_stock := false;
    v.require_signature := true;
    v.allow_training_override := false;
    v.expiry_warning_days := 30;
  end if;
  return v;
end;
$$;

create or replace function public.forge_supply_today(p_organization_id uuid)
returns date
language sql
stable
security definer
set search_path = public
as $$
  select (now() at time zone coalesce((select nullif(timezone, '') from public.organizations where id = p_organization_id), 'America/Chicago'))::date;
$$;

create table if not exists public.forge_supply_counters (
  organization_id uuid not null references public.organizations(id) on delete cascade,
  kind text not null,
  last_value integer not null default 0,
  primary key (organization_id, kind)
);

-- Next document number: SSI-000001 (items), FAS-000001 (serialized units), ISS-000001 (issues), TRF-000001 (transfers).
create or replace function public.forge_supply_next_number(p_organization_id uuid, p_kind text)
returns text
language plpgsql
security definer
set search_path = public
as $$
declare
  v_n integer;
begin
  perform set_config('forge.supply_workflow', 'on', true);
  insert into public.forge_supply_counters (organization_id, kind, last_value) values (p_organization_id, p_kind, 1)
  on conflict (organization_id, kind) do update set last_value = public.forge_supply_counters.last_value + 1
  returning last_value into v_n;
  return p_kind || '-' || lpad(v_n::text, 6, '0');
end;
$$;

-- ---------------------------------------------------------------------------
-- Tables
-- ---------------------------------------------------------------------------

create table if not exists public.forge_supply_categories (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  code text not null,
  name text not null check (btrim(name) <> ''),
  is_system boolean not null default false,
  sort_order integer not null default 100,
  archived_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create unique index if not exists forge_supply_categories_code_idx on public.forge_supply_categories (organization_id, code) where archived_at is null;

create table if not exists public.forge_supply_locations (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  location_id uuid not null references public.locations(id) on delete restrict,
  parent_id uuid references public.forge_supply_locations(id) on delete restrict,
  code text not null check (btrim(code) <> ''),
  name text not null check (btrim(name) <> ''),
  kind text not null default 'supply_room' check (kind in ('supply_room','warehouse','cabinet','vehicle','job_site','other')),
  custodian_personnel_id uuid references public.forge_personnel(id) on delete set null,
  notes text,
  archived_at timestamptz,
  created_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create unique index if not exists forge_supply_locations_code_idx on public.forge_supply_locations (organization_id, lower(code)) where archived_at is null;
create index if not exists forge_supply_locations_location_idx on public.forge_supply_locations (organization_id, location_id);

comment on table public.forge_supply_locations is 'Where supplies are kept (supply room, cabinet, vehicle ...), each at a company location.';

create table if not exists public.forge_supply_items (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  item_number text not null,
  name text not null check (btrim(name) <> ''),
  description text,
  category_id uuid references public.forge_supply_categories(id) on delete set null,
  inventory_type text not null default 'consumable' check (inventory_type in ('consumable','reusable','serialized','lot_controlled','employee_assigned')),
  lot_tracking boolean not null default false,
  expiration_tracking boolean not null default false,
  serial_tracking boolean not null default false,
  assign_to_employee boolean not null default false,
  unit_of_measure text not null default 'EA',
  package_quantity numeric(14,4) check (package_quantity is null or package_quantity > 0),
  sku text,
  barcode text,
  upc text,
  manufacturer text,
  model text,
  ppe_category text,
  standards text,
  min_quantity numeric(14,4) check (min_quantity is null or min_quantity >= 0),
  max_quantity numeric(14,4) check (max_quantity is null or max_quantity >= 0),
  reorder_point numeric(14,4) check (reorder_point is null or reorder_point >= 0),
  reorder_quantity numeric(14,4) check (reorder_quantity is null or reorder_quantity >= 0),
  lead_time_days integer check (lead_time_days is null or lead_time_days >= 0),
  standard_cost numeric(14,2) check (standard_cost is null or standard_cost >= 0),
  last_cost numeric(14,2),
  average_cost numeric(14,4),
  replace_after_days integer check (replace_after_days is null or replace_after_days > 0),
  inspection_interval_days integer check (inspection_interval_days is null or inspection_interval_days > 0),
  required_course_ids uuid[] not null default '{}',
  allow_requests boolean not null default true,
  max_per_request numeric(14,4) check (max_per_request is null or max_per_request > 0),
  primary_supply_location_id uuid references public.forge_supply_locations(id) on delete set null,
  notes text,
  archived_at timestamptz,
  created_by uuid references auth.users(id) on delete set null,
  updated_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (max_quantity is null or min_quantity is null or max_quantity >= min_quantity),
  check (not serial_tracking or not lot_tracking)
);

create unique index if not exists forge_supply_items_number_idx on public.forge_supply_items (organization_id, item_number);
create index if not exists forge_supply_items_name_idx on public.forge_supply_items (organization_id, lower(name)) where archived_at is null;
create index if not exists forge_supply_items_barcode_idx on public.forge_supply_items (organization_id, barcode) where barcode is not null;

comment on column public.forge_supply_items.required_course_ids is 'Training courses a person must have current before this item is issued to them.';
comment on column public.forge_supply_items.replace_after_days is 'PPE issued to a person is due for replacement this many days after issue.';

create table if not exists public.forge_supply_variants (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  item_id uuid not null references public.forge_supply_items(id) on delete cascade,
  code text not null check (btrim(code) <> ''),
  name text not null check (btrim(name) <> ''),
  sku text,
  barcode text,
  sort_order integer not null default 0,
  archived_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create unique index if not exists forge_supply_variants_code_idx on public.forge_supply_variants (item_id, upper(code)) where archived_at is null;

comment on table public.forge_supply_variants is 'Sizes or other variants of an item (S, M, L, XL; shoe sizes ...). Stock is kept per variant.';

create table if not exists public.forge_supply_stock (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  item_id uuid not null references public.forge_supply_items(id) on delete restrict,
  variant_id uuid references public.forge_supply_variants(id) on delete restrict,
  supply_location_id uuid not null references public.forge_supply_locations(id) on delete restrict,
  location_id uuid not null references public.locations(id) on delete restrict,
  on_hand numeric(14,4) not null default 0,
  reserved numeric(14,4) not null default 0 check (reserved >= 0),
  available numeric(14,4) generated always as (on_hand - reserved) stored,
  min_quantity numeric(14,4) check (min_quantity is null or min_quantity >= 0),
  max_quantity numeric(14,4) check (max_quantity is null or max_quantity >= 0),
  reorder_point numeric(14,4) check (reorder_point is null or reorder_point >= 0),
  average_cost numeric(14,4),
  last_counted_at timestamptz,
  last_movement_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create unique index if not exists forge_supply_stock_key_idx on public.forge_supply_stock (item_id, variant_id, supply_location_id) nulls not distinct;
create index if not exists forge_supply_stock_location_idx on public.forge_supply_stock (organization_id, location_id);

create table if not exists public.forge_supply_lots (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  item_id uuid not null references public.forge_supply_items(id) on delete restrict,
  variant_id uuid references public.forge_supply_variants(id) on delete restrict,
  supply_location_id uuid not null references public.forge_supply_locations(id) on delete restrict,
  location_id uuid not null references public.locations(id) on delete restrict,
  lot_number text not null check (btrim(lot_number) <> ''),
  manufacturer_lot text,
  quantity numeric(14,4) not null default 0 check (quantity >= 0),
  expires_on date,
  received_on date,
  status text not null default 'current' check (status in ('current','depleted','quarantined')),
  quarantine_reason text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create unique index if not exists forge_supply_lots_key_idx on public.forge_supply_lots (item_id, variant_id, supply_location_id, lot_number) nulls not distinct;
create index if not exists forge_supply_lots_expiry_idx on public.forge_supply_lots (organization_id, expires_on) where status = 'current' and quantity > 0;

create table if not exists public.forge_supply_serials (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  item_id uuid not null references public.forge_supply_items(id) on delete restrict,
  variant_id uuid references public.forge_supply_variants(id) on delete restrict,
  asset_number text not null,
  manufacturer_serial text,
  supply_location_id uuid references public.forge_supply_locations(id) on delete restrict,
  location_id uuid references public.locations(id) on delete restrict,
  status text not null default 'available' check (status in ('available','issued','assigned','out_of_service','lost','retired')),
  condition text not null default 'good' check (condition in ('new','good','fair','damaged','unsafe','lost')),
  assigned_personnel_id uuid references public.forge_personnel(id) on delete set null,
  received_on date,
  in_service_on date,
  last_inspected_on date,
  next_inspection_on date,
  status_note text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (status <> 'available' or supply_location_id is not null)
);

comment on table public.forge_supply_serials is 'Serialized units (harnesses, gas monitors ...). Only available units count as stock in their supply room.';

create unique index if not exists forge_supply_serials_asset_idx on public.forge_supply_serials (organization_id, asset_number);
create unique index if not exists forge_supply_serials_mfr_idx on public.forge_supply_serials (item_id, manufacturer_serial) where manufacturer_serial is not null;
create index if not exists forge_supply_serials_person_idx on public.forge_supply_serials (assigned_personnel_id) where assigned_personnel_id is not null;

-- One issue: what was handed to one person (or a department), with their signature.
create table if not exists public.forge_supply_issues (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  issue_number text not null,
  supply_location_id uuid not null references public.forge_supply_locations(id) on delete restrict,
  location_id uuid not null references public.locations(id) on delete restrict,
  personnel_id uuid references public.forge_personnel(id) on delete set null,
  department_id uuid references public.forge_departments(id) on delete set null,
  recipient_name text not null check (btrim(recipient_name) <> ''),
  signature_data_url text check (signature_data_url is null or (signature_data_url like 'data:image/%' and length(signature_data_url) <= 200000)),
  signed_at timestamptz,
  training_override_reason text,
  note text,
  issued_by uuid references auth.users(id) on delete set null,
  issued_at timestamptz not null default now()
);

create unique index if not exists forge_supply_issues_number_idx on public.forge_supply_issues (organization_id, issue_number);
create index if not exists forge_supply_issues_person_idx on public.forge_supply_issues (personnel_id, issued_at desc);

create table if not exists public.forge_supply_transfers (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  transfer_number text not null,
  from_supply_location_id uuid not null references public.forge_supply_locations(id) on delete restrict,
  to_supply_location_id uuid not null references public.forge_supply_locations(id) on delete restrict,
  department_id uuid references public.forge_departments(id) on delete set null,
  note text,
  transferred_by uuid references auth.users(id) on delete set null,
  transferred_at timestamptz not null default now(),
  check (from_supply_location_id <> to_supply_location_id)
);

create unique index if not exists forge_supply_transfers_number_idx on public.forge_supply_transfers (organization_id, transfer_number);

-- PPE and equipment assigned to a person until it is returned.
create table if not exists public.forge_supply_assignments (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  personnel_id uuid not null references public.forge_personnel(id) on delete restrict,
  item_id uuid not null references public.forge_supply_items(id) on delete restrict,
  variant_id uuid references public.forge_supply_variants(id) on delete restrict,
  serial_id uuid references public.forge_supply_serials(id) on delete restrict,
  lot_id uuid references public.forge_supply_lots(id) on delete restrict,
  issue_id uuid references public.forge_supply_issues(id) on delete restrict,
  location_id uuid not null references public.locations(id) on delete restrict,
  quantity numeric(14,4) not null check (quantity > 0),
  issued_on date not null,
  replacement_due_on date,
  expected_return_on date,
  status text not null default 'assigned' check (status in ('assigned','returned')),
  returned_at timestamptz,
  returned_by uuid references auth.users(id) on delete set null,
  return_condition text check (return_condition in ('good','fair','damaged','unsafe','lost')),
  return_disposition text check (return_disposition in ('return_to_stock','scrap','lost')),
  return_supply_location_id uuid references public.forge_supply_locations(id) on delete restrict,
  return_note text,
  created_at timestamptz not null default now(),
  check ((status = 'returned') = (returned_at is not null))
);

create index if not exists forge_supply_assignments_person_idx on public.forge_supply_assignments (personnel_id, status);
create index if not exists forge_supply_assignments_open_idx on public.forge_supply_assignments (organization_id, replacement_due_on) where status = 'assigned';

-- The ledger: every stock change, signed. on_hand_after is the stock row's on-hand after it.
create table if not exists public.forge_supply_movements (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  kind text not null check (kind in ('receive','issue','return','transfer_out','transfer_in','adjust','ppe_return','reserve','release')),
  item_id uuid not null references public.forge_supply_items(id) on delete restrict,
  variant_id uuid references public.forge_supply_variants(id) on delete restrict,
  supply_location_id uuid not null references public.forge_supply_locations(id) on delete restrict,
  location_id uuid not null references public.locations(id) on delete restrict,
  quantity numeric(14,4) not null,
  reserved_change numeric(14,4) not null default 0,
  on_hand_before numeric(14,4) not null,
  on_hand_after numeric(14,4) not null,
  lot_id uuid references public.forge_supply_lots(id) on delete restrict,
  serial_id uuid references public.forge_supply_serials(id) on delete restrict,
  issue_id uuid references public.forge_supply_issues(id) on delete restrict,
  transfer_id uuid references public.forge_supply_transfers(id) on delete restrict,
  assignment_id uuid references public.forge_supply_assignments(id) on delete restrict,
  personnel_id uuid references public.forge_personnel(id) on delete set null,
  department_id uuid references public.forge_departments(id) on delete set null,
  unit_cost numeric(14,4),
  reason text,
  performed_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now()
);

create index if not exists forge_supply_movements_org_idx on public.forge_supply_movements (organization_id, created_at desc);
create index if not exists forge_supply_movements_item_idx on public.forge_supply_movements (item_id, created_at desc);
create index if not exists forge_supply_movements_person_idx on public.forge_supply_movements (personnel_id, created_at desc) where personnel_id is not null;

create table if not exists public.forge_supply_activity (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  subject_kind text not null check (subject_kind in ('item','location','serial','lot','assignment','settings','category')),
  subject_id uuid,
  action text not null,
  message text not null,
  actor_user_id uuid references auth.users(id) on delete set null,
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);

create index if not exists forge_supply_activity_idx on public.forge_supply_activity (organization_id, subject_kind, subject_id, created_at desc);

create or replace function public.forge_supply_log(p_organization_id uuid, p_kind text, p_subject uuid, p_action text, p_message text, p_actor uuid, p_metadata jsonb default '{}'::jsonb)
returns void
language sql
security definer
set search_path = public
as $$
  insert into public.forge_supply_activity (organization_id, subject_kind, subject_id, action, message, actor_user_id, metadata)
  values (p_organization_id, p_kind, p_subject, p_action, p_message, p_actor, coalesce(p_metadata, '{}'::jsonb));
$$;

-- ---------------------------------------------------------------------------
-- Categories (1.0's eleven system categories)
-- ---------------------------------------------------------------------------

create or replace function public.forge_supply_ensure_categories(p_organization_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  perform set_config('forge.supply_workflow', 'on', true);
  insert into public.forge_supply_categories (organization_id, code, name, is_system, sort_order)
  select p_organization_id, v.code, v.name, true, v.sort_order
  from (values
    ('PPE', 'Personal Protective Equipment', 10),
    ('RESPIRATORY', 'Respiratory Protection', 20),
    ('FALL_PROTECTION', 'Fall Protection', 30),
    ('FIRST_AID', 'First Aid', 40),
    ('EMERGENCY_RESPONSE', 'Emergency Response', 50),
    ('LOTO', 'Lockout / Tagout', 60),
    ('CONFINED_SPACE', 'Confined Space', 70),
    ('WELDING_HOT_WORK', 'Welding & Hot Work', 80),
    ('TRAFFIC_WORK_ZONE', 'Traffic & Work Zone', 90),
    ('GENERAL_SAFETY', 'General Safety', 100),
    ('CUSTOM', 'Other', 110)
  ) as v(code, name, sort_order)
  where not exists (select 1 from public.forge_supply_categories c where c.organization_id = p_organization_id and c.code = v.code and c.archived_at is null);
end;
$$;

create or replace function public.forge_supply_category_save(p_organization_id uuid, p_actor_user_id uuid, p_category_id uuid, p_data jsonb)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_name text := nullif(btrim(p_data->>'name'), '');
  v_code text;
  v_id uuid := p_category_id;
begin
  perform set_config('forge.supply_workflow', 'on', true);
  if v_name is null then
    raise exception 'Give the category a name.' using errcode = '22023';
  end if;
  if (p_data->>'archived')::boolean is true then
    if v_id is null then
      raise exception 'Category not found.' using errcode = 'P0002';
    end if;
    if exists (select 1 from public.forge_supply_categories where id = v_id and is_system) then
      raise exception 'Built-in categories can''t be archived.' using errcode = '22023';
    end if;
    update public.forge_supply_categories set archived_at = now(), updated_at = now() where id = v_id and organization_id = p_organization_id and archived_at is null;
    perform public.forge_supply_log(p_organization_id, 'category', v_id, 'archived', 'Category archived: ' || v_name, p_actor_user_id);
    return v_id;
  end if;
  v_code := upper(regexp_replace(v_name, '[^A-Za-z0-9]+', '_', 'g'));
  v_code := btrim(v_code, '_');
  if v_id is null then
    if exists (select 1 from public.forge_supply_categories where organization_id = p_organization_id and archived_at is null and (code = v_code or lower(name) = lower(v_name))) then
      raise exception 'A category named "%" already exists.', v_name using errcode = '23505';
    end if;
    insert into public.forge_supply_categories (organization_id, code, name, sort_order)
    values (p_organization_id, v_code, v_name, coalesce(nullif(p_data->>'sort_order', '')::integer, 200))
    returning id into v_id;
    perform public.forge_supply_log(p_organization_id, 'category', v_id, 'created', 'Category added: ' || v_name, p_actor_user_id);
  else
    update public.forge_supply_categories
    set name = v_name, sort_order = coalesce(nullif(p_data->>'sort_order', '')::integer, sort_order), updated_at = now()
    where id = v_id and organization_id = p_organization_id and archived_at is null;
    if not found then
      raise exception 'Category not found.' using errcode = 'P0002';
    end if;
  end if;
  return v_id;
end;
$$;

-- ---------------------------------------------------------------------------
-- Supply rooms
-- ---------------------------------------------------------------------------

create or replace function public.forge_supply_location_save(p_organization_id uuid, p_actor_user_id uuid, p_supply_location_id uuid, p_data jsonb)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_id uuid := p_supply_location_id;
  v_old public.forge_supply_locations;
  v_name text := nullif(btrim(p_data->>'name'), '');
  v_code text := nullif(upper(btrim(p_data->>'code')), '');
  v_location uuid := nullif(p_data->>'location_id', '')::uuid;
  v_parent uuid := nullif(p_data->>'parent_id', '')::uuid;
begin
  perform set_config('forge.supply_workflow', 'on', true);
  if v_name is null then
    raise exception 'Give the supply room a name.' using errcode = '22023';
  end if;
  if v_location is null or not exists (select 1 from public.locations where id = v_location and organization_id = p_organization_id) then
    raise exception 'Choose the location the supply room is at.' using errcode = '22023';
  end if;
  v_code := coalesce(v_code, btrim(upper(regexp_replace(v_name, '[^A-Za-z0-9]+', '-', 'g')), '-'));
  if exists (select 1 from public.forge_supply_locations where organization_id = p_organization_id and archived_at is null and lower(code) = lower(v_code) and id is distinct from v_id) then
    raise exception 'Another supply room already uses the code %.', v_code using errcode = '23505';
  end if;
  if v_parent is not null then
    if v_parent = v_id then
      raise exception 'A supply room can''t be inside itself.' using errcode = '22023';
    end if;
    if not exists (select 1 from public.forge_supply_locations where id = v_parent and organization_id = p_organization_id and archived_at is null and location_id = v_location) then
      raise exception 'The supply room it is inside must be at the same location.' using errcode = '22023';
    end if;
  end if;

  if v_id is null then
    insert into public.forge_supply_locations (organization_id, location_id, parent_id, code, name, kind, custodian_personnel_id, notes, created_by)
    values (p_organization_id, v_location, v_parent, v_code, v_name, coalesce(nullif(p_data->>'kind', ''), 'supply_room'),
      nullif(p_data->>'custodian_personnel_id', '')::uuid, nullif(btrim(p_data->>'notes'), ''), p_actor_user_id)
    returning id into v_id;
    perform public.forge_supply_log(p_organization_id, 'location', v_id, 'created', 'Supply room added: ' || v_name, p_actor_user_id);
  else
    select * into v_old from public.forge_supply_locations where id = v_id and organization_id = p_organization_id and archived_at is null for update;
    if not found then
      raise exception 'Supply room not found.' using errcode = 'P0002';
    end if;
    if v_old.location_id <> v_location and exists (select 1 from public.forge_supply_stock where supply_location_id = v_id and on_hand <> 0) then
      raise exception 'Move or use up the stock before moving the supply room to another location.' using errcode = '22023';
    end if;
    update public.forge_supply_locations
    set location_id = v_location, parent_id = v_parent, code = v_code, name = v_name, kind = coalesce(nullif(p_data->>'kind', ''), kind),
        custodian_personnel_id = nullif(p_data->>'custodian_personnel_id', '')::uuid, notes = nullif(btrim(p_data->>'notes'), ''), updated_at = now()
    where id = v_id;
    -- Stock rows carry the location for scoping.
    update public.forge_supply_stock set location_id = v_location, updated_at = now() where supply_location_id = v_id and location_id <> v_location;
    update public.forge_supply_lots set location_id = v_location, updated_at = now() where supply_location_id = v_id and location_id <> v_location;
    update public.forge_supply_serials set location_id = v_location, updated_at = now() where supply_location_id = v_id and location_id is distinct from v_location;
    perform public.forge_supply_log(p_organization_id, 'location', v_id, 'updated', 'Supply room updated: ' || v_name, p_actor_user_id);
  end if;
  return v_id;
end;
$$;

create or replace function public.forge_supply_location_archive(p_organization_id uuid, p_actor_user_id uuid, p_supply_location_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v public.forge_supply_locations;
begin
  perform set_config('forge.supply_workflow', 'on', true);
  select * into v from public.forge_supply_locations where id = p_supply_location_id and organization_id = p_organization_id and archived_at is null for update;
  if not found then
    raise exception 'Supply room not found.' using errcode = 'P0002';
  end if;
  if exists (select 1 from public.forge_supply_stock where supply_location_id = v.id and (on_hand <> 0 or reserved <> 0)) then
    raise exception 'Move or use up the stock in % before archiving it.', v.name using errcode = '22023';
  end if;
  if exists (select 1 from public.forge_supply_serials where supply_location_id = v.id and status in ('available','out_of_service')) then
    raise exception 'Move the serialized equipment in % before archiving it.', v.name using errcode = '22023';
  end if;
  if exists (select 1 from public.forge_supply_locations where parent_id = v.id and archived_at is null) then
    raise exception 'Archive or move the supply rooms inside % first.', v.name using errcode = '22023';
  end if;
  update public.forge_supply_locations set archived_at = now(), updated_at = now() where id = v.id;
  update public.forge_supply_items set primary_supply_location_id = null, updated_at = now() where primary_supply_location_id = v.id;
  perform public.forge_supply_log(p_organization_id, 'location', v.id, 'archived', 'Supply room archived: ' || v.name, p_actor_user_id);
end;
$$;

-- ---------------------------------------------------------------------------
-- Items and variants
-- ---------------------------------------------------------------------------

create or replace function public.forge_supply_item_save(p_organization_id uuid, p_actor_user_id uuid, p_item_id uuid, p_data jsonb)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_id uuid := p_item_id;
  v_old public.forge_supply_items;
  v_name text := nullif(btrim(p_data->>'name'), '');
  v_type text := coalesce(nullif(p_data->>'inventory_type', ''), 'consumable');
  v_serial boolean := coalesce((p_data->>'serial_tracking')::boolean, v_type = 'serialized');
  v_lot boolean := coalesce((p_data->>'lot_tracking')::boolean, v_type = 'lot_controlled');
  v_expiry boolean := coalesce((p_data->>'expiration_tracking')::boolean, false);
  v_courses uuid[] := coalesce((select array_agg(distinct value::uuid) from jsonb_array_elements_text(coalesce(p_data->'required_course_ids', '[]'::jsonb))), '{}');
  v_category uuid := nullif(p_data->>'category_id', '')::uuid;
  v_primary uuid := nullif(p_data->>'primary_supply_location_id', '')::uuid;
  v_has_stock boolean;
begin
  perform set_config('forge.supply_workflow', 'on', true);
  if v_name is null then
    raise exception 'Give the item a name.' using errcode = '22023';
  end if;
  if v_serial and v_lot then
    raise exception 'An item is tracked by serial number or by lot, not both.' using errcode = '22023';
  end if;
  if v_expiry and not v_lot then
    raise exception 'Expiration dates are kept per lot: turn on lot tracking for this item.' using errcode = '22023';
  end if;
  if v_category is not null and not exists (select 1 from public.forge_supply_categories where id = v_category and organization_id = p_organization_id and archived_at is null) then
    raise exception 'Category not found.' using errcode = '22023';
  end if;
  if v_primary is not null and not exists (select 1 from public.forge_supply_locations where id = v_primary and organization_id = p_organization_id and archived_at is null) then
    raise exception 'Supply room not found.' using errcode = '22023';
  end if;
  if exists (select 1 from unnest(v_courses) c where not exists (select 1 from public.forge_training_courses t where t.id = c and t.organization_id = p_organization_id)) then
    raise exception 'A required training course wasn''t found.' using errcode = '22023';
  end if;
  if nullif(btrim(p_data->>'barcode'), '') is not null and exists (
    select 1 from public.forge_supply_items where organization_id = p_organization_id and archived_at is null and barcode = btrim(p_data->>'barcode') and id is distinct from v_id
  ) then
    raise exception 'Another item already uses barcode %.', btrim(p_data->>'barcode') using errcode = '23505';
  end if;

  if v_id is not null then
    select * into v_old from public.forge_supply_items where id = v_id and organization_id = p_organization_id for update;
    if not found or v_old.archived_at is not null then
      raise exception 'Item not found.' using errcode = 'P0002';
    end if;
    v_has_stock := exists (select 1 from public.forge_supply_movements where item_id = v_id);
    if v_has_stock and (v_old.serial_tracking <> v_serial or v_old.lot_tracking <> v_lot) then
      raise exception 'Serial and lot tracking can''t be changed once the item has stock movements.' using errcode = '22023';
    end if;
  end if;

  if v_id is null then
    insert into public.forge_supply_items (organization_id, item_number, name, created_by, updated_by)
    values (p_organization_id, coalesce(nullif(btrim(p_data->>'item_number'), ''), public.forge_supply_next_number(p_organization_id, 'SSI')), v_name, p_actor_user_id, p_actor_user_id)
    returning id into v_id;
  end if;

  update public.forge_supply_items set
    name = v_name,
    description = nullif(btrim(p_data->>'description'), ''),
    category_id = v_category,
    inventory_type = v_type,
    lot_tracking = v_lot,
    expiration_tracking = v_expiry,
    serial_tracking = v_serial,
    assign_to_employee = coalesce((p_data->>'assign_to_employee')::boolean, v_type = 'employee_assigned'),
    unit_of_measure = coalesce(nullif(upper(btrim(p_data->>'unit_of_measure')), ''), 'EA'),
    package_quantity = nullif(p_data->>'package_quantity', '')::numeric,
    sku = nullif(btrim(p_data->>'sku'), ''),
    barcode = nullif(btrim(p_data->>'barcode'), ''),
    upc = nullif(btrim(p_data->>'upc'), ''),
    manufacturer = nullif(btrim(p_data->>'manufacturer'), ''),
    model = nullif(btrim(p_data->>'model'), ''),
    ppe_category = nullif(btrim(p_data->>'ppe_category'), ''),
    standards = nullif(btrim(p_data->>'standards'), ''),
    min_quantity = nullif(p_data->>'min_quantity', '')::numeric,
    max_quantity = nullif(p_data->>'max_quantity', '')::numeric,
    reorder_point = nullif(p_data->>'reorder_point', '')::numeric,
    reorder_quantity = nullif(p_data->>'reorder_quantity', '')::numeric,
    lead_time_days = nullif(p_data->>'lead_time_days', '')::integer,
    standard_cost = nullif(p_data->>'standard_cost', '')::numeric,
    replace_after_days = nullif(p_data->>'replace_after_days', '')::integer,
    inspection_interval_days = nullif(p_data->>'inspection_interval_days', '')::integer,
    required_course_ids = v_courses,
    allow_requests = coalesce((p_data->>'allow_requests')::boolean, true),
    max_per_request = nullif(p_data->>'max_per_request', '')::numeric,
    primary_supply_location_id = v_primary,
    notes = nullif(btrim(p_data->>'notes'), ''),
    updated_by = p_actor_user_id,
    updated_at = now()
  where id = v_id;

  perform public.forge_supply_log(p_organization_id, 'item', v_id, case when p_item_id is null then 'created' else 'updated' end,
    case when p_item_id is null then 'Item added: ' else 'Item updated: ' end || v_name, p_actor_user_id);
  return v_id;
end;
$$;

create or replace function public.forge_supply_item_archive(p_organization_id uuid, p_actor_user_id uuid, p_item_id uuid, p_restore boolean default false)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v public.forge_supply_items;
begin
  perform set_config('forge.supply_workflow', 'on', true);
  select * into v from public.forge_supply_items where id = p_item_id and organization_id = p_organization_id for update;
  if not found then
    raise exception 'Item not found.' using errcode = 'P0002';
  end if;
  if p_restore then
    update public.forge_supply_items set archived_at = null, updated_by = p_actor_user_id, updated_at = now() where id = v.id;
    perform public.forge_supply_log(p_organization_id, 'item', v.id, 'restored', 'Item restored: ' || v.name, p_actor_user_id);
    return;
  end if;
  if exists (select 1 from public.forge_supply_stock where item_id = v.id and (on_hand <> 0 or reserved <> 0)) then
    raise exception 'Use up, return or adjust the stock of % before archiving it.', v.name using errcode = '22023';
  end if;
  if exists (select 1 from public.forge_supply_assignments where item_id = v.id and status = 'assigned') then
    raise exception '% is still assigned to people. Record the returns first.', v.name using errcode = '22023';
  end if;
  update public.forge_supply_items set archived_at = now(), updated_by = p_actor_user_id, updated_at = now() where id = v.id;
  perform public.forge_supply_log(p_organization_id, 'item', v.id, 'archived', 'Item archived: ' || v.name, p_actor_user_id);
end;
$$;

create or replace function public.forge_supply_variant_save(p_organization_id uuid, p_actor_user_id uuid, p_item_id uuid, p_variant_id uuid, p_data jsonb)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_id uuid := p_variant_id;
  v_name text := nullif(btrim(p_data->>'name'), '');
  v_code text := nullif(upper(btrim(p_data->>'code')), '');
  v_item public.forge_supply_items;
begin
  perform set_config('forge.supply_workflow', 'on', true);
  select * into v_item from public.forge_supply_items where id = p_item_id and organization_id = p_organization_id and archived_at is null;
  if not found then
    raise exception 'Item not found.' using errcode = 'P0002';
  end if;
  if (p_data->>'archived')::boolean is true then
    if exists (select 1 from public.forge_supply_stock where variant_id = v_id and (on_hand <> 0 or reserved <> 0)) then
      raise exception 'Use up or move the stock of this size before removing it.' using errcode = '22023';
    end if;
    update public.forge_supply_variants set archived_at = now(), updated_at = now() where id = v_id and item_id = p_item_id and archived_at is null;
    perform public.forge_supply_log(p_organization_id, 'item', p_item_id, 'variant_removed', 'Size removed from ' || v_item.name, p_actor_user_id, jsonb_build_object('variant_id', v_id));
    return v_id;
  end if;
  v_name := coalesce(v_name, v_code);
  v_code := coalesce(v_code, upper(regexp_replace(v_name, '\s+', '', 'g')));
  if v_name is null then
    raise exception 'Give the size a name.' using errcode = '22023';
  end if;
  if exists (select 1 from public.forge_supply_variants where item_id = p_item_id and archived_at is null and upper(code) = v_code and id is distinct from v_id) then
    raise exception '% already has a size %.', v_item.name, v_code using errcode = '23505';
  end if;
  if v_id is null then
    insert into public.forge_supply_variants (organization_id, item_id, code, name, sku, barcode, sort_order)
    values (p_organization_id, p_item_id, v_code, v_name, nullif(btrim(p_data->>'sku'), ''), nullif(btrim(p_data->>'barcode'), ''),
      coalesce(nullif(p_data->>'sort_order', '')::integer, (select coalesce(max(sort_order), 0) + 1 from public.forge_supply_variants where item_id = p_item_id)))
    returning id into v_id;
    perform public.forge_supply_log(p_organization_id, 'item', p_item_id, 'variant_added', 'Size ' || v_name || ' added to ' || v_item.name, p_actor_user_id, jsonb_build_object('variant_id', v_id));
  else
    update public.forge_supply_variants set code = v_code, name = v_name, sku = nullif(btrim(p_data->>'sku'), ''), barcode = nullif(btrim(p_data->>'barcode'), ''),
      sort_order = coalesce(nullif(p_data->>'sort_order', '')::integer, sort_order), updated_at = now()
    where id = v_id and item_id = p_item_id and archived_at is null;
    if not found then
      raise exception 'Size not found.' using errcode = 'P0002';
    end if;
  end if;
  return v_id;
end;
$$;

-- ---------------------------------------------------------------------------
-- Stock: the one place on-hand and reserved change
-- ---------------------------------------------------------------------------

-- Checks an item, size and supply room belong together and to the company. Returns the supply room's location.
create or replace function public.forge_supply_check_line(p_organization_id uuid, p_item_id uuid, p_variant_id uuid, p_supply_location_id uuid)
returns uuid
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_location uuid;
begin
  if not exists (select 1 from public.forge_supply_items where id = p_item_id and organization_id = p_organization_id) then
    raise exception 'Item not found.' using errcode = 'P0002';
  end if;
  if p_variant_id is not null and not exists (select 1 from public.forge_supply_variants where id = p_variant_id and item_id = p_item_id) then
    raise exception 'That size isn''t one of the item''s sizes.' using errcode = '22023';
  end if;
  if p_variant_id is null and exists (select 1 from public.forge_supply_variants where item_id = p_item_id and archived_at is null) then
    raise exception 'Choose a size for %.', (select name from public.forge_supply_items where id = p_item_id) using errcode = '22023';
  end if;
  select location_id into v_location from public.forge_supply_locations where id = p_supply_location_id and organization_id = p_organization_id and archived_at is null;
  if v_location is null then
    raise exception 'Supply room not found.' using errcode = 'P0002';
  end if;
  return v_location;
end;
$$;

-- Apply a change to one stock row and write it to the ledger. p_extra carries the movement's links:
-- lot_id, serial_id, issue_id, transfer_id, assignment_id, personnel_id, department_id, unit_cost, reason.
create or replace function public.forge_supply_apply(
  p_organization_id uuid, p_actor_user_id uuid, p_kind text,
  p_item_id uuid, p_variant_id uuid, p_supply_location_id uuid,
  p_quantity numeric, p_reserved_change numeric, p_extra jsonb default '{}'::jsonb)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_location uuid := public.forge_supply_check_line(p_organization_id, p_item_id, p_variant_id, p_supply_location_id);
  v_stock public.forge_supply_stock;
  v_settings public.forge_supply_settings := public.forge_supply_settings_for(p_organization_id);
  v_on_hand numeric;
  v_reserved numeric;
  v_movement uuid;
  v_cost numeric := nullif(p_extra->>'unit_cost', '')::numeric;
  v_name text;
begin
  perform set_config('forge.supply_workflow', 'on', true);
  insert into public.forge_supply_stock (organization_id, item_id, variant_id, supply_location_id, location_id)
  values (p_organization_id, p_item_id, p_variant_id, p_supply_location_id, v_location)
  on conflict (item_id, variant_id, supply_location_id) do nothing;

  select * into v_stock from public.forge_supply_stock
  where item_id = p_item_id and variant_id is not distinct from p_variant_id and supply_location_id = p_supply_location_id
  for update;

  v_on_hand := v_stock.on_hand + coalesce(p_quantity, 0);
  v_reserved := v_stock.reserved + coalesce(p_reserved_change, 0);
  if v_reserved < 0 then
    v_reserved := 0;
  end if;

  -- Both new values: taking reserved stock lowers on-hand and reserved together.
  if (coalesce(p_quantity, 0) < 0 or coalesce(p_reserved_change, 0) > 0) and not v_settings.allow_negative_stock and (v_on_hand < 0 or v_on_hand - v_reserved < 0) then
    select name into v_name from public.forge_supply_items where id = p_item_id;
    raise exception 'Not enough % in stock: % available.', v_name, trim_scale(v_stock.on_hand - v_stock.reserved)::text using errcode = '22023';
  end if;

  update public.forge_supply_stock
  set on_hand = v_on_hand,
      reserved = v_reserved,
      average_cost = case
        when p_kind = 'receive' and v_cost is not null and v_on_hand > 0 then
          round(((greatest(v_stock.on_hand, 0) * coalesce(v_stock.average_cost, v_cost)) + (p_quantity * v_cost)) / (greatest(v_stock.on_hand, 0) + p_quantity), 4)
        else average_cost end,
      last_counted_at = case when p_kind = 'adjust' and (p_extra->>'counted')::boolean then now() else last_counted_at end,
      last_movement_at = now(),
      updated_at = now()
  where id = v_stock.id;

  insert into public.forge_supply_movements (organization_id, kind, item_id, variant_id, supply_location_id, location_id, quantity, reserved_change, on_hand_before, on_hand_after,
    lot_id, serial_id, issue_id, transfer_id, assignment_id, personnel_id, department_id, unit_cost, reason, performed_by)
  values (p_organization_id, p_kind, p_item_id, p_variant_id, p_supply_location_id, v_location, coalesce(p_quantity, 0), coalesce(p_reserved_change, 0), v_stock.on_hand, v_on_hand,
    nullif(p_extra->>'lot_id', '')::uuid, nullif(p_extra->>'serial_id', '')::uuid, nullif(p_extra->>'issue_id', '')::uuid, nullif(p_extra->>'transfer_id', '')::uuid,
    nullif(p_extra->>'assignment_id', '')::uuid, nullif(p_extra->>'personnel_id', '')::uuid, nullif(p_extra->>'department_id', '')::uuid,
    coalesce(v_cost, v_stock.average_cost), nullif(btrim(p_extra->>'reason'), ''), p_actor_user_id)
  returning id into v_movement;

  if p_kind = 'receive' and v_cost is not null then
    update public.forge_supply_items i
    set last_cost = v_cost,
        average_cost = (select round(sum(s.on_hand * coalesce(s.average_cost, v_cost)) / nullif(sum(s.on_hand), 0), 4) from public.forge_supply_stock s where s.item_id = i.id and s.on_hand > 0),
        updated_at = now()
    where i.id = p_item_id;
  end if;

  return v_movement;
end;
$$;

-- Take p_quantity from an item's lots in a supply room: the named lot, or first-expiring-first.
-- Expired and quarantined lots are never used. Returns [{ lot_id, quantity }].
create or replace function public.forge_supply_take_lots(p_organization_id uuid, p_item_id uuid, p_variant_id uuid, p_supply_location_id uuid, p_quantity numeric, p_lot_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_today date := public.forge_supply_today(p_organization_id);
  v_left numeric := p_quantity;
  v_take numeric;
  v_lot record;
  v_out jsonb := '[]'::jsonb;
  v_name text;
begin
  perform set_config('forge.supply_workflow', 'on', true);
  for v_lot in
    select * from public.forge_supply_lots
    where item_id = p_item_id and variant_id is not distinct from p_variant_id and supply_location_id = p_supply_location_id
      and (p_lot_id is null or id = p_lot_id)
    order by expires_on nulls last, received_on nulls last, created_at
    for update
  loop
    exit when v_left <= 0;
    if p_lot_id is not null then
      if v_lot.status = 'quarantined' then
        raise exception 'Lot % is quarantined.', v_lot.lot_number using errcode = '22023';
      end if;
      if v_lot.expires_on is not null and v_lot.expires_on < v_today then
        raise exception 'Lot % expired on %.', v_lot.lot_number, to_char(v_lot.expires_on, 'Mon DD, YYYY') using errcode = '22023';
      end if;
    end if;
    continue when v_lot.status <> 'current' or v_lot.quantity <= 0 or (v_lot.expires_on is not null and v_lot.expires_on < v_today);
    v_take := least(v_lot.quantity, v_left);
    update public.forge_supply_lots
    set quantity = quantity - v_take, status = case when quantity - v_take = 0 then 'depleted' else status end, updated_at = now()
    where id = v_lot.id;
    v_out := v_out || jsonb_build_array(jsonb_build_object('lot_id', v_lot.id, 'quantity', v_take));
    v_left := v_left - v_take;
  end loop;
  if v_left > 0 then
    select name into v_name from public.forge_supply_items where id = p_item_id;
    if p_lot_id is not null then
      raise exception 'The lot doesn''t have enough %.', v_name using errcode = '22023';
    end if;
    raise exception 'Not enough in-date % in lots here: short by %.', v_name, trim_scale(v_left)::text using errcode = '22023';
  end if;
  return v_out;
end;
$$;

-- Put p_quantity into a lot (made if it doesn't exist in that supply room). Returns the lot id.
create or replace function public.forge_supply_put_lot(p_organization_id uuid, p_item_id uuid, p_variant_id uuid, p_supply_location_id uuid,
  p_lot_number text, p_quantity numeric, p_expires_on date, p_received_on date, p_manufacturer_lot text)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_id uuid;
  v_location uuid := (select location_id from public.forge_supply_locations where id = p_supply_location_id);
begin
  perform set_config('forge.supply_workflow', 'on', true);
  if nullif(btrim(p_lot_number), '') is null then
    raise exception 'Enter the lot number.' using errcode = '22023';
  end if;
  insert into public.forge_supply_lots (organization_id, item_id, variant_id, supply_location_id, location_id, lot_number, manufacturer_lot, quantity, expires_on, received_on)
  values (p_organization_id, p_item_id, p_variant_id, p_supply_location_id, v_location, btrim(p_lot_number), nullif(btrim(p_manufacturer_lot), ''), p_quantity, p_expires_on, p_received_on)
  on conflict (item_id, variant_id, supply_location_id, lot_number) do update
  set quantity = public.forge_supply_lots.quantity + excluded.quantity,
      status = case when public.forge_supply_lots.status = 'depleted' then 'current' else public.forge_supply_lots.status end,
      expires_on = coalesce(public.forge_supply_lots.expires_on, excluded.expires_on),
      updated_at = now()
  returning id into v_id;
  return v_id;
end;
$$;

-- Serials named on a line: each must be the item's (and size's), in the supply room and in the wanted status.
create or replace function public.forge_supply_line_serials(p_organization_id uuid, p_line jsonb, p_item_id uuid, p_variant_id uuid, p_supply_location_id uuid, p_statuses text[])
returns uuid[]
language plpgsql
security definer
set search_path = public
as $$
declare
  v_ids uuid[] := coalesce((select array_agg(distinct value::uuid) from jsonb_array_elements_text(coalesce(p_line->'serial_ids', '[]'::jsonb))), '{}');
  v_bad text;
begin
  select coalesce(s.asset_number, x::text) into v_bad
  from unnest(v_ids) x
  left join public.forge_supply_serials s on s.id = x and s.organization_id = p_organization_id
  where s.id is null or s.item_id <> p_item_id or s.variant_id is distinct from p_variant_id
     or (p_supply_location_id is not null and s.supply_location_id is distinct from p_supply_location_id)
     or not (s.status = any(p_statuses))
  limit 1;
  if v_bad is not null then
    raise exception 'Unit % isn''t available for this.', v_bad using errcode = '22023';
  end if;
  return v_ids;
end;
$$;

-- Training courses a person still needs before an item can be issued to them (titles).
create or replace function public.forge_supply_training_missing(p_organization_id uuid, p_personnel_id uuid, p_item_id uuid)
returns text[]
language sql
stable
security definer
set search_path = public
as $$
  select coalesce(array_agg(co.title order by co.title), '{}')
  from public.forge_supply_items i
  cross join lateral unnest(i.required_course_ids) as need(course_id)
  join public.forge_training_courses co on co.id = need.course_id
  where i.id = p_item_id and i.organization_id = p_organization_id
    and not exists (
      select 1 from public.forge_training_completions tc
      where tc.organization_id = p_organization_id and tc.personnel_id = p_personnel_id and tc.course_id = need.course_id
        and tc.result in ('passed','completed') and tc.approval_status = 'approved' and tc.archived_at is null
        and (tc.expires_at is null or tc.expires_at >= public.forge_supply_today(p_organization_id))
    );
$$;

-- ---------------------------------------------------------------------------
-- Workflows
-- ---------------------------------------------------------------------------

-- Receive stock into a supply room.
-- p_data: { item_id, variant_id, supply_location_id, quantity, unit_cost, lot_number, manufacturer_lot, expires_on, received_on,
--           serials: ["mfr serial or blank", ...] (one per unit for a serialized item), reason }
create or replace function public.forge_supply_receive(p_organization_id uuid, p_actor_user_id uuid, p_data jsonb)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_item public.forge_supply_items;
  v_variant uuid := nullif(p_data->>'variant_id', '')::uuid;
  v_room uuid := nullif(p_data->>'supply_location_id', '')::uuid;
  v_qty numeric := nullif(p_data->>'quantity', '')::numeric;
  v_today date := public.forge_supply_today(p_organization_id);
  v_received date := coalesce(nullif(p_data->>'received_on', '')::date, v_today);
  v_expires date := nullif(p_data->>'expires_on', '')::date;
  v_lot uuid;
  v_serials jsonb := coalesce(p_data->'serials', '[]'::jsonb);
  v_serial_ids uuid[] := '{}';
  v_sid uuid;
  v_mfr text;
  v_location uuid;
  v_movement uuid;
begin
  perform set_config('forge.supply_workflow', 'on', true);
  select * into v_item from public.forge_supply_items where id = nullif(p_data->>'item_id', '')::uuid and organization_id = p_organization_id and archived_at is null;
  if not found then
    raise exception 'Item not found.' using errcode = 'P0002';
  end if;
  if v_qty is null or v_qty <= 0 then
    raise exception 'Enter a quantity over zero.' using errcode = '22023';
  end if;
  if nullif(p_data->>'unit_cost', '')::numeric < 0 then
    raise exception 'The unit cost can''t be negative.' using errcode = '22023';
  end if;
  v_location := public.forge_supply_check_line(p_organization_id, v_item.id, v_variant, v_room);
  if v_item.expiration_tracking and v_expires is null then
    raise exception 'Enter the expiration date for %.', v_item.name using errcode = '22023';
  end if;
  if v_expires is not null and v_expires < v_today then
    raise exception 'That stock is already expired.' using errcode = '22023';
  end if;
  if v_item.lot_tracking then
    v_lot := public.forge_supply_put_lot(p_organization_id, v_item.id, v_variant, v_room, p_data->>'lot_number', v_qty, v_expires, v_received, p_data->>'manufacturer_lot');
  end if;
  if v_item.serial_tracking then
    if v_qty <> trunc(v_qty) then
      raise exception 'Serialized items are received in whole units.' using errcode = '22023';
    end if;
    if jsonb_array_length(v_serials) not in (0, v_qty::integer) then
      raise exception 'Enter a serial number for each of the % units, or none.', v_qty::integer using errcode = '22023';
    end if;
    for i in 1..v_qty::integer loop
      v_mfr := nullif(btrim(v_serials->>(i - 1)), '');
      if v_mfr is not null and exists (select 1 from public.forge_supply_serials where item_id = v_item.id and manufacturer_serial = v_mfr) then
        raise exception 'Serial number % is already recorded for %.', v_mfr, v_item.name using errcode = '23505';
      end if;
      insert into public.forge_supply_serials (organization_id, item_id, variant_id, asset_number, manufacturer_serial, supply_location_id, location_id, status, condition, received_on,
        next_inspection_on)
      values (p_organization_id, v_item.id, v_variant, public.forge_supply_next_number(p_organization_id, 'FAS'), v_mfr, v_room, v_location, 'available', 'new', v_received,
        case when v_item.inspection_interval_days is not null then v_received + v_item.inspection_interval_days end)
      returning id into v_sid;
      v_serial_ids := v_serial_ids || v_sid;
      perform public.forge_supply_apply(p_organization_id, p_actor_user_id, 'receive', v_item.id, v_variant, v_room, 1, 0,
        jsonb_build_object('serial_id', v_sid, 'unit_cost', p_data->>'unit_cost', 'reason', p_data->>'reason'));
    end loop;
    return jsonb_build_object('serial_ids', to_jsonb(v_serial_ids));
  end if;
  v_movement := public.forge_supply_apply(p_organization_id, p_actor_user_id, 'receive', v_item.id, v_variant, v_room, v_qty, 0,
    jsonb_build_object('lot_id', v_lot, 'unit_cost', p_data->>'unit_cost', 'reason', p_data->>'reason'));
  return jsonb_build_object('movement_id', v_movement, 'lot_id', v_lot);
end;
$$;

-- Issue supplies from one supply room to a person (or a department), with their signature.
-- p_data: { supply_location_id, personnel_id, department_id, recipient_name, signature_data_url, note, training_override_reason,
--           lines: [{ item_id, variant_id, quantity, lot_id, serial_ids: [], assign, replacement_due_on, expected_return_on }] }
-- A line is assigned to the person (PPE they keep until returned) when it says so or the item is assigned by default.
create or replace function public.forge_supply_issue(p_organization_id uuid, p_actor_user_id uuid, p_data jsonb)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_settings public.forge_supply_settings := public.forge_supply_settings_for(p_organization_id);
  v_room uuid := nullif(p_data->>'supply_location_id', '')::uuid;
  v_person uuid := nullif(p_data->>'personnel_id', '')::uuid;
  v_department uuid := nullif(p_data->>'department_id', '')::uuid;
  v_name text := nullif(btrim(p_data->>'recipient_name'), '');
  v_signature text := nullif(p_data->>'signature_data_url', '');
  v_override text := nullif(btrim(p_data->>'training_override_reason'), '');
  v_today date := public.forge_supply_today(p_organization_id);
  v_location uuid;
  v_issue uuid;
  v_line jsonb;
  v_item public.forge_supply_items;
  v_variant uuid;
  v_qty numeric;
  v_assign boolean;
  v_missing text[];
  v_serials uuid[];
  v_sid uuid;
  v_lots jsonb;
  v_lot jsonb;
  v_assignment uuid;
  v_extra jsonb;
begin
  perform set_config('forge.supply_workflow', 'on', true);
  select location_id into v_location from public.forge_supply_locations where id = v_room and organization_id = p_organization_id and archived_at is null;
  if v_location is null then
    raise exception 'Choose the supply room it''s issued from.' using errcode = '22023';
  end if;
  if coalesce(jsonb_typeof(p_data->'lines'), '') <> 'array' or jsonb_array_length(p_data->'lines') = 0 then
    raise exception 'Add at least one item.' using errcode = '22023';
  end if;
  if v_person is not null then
    if not exists (select 1 from public.forge_personnel where id = v_person and organization_id = p_organization_id and archived_at is null) then
      raise exception 'Person not found.' using errcode = 'P0002';
    end if;
    v_name := coalesce(v_name, (select btrim(coalesce(first_name, '') || ' ' || coalesce(last_name, '')) from public.forge_personnel where id = v_person));
    v_department := coalesce(v_department, (select department_id from public.forge_personnel where id = v_person));
  end if;
  if v_department is not null and not exists (select 1 from public.forge_departments where id = v_department and organization_id = p_organization_id) then
    raise exception 'Department not found.' using errcode = 'P0002';
  end if;
  if v_name is null then
    raise exception 'Enter who is receiving the supplies.' using errcode = '22023';
  end if;
  if v_settings.require_signature and v_signature is null then
    raise exception 'The person receiving the supplies must sign.' using errcode = '22023';
  end if;
  if v_signature is not null and (v_signature not like 'data:image/%' or length(v_signature) > 200000) then
    raise exception 'The signature couldn''t be read. Sign again.' using errcode = '22023';
  end if;
  if v_override is not null and not v_settings.allow_training_override then
    raise exception 'This company doesn''t allow issuing without the required training.' using errcode = '22023';
  end if;

  insert into public.forge_supply_issues (organization_id, issue_number, supply_location_id, location_id, personnel_id, department_id, recipient_name, signature_data_url, signed_at,
    training_override_reason, note, issued_by)
  values (p_organization_id, public.forge_supply_next_number(p_organization_id, 'ISS'), v_room, v_location, v_person, v_department, v_name, v_signature,
    case when v_signature is not null then now() end, v_override, nullif(btrim(p_data->>'note'), ''), p_actor_user_id)
  returning id into v_issue;

  for v_line in select * from jsonb_array_elements(p_data->'lines')
  loop
    select * into v_item from public.forge_supply_items where id = nullif(v_line->>'item_id', '')::uuid and organization_id = p_organization_id and archived_at is null;
    if not found then
      raise exception 'Item not found.' using errcode = 'P0002';
    end if;
    v_variant := nullif(v_line->>'variant_id', '')::uuid;
    v_qty := nullif(v_line->>'quantity', '')::numeric;
    if v_qty is null or v_qty <= 0 then
      raise exception 'Enter a quantity over zero for %.', v_item.name using errcode = '22023';
    end if;
    v_assign := coalesce((v_line->>'assign')::boolean, v_item.assign_to_employee);
    if v_assign and v_person is null then
      raise exception '% is assigned to a person: choose who is receiving it.', v_item.name using errcode = '22023';
    end if;
    if v_person is not null and cardinality(v_item.required_course_ids) > 0 then
      v_missing := public.forge_supply_training_missing(p_organization_id, v_person, v_item.id);
      if cardinality(v_missing) > 0 and v_override is null then
        raise exception '% needs current training before % can be issued: %.', v_name, v_item.name, array_to_string(v_missing, ', ') using errcode = '22023';
      end if;
    end if;
    v_extra := jsonb_build_object('issue_id', v_issue, 'personnel_id', v_person, 'department_id', v_department);

    if v_item.serial_tracking then
      v_serials := public.forge_supply_line_serials(p_organization_id, v_line, v_item.id, v_variant, v_room, array['available']);
      if cardinality(v_serials) <> v_qty then
        raise exception 'Choose the % unit(s) of % being issued.', v_qty, v_item.name using errcode = '22023';
      end if;
      foreach v_sid in array v_serials loop
        v_assignment := null;
        if v_assign then
          insert into public.forge_supply_assignments (organization_id, personnel_id, item_id, variant_id, serial_id, issue_id, location_id, quantity, issued_on, replacement_due_on, expected_return_on)
          values (p_organization_id, v_person, v_item.id, v_variant, v_sid, v_issue, v_location, 1, v_today,
            coalesce(nullif(v_line->>'replacement_due_on', '')::date, v_today + v_item.replace_after_days), nullif(v_line->>'expected_return_on', '')::date)
          returning id into v_assignment;
        end if;
        update public.forge_supply_serials
        set status = case when v_assign then 'assigned' else 'issued' end, assigned_personnel_id = v_person, supply_location_id = null,
            in_service_on = coalesce(in_service_on, v_today), updated_at = now()
        where id = v_sid;
        perform public.forge_supply_apply(p_organization_id, p_actor_user_id, 'issue', v_item.id, v_variant, v_room, -1, 0,
          v_extra || jsonb_build_object('serial_id', v_sid, 'assignment_id', v_assignment));
      end loop;
    elsif v_item.lot_tracking then
      v_lots := public.forge_supply_take_lots(p_organization_id, v_item.id, v_variant, v_room, v_qty, nullif(v_line->>'lot_id', '')::uuid);
      for v_lot in select * from jsonb_array_elements(v_lots) loop
        v_assignment := null;
        if v_assign then
          insert into public.forge_supply_assignments (organization_id, personnel_id, item_id, variant_id, lot_id, issue_id, location_id, quantity, issued_on, replacement_due_on, expected_return_on)
          values (p_organization_id, v_person, v_item.id, v_variant, (v_lot->>'lot_id')::uuid, v_issue, v_location, (v_lot->>'quantity')::numeric, v_today,
            coalesce(nullif(v_line->>'replacement_due_on', '')::date, v_today + v_item.replace_after_days), nullif(v_line->>'expected_return_on', '')::date)
          returning id into v_assignment;
        end if;
        perform public.forge_supply_apply(p_organization_id, p_actor_user_id, 'issue', v_item.id, v_variant, v_room, -((v_lot->>'quantity')::numeric), 0,
          v_extra || jsonb_build_object('lot_id', v_lot->>'lot_id', 'assignment_id', v_assignment));
      end loop;
    else
      v_assignment := null;
      if v_assign then
        insert into public.forge_supply_assignments (organization_id, personnel_id, item_id, variant_id, issue_id, location_id, quantity, issued_on, replacement_due_on, expected_return_on)
        values (p_organization_id, v_person, v_item.id, v_variant, v_issue, v_location, v_qty, v_today,
          coalesce(nullif(v_line->>'replacement_due_on', '')::date, v_today + v_item.replace_after_days), nullif(v_line->>'expected_return_on', '')::date)
        returning id into v_assignment;
      end if;
      perform public.forge_supply_apply(p_organization_id, p_actor_user_id, 'issue', v_item.id, v_variant, v_room, -v_qty, 0,
        v_extra || jsonb_build_object('assignment_id', v_assignment));
    end if;
  end loop;

  return v_issue;
end;
$$;

-- Return supplies that weren't assigned (a spare box back on the shelf).
-- p_data: { item_id, variant_id, supply_location_id, quantity, lot_number (back into that lot), serial_ids, personnel_id, condition, reason }
create or replace function public.forge_supply_return(p_organization_id uuid, p_actor_user_id uuid, p_data jsonb)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_item public.forge_supply_items;
  v_variant uuid := nullif(p_data->>'variant_id', '')::uuid;
  v_room uuid := nullif(p_data->>'supply_location_id', '')::uuid;
  v_qty numeric := nullif(p_data->>'quantity', '')::numeric;
  v_location uuid;
  v_lot uuid;
  v_serials uuid[];
  v_sid uuid;
  v_condition text := coalesce(nullif(p_data->>'condition', ''), 'good');
  v_extra jsonb;
begin
  perform set_config('forge.supply_workflow', 'on', true);
  select * into v_item from public.forge_supply_items where id = nullif(p_data->>'item_id', '')::uuid and organization_id = p_organization_id;
  if not found then
    raise exception 'Item not found.' using errcode = 'P0002';
  end if;
  if v_qty is null or v_qty <= 0 then
    raise exception 'Enter a quantity over zero.' using errcode = '22023';
  end if;
  if nullif(btrim(p_data->>'reason'), '') is null then
    raise exception 'Say why it''s being returned.' using errcode = '22023';
  end if;
  v_location := public.forge_supply_check_line(p_organization_id, v_item.id, v_variant, v_room);
  v_extra := jsonb_build_object('personnel_id', nullif(p_data->>'personnel_id', ''), 'reason', p_data->>'reason');
  if v_item.serial_tracking then
    v_serials := public.forge_supply_line_serials(p_organization_id, p_data, v_item.id, v_variant, null, array['issued']);
    if cardinality(v_serials) <> v_qty then
      raise exception 'Choose the % unit(s) being returned.', v_qty using errcode = '22023';
    end if;
    if v_condition not in ('new','good','fair','damaged','unsafe') then
      raise exception 'Choose the condition.' using errcode = '22023';
    end if;
    foreach v_sid in array v_serials loop
      update public.forge_supply_serials
      set status = case when v_condition in ('damaged','unsafe') then 'out_of_service' else 'available' end, condition = v_condition,
          assigned_personnel_id = null, supply_location_id = v_room, location_id = v_location, updated_at = now()
      where id = v_sid;
      if v_condition in ('damaged','unsafe') then
        perform public.forge_supply_log(p_organization_id, 'serial', v_sid, 'returned', 'Returned ' || v_condition || ', out of service: ' || btrim(p_data->>'reason'), p_actor_user_id);
      else
        perform public.forge_supply_apply(p_organization_id, p_actor_user_id, 'return', v_item.id, v_variant, v_room, 1, 0, v_extra || jsonb_build_object('serial_id', v_sid));
      end if;
    end loop;
    return;
  end if;
  if v_item.lot_tracking then
    select id into v_lot from public.forge_supply_lots
    where item_id = v_item.id and variant_id is not distinct from v_variant and lot_number = btrim(coalesce(p_data->>'lot_number', ''))
    order by (supply_location_id = v_room) desc limit 1;
    if v_lot is null then
      raise exception 'Enter the lot number on the returned stock.' using errcode = '22023';
    end if;
    v_lot := public.forge_supply_put_lot(p_organization_id, v_item.id, v_variant, v_room, p_data->>'lot_number', v_qty,
      (select expires_on from public.forge_supply_lots where id = v_lot), public.forge_supply_today(p_organization_id), null);
  end if;
  perform public.forge_supply_apply(p_organization_id, p_actor_user_id, 'return', v_item.id, v_variant, v_room, v_qty, 0, v_extra || jsonb_build_object('lot_id', v_lot));
end;
$$;

-- Record PPE coming back from the person it was assigned to.
-- p_data: { condition: good | fair | damaged | unsafe | lost, disposition: return_to_stock | scrap, supply_location_id, note }
-- Only good or fair PPE goes back into stock. Damaged or unsafe units go out of service; lost ones are marked lost.
create or replace function public.forge_supply_assignment_return(p_organization_id uuid, p_actor_user_id uuid, p_assignment_id uuid, p_data jsonb)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v public.forge_supply_assignments;
  v_item public.forge_supply_items;
  v_condition text := nullif(p_data->>'condition', '');
  v_disposition text := coalesce(nullif(p_data->>'disposition', ''), 'return_to_stock');
  v_room uuid := nullif(p_data->>'supply_location_id', '')::uuid;
  v_location uuid;
  v_lot public.forge_supply_lots;
begin
  perform set_config('forge.supply_workflow', 'on', true);
  select * into v from public.forge_supply_assignments where id = p_assignment_id and organization_id = p_organization_id for update;
  if not found then
    raise exception 'Assignment not found.' using errcode = 'P0002';
  end if;
  if v.status <> 'assigned' then
    raise exception 'That has already been returned.' using errcode = '22023';
  end if;
  if v_condition is null or v_condition not in ('good','fair','damaged','unsafe','lost') then
    raise exception 'Choose the condition it came back in.' using errcode = '22023';
  end if;
  select * into v_item from public.forge_supply_items where id = v.item_id;
  if v_condition = 'lost' then
    v_disposition := 'lost';
  elsif v_condition in ('damaged','unsafe') then
    v_disposition := 'scrap';
  end if;
  if v_disposition not in ('return_to_stock','scrap','lost') then
    raise exception 'Choose what happens to it.' using errcode = '22023';
  end if;
  if v_disposition = 'return_to_stock' then
    v_room := coalesce(v_room, v_item.primary_supply_location_id);
    if v_room is null then
      raise exception 'Choose the supply room it goes back to.' using errcode = '22023';
    end if;
    v_location := public.forge_supply_check_line(p_organization_id, v.item_id, v.variant_id, v_room);
  end if;

  update public.forge_supply_assignments
  set status = 'returned', returned_at = now(), returned_by = p_actor_user_id, return_condition = v_condition, return_disposition = v_disposition,
      return_supply_location_id = case when v_disposition = 'return_to_stock' then v_room end, return_note = nullif(btrim(p_data->>'note'), '')
  where id = v.id;

  if v.serial_id is not null then
    update public.forge_supply_serials
    set status = case v_disposition when 'return_to_stock' then 'available' when 'lost' then 'lost' else 'out_of_service' end,
        condition = v_condition, assigned_personnel_id = null,
        supply_location_id = case when v_disposition = 'return_to_stock' then v_room else supply_location_id end,
        location_id = case when v_disposition = 'return_to_stock' then v_location else location_id end,
        status_note = nullif(btrim(p_data->>'note'), ''), updated_at = now()
    where id = v.serial_id;
  end if;

  if v_disposition = 'return_to_stock' then
    if v.lot_id is not null then
      select * into v_lot from public.forge_supply_lots where id = v.lot_id;
      perform public.forge_supply_put_lot(p_organization_id, v.item_id, v.variant_id, v_room, v_lot.lot_number, v.quantity, v_lot.expires_on, v_lot.received_on, v_lot.manufacturer_lot);
    end if;
    perform public.forge_supply_apply(p_organization_id, p_actor_user_id, 'ppe_return', v.item_id, v.variant_id, v_room, v.quantity, 0,
      jsonb_build_object('assignment_id', v.id, 'serial_id', v.serial_id, 'lot_id', v.lot_id, 'personnel_id', v.personnel_id, 'reason', p_data->>'note'));
  end if;

  perform public.forge_supply_log(p_organization_id, 'assignment', v.id, 'returned',
    v_item.name || ' returned (' || v_condition || ', ' || replace(v_disposition, '_', ' ') || ')', p_actor_user_id,
    jsonb_build_object('personnel_id', v.personnel_id, 'condition', v_condition, 'disposition', v_disposition));
end;
$$;

-- Move stock between supply rooms. p_data: { from_supply_location_id, to_supply_location_id, department_id, note,
--   lines: [{ item_id, variant_id, quantity, lot_id, serial_ids }] }
create or replace function public.forge_supply_transfer(p_organization_id uuid, p_actor_user_id uuid, p_data jsonb)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_from uuid := nullif(p_data->>'from_supply_location_id', '')::uuid;
  v_to uuid := nullif(p_data->>'to_supply_location_id', '')::uuid;
  v_to_location uuid;
  v_transfer uuid;
  v_line jsonb;
  v_item public.forge_supply_items;
  v_variant uuid;
  v_qty numeric;
  v_serials uuid[];
  v_sid uuid;
  v_lots jsonb;
  v_lot jsonb;
  v_src public.forge_supply_lots;
  v_new_lot uuid;
  v_extra jsonb;
begin
  perform set_config('forge.supply_workflow', 'on', true);
  if v_from is null or v_to is null then
    raise exception 'Choose where the stock is moving from and to.' using errcode = '22023';
  end if;
  if v_from = v_to then
    raise exception 'Choose a different supply room to move it to.' using errcode = '22023';
  end if;
  select location_id into v_to_location from public.forge_supply_locations where id = v_to and organization_id = p_organization_id and archived_at is null;
  if v_to_location is null or not exists (select 1 from public.forge_supply_locations where id = v_from and organization_id = p_organization_id) then
    raise exception 'Supply room not found.' using errcode = 'P0002';
  end if;
  if coalesce(jsonb_typeof(p_data->'lines'), '') <> 'array' or jsonb_array_length(p_data->'lines') = 0 then
    raise exception 'Add at least one item.' using errcode = '22023';
  end if;

  insert into public.forge_supply_transfers (organization_id, transfer_number, from_supply_location_id, to_supply_location_id, department_id, note, transferred_by)
  values (p_organization_id, public.forge_supply_next_number(p_organization_id, 'TRF'), v_from, v_to, nullif(p_data->>'department_id', '')::uuid, nullif(btrim(p_data->>'note'), ''), p_actor_user_id)
  returning id into v_transfer;
  v_extra := jsonb_build_object('transfer_id', v_transfer, 'department_id', nullif(p_data->>'department_id', ''), 'reason', p_data->>'note');

  for v_line in select * from jsonb_array_elements(p_data->'lines')
  loop
    select * into v_item from public.forge_supply_items where id = nullif(v_line->>'item_id', '')::uuid and organization_id = p_organization_id;
    if not found then
      raise exception 'Item not found.' using errcode = 'P0002';
    end if;
    v_variant := nullif(v_line->>'variant_id', '')::uuid;
    v_qty := nullif(v_line->>'quantity', '')::numeric;
    if v_qty is null or v_qty <= 0 then
      raise exception 'Enter a quantity over zero for %.', v_item.name using errcode = '22023';
    end if;
    if v_item.serial_tracking then
      v_serials := public.forge_supply_line_serials(p_organization_id, v_line, v_item.id, v_variant, v_from, array['available','out_of_service']);
      if cardinality(v_serials) <> v_qty then
        raise exception 'Choose the % unit(s) of % being moved.', v_qty, v_item.name using errcode = '22023';
      end if;
      foreach v_sid in array v_serials loop
        -- Only available units are stock; an out-of-service unit just changes room.
        if (select status from public.forge_supply_serials where id = v_sid) = 'available' then
          perform public.forge_supply_apply(p_organization_id, p_actor_user_id, 'transfer_out', v_item.id, v_variant, v_from, -1, 0, v_extra || jsonb_build_object('serial_id', v_sid));
          perform public.forge_supply_apply(p_organization_id, p_actor_user_id, 'transfer_in', v_item.id, v_variant, v_to, 1, 0, v_extra || jsonb_build_object('serial_id', v_sid));
        end if;
        update public.forge_supply_serials set supply_location_id = v_to, location_id = v_to_location, updated_at = now() where id = v_sid;
      end loop;
    elsif v_item.lot_tracking then
      v_lots := public.forge_supply_take_lots(p_organization_id, v_item.id, v_variant, v_from, v_qty, nullif(v_line->>'lot_id', '')::uuid);
      for v_lot in select * from jsonb_array_elements(v_lots) loop
        select * into v_src from public.forge_supply_lots where id = (v_lot->>'lot_id')::uuid;
        v_new_lot := public.forge_supply_put_lot(p_organization_id, v_item.id, v_variant, v_to, v_src.lot_number, (v_lot->>'quantity')::numeric, v_src.expires_on, v_src.received_on, v_src.manufacturer_lot);
        perform public.forge_supply_apply(p_organization_id, p_actor_user_id, 'transfer_out', v_item.id, v_variant, v_from, -((v_lot->>'quantity')::numeric), 0, v_extra || jsonb_build_object('lot_id', v_src.id));
        perform public.forge_supply_apply(p_organization_id, p_actor_user_id, 'transfer_in', v_item.id, v_variant, v_to, (v_lot->>'quantity')::numeric, 0, v_extra || jsonb_build_object('lot_id', v_new_lot));
      end loop;
    else
      perform public.forge_supply_apply(p_organization_id, p_actor_user_id, 'transfer_out', v_item.id, v_variant, v_from, -v_qty, 0, v_extra);
      perform public.forge_supply_apply(p_organization_id, p_actor_user_id, 'transfer_in', v_item.id, v_variant, v_to, v_qty, 0, v_extra);
    end if;
  end loop;

  return v_transfer;
end;
$$;

-- Set the quantity on hand after a count or a correction. p_data: { item_id, variant_id, supply_location_id, quantity, lot_id, reason, counted }
-- For a lot-tracked item the lot is named and its quantity set; the stock row moves by the same amount.
-- Serialized items are adjusted by changing a unit's status, not here.
create or replace function public.forge_supply_adjust(p_organization_id uuid, p_actor_user_id uuid, p_data jsonb)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_item public.forge_supply_items;
  v_variant uuid := nullif(p_data->>'variant_id', '')::uuid;
  v_room uuid := nullif(p_data->>'supply_location_id', '')::uuid;
  v_new numeric := nullif(p_data->>'quantity', '')::numeric;
  v_reason text := nullif(btrim(p_data->>'reason'), '');
  v_lot public.forge_supply_lots;
  v_current numeric;
  v_delta numeric;
begin
  perform set_config('forge.supply_workflow', 'on', true);
  select * into v_item from public.forge_supply_items where id = nullif(p_data->>'item_id', '')::uuid and organization_id = p_organization_id;
  if not found then
    raise exception 'Item not found.' using errcode = 'P0002';
  end if;
  if v_new is null or v_new < 0 then
    raise exception 'Enter the quantity actually on hand (zero or more).' using errcode = '22023';
  end if;
  if v_reason is null then
    raise exception 'Give a reason for the adjustment.' using errcode = '22023';
  end if;
  if v_item.serial_tracking then
    raise exception 'Serialized items are adjusted by marking units lost or retired.' using errcode = '22023';
  end if;
  perform public.forge_supply_check_line(p_organization_id, v_item.id, v_variant, v_room);
  if v_item.lot_tracking then
    select * into v_lot from public.forge_supply_lots
    where id = nullif(p_data->>'lot_id', '')::uuid and item_id = v_item.id and variant_id is not distinct from v_variant and supply_location_id = v_room
    for update;
    if not found then
      raise exception 'Choose the lot being adjusted.' using errcode = '22023';
    end if;
    v_delta := v_new - v_lot.quantity;
    update public.forge_supply_lots
    set quantity = v_new, status = case when v_new = 0 then 'depleted' when status = 'depleted' then 'current' else status end, updated_at = now()
    where id = v_lot.id;
  else
    select on_hand into v_current from public.forge_supply_stock where item_id = v_item.id and variant_id is not distinct from v_variant and supply_location_id = v_room;
    v_delta := v_new - coalesce(v_current, 0);
  end if;
  if v_delta = 0 then
    return null;
  end if;
  return public.forge_supply_apply(p_organization_id, p_actor_user_id, 'adjust', v_item.id, v_variant, v_room, v_delta, 0,
    jsonb_build_object('lot_id', v_lot.id, 'reason', v_reason, 'counted', coalesce((p_data->>'counted')::boolean, false)));
end;
$$;

-- Change a serialized unit's status: out of service, back in service, lost or retired.
-- p_data: { status, note }. Units held by a person are changed through the assignment return instead.
create or replace function public.forge_supply_serial_status(p_organization_id uuid, p_actor_user_id uuid, p_serial_id uuid, p_data jsonb)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v public.forge_supply_serials;
  v_status text := nullif(p_data->>'status', '');
  v_note text := nullif(btrim(p_data->>'note'), '');
  v_counts_before boolean;
  v_counts_after boolean;
begin
  perform set_config('forge.supply_workflow', 'on', true);
  select * into v from public.forge_supply_serials where id = p_serial_id and organization_id = p_organization_id for update;
  if not found then
    raise exception 'Unit not found.' using errcode = 'P0002';
  end if;
  if v.status in ('issued','assigned') then
    raise exception 'Unit % is with a person. Record the return first.', v.asset_number using errcode = '22023';
  end if;
  if v_status not in ('available','out_of_service','lost','retired') then
    raise exception 'Choose the new status.' using errcode = '22023';
  end if;
  if v_status = v.status then
    return;
  end if;
  if v_status <> 'available' and v_note is null then
    raise exception 'Give a reason.' using errcode = '22023';
  end if;
  if v_status = 'available' and v.supply_location_id is null then
    raise exception 'Unit % has no supply room to go back to.', v.asset_number using errcode = '22023';
  end if;
  -- Only available units count as stock.
  v_counts_before := v.status = 'available';
  v_counts_after := v_status = 'available';
  update public.forge_supply_serials
  set status = v_status, condition = case when v_status = 'lost' then 'lost' when v_status = 'available' and condition in ('damaged','unsafe','lost') then 'good' else condition end,
      status_note = v_note, updated_at = now()
  where id = v.id;
  if v_counts_before and not v_counts_after then
    perform public.forge_supply_apply(p_organization_id, p_actor_user_id, 'adjust', v.item_id, v.variant_id, v.supply_location_id, -1, 0,
      jsonb_build_object('serial_id', v.id, 'reason', v.asset_number || ' ' || replace(v_status, '_', ' ') || ': ' || v_note));
  elsif v_counts_after and not v_counts_before then
    perform public.forge_supply_apply(p_organization_id, p_actor_user_id, 'adjust', v.item_id, v.variant_id, v.supply_location_id, 1, 0,
      jsonb_build_object('serial_id', v.id, 'reason', v.asset_number || ' back in service' || coalesce(': ' || v_note, '')));
  end if;
  perform public.forge_supply_log(p_organization_id, 'serial', v.id, 'status', v.asset_number || ': ' || replace(v.status, '_', ' ') || ' to ' || replace(v_status, '_', ' '),
    p_actor_user_id, jsonb_build_object('from', v.status, 'to', v_status, 'note', v_note));
end;
$$;

-- Quarantine a lot (or release it). p_data: { quarantined: bool, reason }
create or replace function public.forge_supply_lot_quarantine(p_organization_id uuid, p_actor_user_id uuid, p_lot_id uuid, p_data jsonb)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v public.forge_supply_lots;
  v_on boolean := coalesce((p_data->>'quarantined')::boolean, true);
  v_reason text := nullif(btrim(p_data->>'reason'), '');
begin
  perform set_config('forge.supply_workflow', 'on', true);
  select * into v from public.forge_supply_lots where id = p_lot_id and organization_id = p_organization_id for update;
  if not found then
    raise exception 'Lot not found.' using errcode = 'P0002';
  end if;
  if v_on and v_reason is null then
    raise exception 'Give a reason for the quarantine.' using errcode = '22023';
  end if;
  update public.forge_supply_lots
  set status = case when v_on then 'quarantined' when quantity = 0 then 'depleted' else 'current' end,
      quarantine_reason = case when v_on then v_reason end, updated_at = now()
  where id = v.id;
  perform public.forge_supply_log(p_organization_id, 'lot', v.id, case when v_on then 'quarantined' else 'released' end,
    'Lot ' || v.lot_number || case when v_on then ' quarantined: ' || v_reason else ' released from quarantine' end, p_actor_user_id);
end;
$$;

-- Per-room stocking levels. p_data: { min_quantity, max_quantity, reorder_point }
create or replace function public.forge_supply_stock_levels(p_organization_id uuid, p_actor_user_id uuid, p_item_id uuid, p_variant_id uuid, p_supply_location_id uuid, p_data jsonb)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_location uuid := public.forge_supply_check_line(p_organization_id, p_item_id, p_variant_id, p_supply_location_id);
begin
  perform set_config('forge.supply_workflow', 'on', true);
  insert into public.forge_supply_stock (organization_id, item_id, variant_id, supply_location_id, location_id, min_quantity, max_quantity, reorder_point)
  values (p_organization_id, p_item_id, p_variant_id, p_supply_location_id, v_location,
    nullif(p_data->>'min_quantity', '')::numeric, nullif(p_data->>'max_quantity', '')::numeric, nullif(p_data->>'reorder_point', '')::numeric)
  on conflict (item_id, variant_id, supply_location_id) do update
  set min_quantity = excluded.min_quantity, max_quantity = excluded.max_quantity, reorder_point = excluded.reorder_point, updated_at = now();
end;
$$;

-- ---------------------------------------------------------------------------
-- Reads
-- ---------------------------------------------------------------------------

-- Stock at or below its reorder point (the room's, else the item's), with a suggested order quantity.
create or replace function public.forge_supply_low_stock(p_organization_id uuid, p_location_ids uuid[] default null)
returns table (
  stock_id uuid, item_id uuid, item_number text, item_name text, variant_id uuid, variant_name text, supply_location_id uuid, supply_location_name text,
  location_id uuid, on_hand numeric, reserved numeric, available numeric, reorder_point numeric, max_quantity numeric, suggested numeric, unit_of_measure text
)
language sql
stable
security definer
set search_path = public
as $$
  select s.id, i.id, i.item_number, i.name, v.id, v.name, sl.id, sl.name, s.location_id, s.on_hand, s.reserved, s.available,
         coalesce(s.reorder_point, i.reorder_point) as rp, coalesce(s.max_quantity, i.max_quantity),
         case
           when coalesce(i.reorder_quantity, 0) > 0 then i.reorder_quantity
           when coalesce(s.max_quantity, i.max_quantity, 0) > s.available then coalesce(s.max_quantity, i.max_quantity) - s.available
           else greatest(coalesce(s.reorder_point, i.reorder_point) - s.available, 0)
         end,
         i.unit_of_measure
  from public.forge_supply_stock s
  join public.forge_supply_items i on i.id = s.item_id and i.archived_at is null
  join public.forge_supply_locations sl on sl.id = s.supply_location_id and sl.archived_at is null
  left join public.forge_supply_variants v on v.id = s.variant_id
  where s.organization_id = p_organization_id
    and (p_location_ids is null or s.location_id = any(p_location_ids))
    and coalesce(s.reorder_point, i.reorder_point) is not null
    and s.available <= coalesce(s.reorder_point, i.reorder_point)
  order by s.available - coalesce(s.reorder_point, i.reorder_point), i.name;
$$;

-- ---------------------------------------------------------------------------
-- Guards
-- ---------------------------------------------------------------------------

create or replace function public.forge_supply_workflow_guard()
returns trigger
language plpgsql
as $$
begin
  if coalesce(current_setting('forge.supply_workflow', true), '') <> 'on' and pg_trigger_depth() <= 1 then
    raise exception 'Safety supply records change only through the Safety Supplies workflow.' using errcode = '42501';
  end if;
  return coalesce(new, old);
end;
$$;

-- The ledger, issues, transfers and activity are kept as recorded. An assignment keeps what was issued; only its return is added.
create or replace function public.forge_supply_record_guard()
returns trigger
language plpgsql
as $$
begin
  if pg_trigger_depth() > 1 then
    return coalesce(new, old);
  end if;
  if tg_op = 'DELETE' then
    raise exception 'Safety supply records are kept.' using errcode = '42501';
  end if;
  if tg_table_name in ('forge_supply_movements','forge_supply_issues','forge_supply_transfers','forge_supply_activity') then
    raise exception 'This record can''t be changed.' using errcode = '42501';
  end if;
  if tg_table_name = 'forge_supply_assignments' then
    if old.status = 'returned' then
      raise exception 'A returned assignment can''t be changed.' using errcode = '42501';
    end if;
    if (to_jsonb(new) - array['status','returned_at','returned_by','return_condition','return_disposition','return_supply_location_id','return_note'])
       is distinct from (to_jsonb(old) - array['status','returned_at','returned_by','return_condition','return_disposition','return_supply_location_id','return_note']) then
      raise exception 'What was issued can''t be changed.' using errcode = '42501';
    end if;
  end if;
  return new;
end;
$$;

create or replace function public.forge_supply_company_guard()
returns trigger
language plpgsql
as $$
declare
  j jsonb := to_jsonb(new);
  v_org uuid := new.organization_id;
  v_ok boolean := true;
  v_col text;
  v_table text;
begin
  -- Fields are read through jsonb: not every table has every column.
  for v_col, v_table in
    select * from (values
      ('item_id', 'forge_supply_items'), ('variant_id', 'forge_supply_variants'), ('category_id', 'forge_supply_categories'),
      ('supply_location_id', 'forge_supply_locations'), ('from_supply_location_id', 'forge_supply_locations'), ('to_supply_location_id', 'forge_supply_locations'),
      ('return_supply_location_id', 'forge_supply_locations'), ('primary_supply_location_id', 'forge_supply_locations'), ('parent_id', 'forge_supply_locations'),
      ('location_id', 'locations'), ('personnel_id', 'forge_personnel'), ('assigned_personnel_id', 'forge_personnel'), ('custodian_personnel_id', 'forge_personnel'),
      ('department_id', 'forge_departments'), ('lot_id', 'forge_supply_lots'), ('serial_id', 'forge_supply_serials'), ('issue_id', 'forge_supply_issues'),
      ('transfer_id', 'forge_supply_transfers'), ('assignment_id', 'forge_supply_assignments')
    ) as m(col, tbl)
  loop
    continue when not (j ? v_col) or j->>v_col is null;
    execute format('select exists (select 1 from public.%I where id = $1 and organization_id = $2)', v_table) into v_ok using (j->>v_col)::uuid, v_org;
    exit when not v_ok;
  end loop;
  if v_ok and tg_table_name in ('forge_supply_stock','forge_supply_lots','forge_supply_movements') and j->>'variant_id' is not null then
    v_ok := exists (select 1 from public.forge_supply_variants where id = (j->>'variant_id')::uuid and item_id = (j->>'item_id')::uuid);
  end if;
  if not v_ok then
    raise exception 'Linked records must belong to the same company.' using errcode = '42501';
  end if;
  return new;
end;
$$;

do $$
declare
  v_t text;
begin
  foreach v_t in array array['forge_supply_settings','forge_supply_counters','forge_supply_categories','forge_supply_locations','forge_supply_items','forge_supply_variants',
    'forge_supply_stock','forge_supply_lots','forge_supply_serials','forge_supply_issues','forge_supply_transfers','forge_supply_assignments','forge_supply_movements','forge_supply_activity']
  loop
    execute format('drop trigger if exists %I on public.%I', v_t || '_workflow', v_t);
    execute format('create trigger %I before insert or update or delete on public.%I for each row execute function public.forge_supply_workflow_guard()', v_t || '_workflow', v_t);
  end loop;
  foreach v_t in array array['forge_supply_movements','forge_supply_issues','forge_supply_transfers','forge_supply_assignments','forge_supply_activity']
  loop
    execute format('drop trigger if exists %I on public.%I', v_t || '_record', v_t);
    execute format('create trigger %I before update or delete on public.%I for each row execute function public.forge_supply_record_guard()', v_t || '_record', v_t);
  end loop;
  foreach v_t in array array['forge_supply_locations','forge_supply_items','forge_supply_variants','forge_supply_stock','forge_supply_lots','forge_supply_serials',
    'forge_supply_issues','forge_supply_transfers','forge_supply_assignments','forge_supply_movements']
  loop
    execute format('drop trigger if exists %I on public.%I', v_t || '_company', v_t);
    execute format('create trigger %I before insert or update on public.%I for each row execute function public.forge_supply_company_guard()', v_t || '_company', v_t);
  end loop;
end;
$$;

-- Settings change only through this function.
create or replace function public.forge_supply_save_settings(p_organization_id uuid, p_actor_user_id uuid, p_data jsonb)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v public.forge_supply_settings := public.forge_supply_settings_for(p_organization_id);
begin
  perform set_config('forge.supply_workflow', 'on', true);
  insert into public.forge_supply_settings (organization_id, allow_negative_stock, require_signature, allow_training_override, expiry_warning_days, updated_by, updated_at)
  values (p_organization_id,
    coalesce((p_data->>'allow_negative_stock')::boolean, v.allow_negative_stock), coalesce((p_data->>'require_signature')::boolean, v.require_signature),
    coalesce((p_data->>'allow_training_override')::boolean, v.allow_training_override), coalesce(nullif(p_data->>'expiry_warning_days', '')::integer, v.expiry_warning_days),
    p_actor_user_id, now())
  on conflict (organization_id) do update set allow_negative_stock = excluded.allow_negative_stock, require_signature = excluded.require_signature,
    allow_training_override = excluded.allow_training_override, expiry_warning_days = excluded.expiry_warning_days, updated_by = excluded.updated_by, updated_at = now();
  perform public.forge_supply_log(p_organization_id, 'settings', null, 'updated', 'Safety Supplies settings changed', p_actor_user_id, p_data);
end;
$$;

-- ---------------------------------------------------------------------------
-- Access: server only
-- ---------------------------------------------------------------------------

do $$
declare
  v_t text;
  v_fn text;
begin
  foreach v_t in array array['forge_supply_settings','forge_supply_counters','forge_supply_categories','forge_supply_locations','forge_supply_items','forge_supply_variants',
    'forge_supply_stock','forge_supply_lots','forge_supply_serials','forge_supply_issues','forge_supply_transfers','forge_supply_assignments','forge_supply_movements','forge_supply_activity']
  loop
    execute format('alter table public.%I enable row level security', v_t);
    execute format('revoke all on public.%I from anon, authenticated', v_t);
    execute format('grant all on public.%I to service_role', v_t);
  end loop;
  foreach v_fn in array array[
    'forge_supply_settings_for(uuid)',
    'forge_supply_today(uuid)',
    'forge_supply_next_number(uuid, text)',
    'forge_supply_log(uuid, text, uuid, text, text, uuid, jsonb)',
    'forge_supply_ensure_categories(uuid)',
    'forge_supply_category_save(uuid, uuid, uuid, jsonb)',
    'forge_supply_location_save(uuid, uuid, uuid, jsonb)',
    'forge_supply_location_archive(uuid, uuid, uuid)',
    'forge_supply_item_save(uuid, uuid, uuid, jsonb)',
    'forge_supply_item_archive(uuid, uuid, uuid, boolean)',
    'forge_supply_variant_save(uuid, uuid, uuid, uuid, jsonb)',
    'forge_supply_check_line(uuid, uuid, uuid, uuid)',
    'forge_supply_apply(uuid, uuid, text, uuid, uuid, uuid, numeric, numeric, jsonb)',
    'forge_supply_take_lots(uuid, uuid, uuid, uuid, numeric, uuid)',
    'forge_supply_put_lot(uuid, uuid, uuid, uuid, text, numeric, date, date, text)',
    'forge_supply_line_serials(uuid, jsonb, uuid, uuid, uuid, text[])',
    'forge_supply_training_missing(uuid, uuid, uuid)',
    'forge_supply_receive(uuid, uuid, jsonb)',
    'forge_supply_issue(uuid, uuid, jsonb)',
    'forge_supply_return(uuid, uuid, jsonb)',
    'forge_supply_assignment_return(uuid, uuid, uuid, jsonb)',
    'forge_supply_transfer(uuid, uuid, jsonb)',
    'forge_supply_adjust(uuid, uuid, jsonb)',
    'forge_supply_serial_status(uuid, uuid, uuid, jsonb)',
    'forge_supply_lot_quarantine(uuid, uuid, uuid, jsonb)',
    'forge_supply_stock_levels(uuid, uuid, uuid, uuid, uuid, jsonb)',
    'forge_supply_low_stock(uuid, uuid[])',
    'forge_supply_save_settings(uuid, uuid, jsonb)'
  ]
  loop
    execute format('revoke all on function public.%s from public, anon, authenticated', v_fn);
    execute format('grant execute on function public.%s to service_role', v_fn);
  end loop;
end;
$$;

revoke all on function public.forge_supply_workflow_guard() from public, anon, authenticated;
revoke all on function public.forge_supply_record_guard() from public, anon, authenticated;
revoke all on function public.forge_supply_company_guard() from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- Permissions
-- ---------------------------------------------------------------------------

insert into public.forge_permission_registry
  (permission_key, feature_key, name, description, permission_group, action, tenant_assignable, tenant_can_scope, default_scope, is_sensitive, requires_confirmation, audit_use, danger_level, sort_order)
values
  ('supplies.view', 'safety_supplies', 'View Safety Supplies', 'See the supply catalog, stock, issues, transfers and PPE assignments.', 'Safety Supplies', 'view', true, true, 'location', false, false, true, 'normal', 10),
  ('supplies.issue', 'safety_supplies', 'Issue Safety Supplies', 'Issue supplies and PPE to people and record returns.', 'Safety Supplies', 'issue', true, true, 'location', false, false, true, 'normal', 20),
  ('supplies.stock', 'safety_supplies', 'Manage Supply Stock', 'Receive stock, move it between supply rooms, adjust quantities, quarantine lots and change unit status.', 'Safety Supplies', 'stock', true, true, 'location', false, false, true, 'normal', 30),
  ('supplies.manage', 'safety_supplies', 'Manage Safety Supplies', 'Set up the catalog, sizes, categories and supply rooms, and change the settings.', 'Safety Supplies', 'manage', true, true, 'location', true, false, true, 'sensitive', 40)
on conflict (permission_key) do update
set feature_key = excluded.feature_key, name = excluded.name, description = excluded.description, permission_group = excluded.permission_group,
    action = excluded.action, tenant_can_scope = excluded.tenant_can_scope, default_scope = excluded.default_scope,
    is_sensitive = excluded.is_sensitive, danger_level = excluded.danger_level, sort_order = excluded.sort_order, updated_at = now();

insert into public.forge_role_template_permissions (template_id, permission_id, allowed, scope)
select rt.id, p.id, true, v.scope
from (values
  ('read-only', 'supplies.view', 'organization'),
  ('supervisor', 'supplies.view', 'location'),
  ('supervisor', 'supplies.issue', 'location'),
  ('safety-manager', 'supplies.view', 'organization'),
  ('safety-manager', 'supplies.issue', 'organization'),
  ('safety-manager', 'supplies.stock', 'organization'),
  ('safety-manager', 'supplies.manage', 'organization'),
  ('company-admin', 'supplies.view', 'organization'),
  ('company-admin', 'supplies.issue', 'organization'),
  ('company-admin', 'supplies.stock', 'organization'),
  ('company-admin', 'supplies.manage', 'organization')
) as v(template_key, permission_key, scope)
join public.forge_role_templates rt on rt.template_key = v.template_key
join public.forge_permission_registry p on p.permission_key = v.permission_key
on conflict (template_id, permission_id) do update set allowed = true, scope = excluded.scope;

insert into public.forge_tenant_role_permissions (role_id, permission_id, allowed, scope)
select r.id, p.id, true, v.scope
from (values
  ('read-only', 'supplies.view', 'organization'),
  ('supervisor', 'supplies.view', 'location'),
  ('supervisor', 'supplies.issue', 'location'),
  ('location-administrator', 'supplies.view', 'location'),
  ('location-administrator', 'supplies.issue', 'location'),
  ('location-administrator', 'supplies.stock', 'location'),
  ('location-administrator', 'supplies.manage', 'location'),
  ('company-administrator', 'supplies.view', 'organization'),
  ('company-administrator', 'supplies.issue', 'organization'),
  ('company-administrator', 'supplies.stock', 'organization'),
  ('company-administrator', 'supplies.manage', 'organization'),
  ('company-owner', 'supplies.view', 'organization'),
  ('company-owner', 'supplies.issue', 'organization'),
  ('company-owner', 'supplies.stock', 'organization'),
  ('company-owner', 'supplies.manage', 'organization')
) as v(role_key, permission_key, scope)
join public.forge_tenant_roles r on r.role_key = v.role_key
join public.forge_permission_registry p on p.permission_key = v.permission_key
on conflict (role_id, permission_id) do update set allowed = true, scope = excluded.scope;
