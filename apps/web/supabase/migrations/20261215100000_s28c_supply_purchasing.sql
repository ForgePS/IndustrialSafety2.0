-- Port slice 28c: Safety Supplies purchasing, cycle counts, unit inspections, kits and recalls.
--
-- 1.0 had vendors with their items and prices, purchase orders received into stock with a receipt, reorder rules, cycle
-- counts with an approval setting, inspections of serialized units, first-aid style kits, and tables (no workflow) for
-- purchase requests and recalls. This brings all of it to 2.0:
--
--   * forge_supply_vendors (VEN-) and forge_supply_vendor_items: the vendor's part number, pack size, price, minimum order,
--     lead time, last purchase and one preferred vendor per item (and size).
--   * forge_supply_purchase_requests (PRQ-): submitted -> approved | rejected -> ordered (put on a purchase order) | cancelled.
--   * forge_supply_purchase_orders (PO-): draft -> approved -> ordered -> partially_received -> received, or closed short
--     or cancelled. With the setting require_po_approval an order is approved before it is placed, by someone other than
--     who wrote it. Receiving makes a receipt (RCT-) and goes through the slice 28 receive into the ship-to room, so lots,
--     expiry and serial numbers all apply; the vendor's last price and purchase date follow. Lines can't be received past
--     what was ordered (1.0 allowed it).
--   * Reorder: low stock becomes draft purchase orders with each item's preferred vendor, less what is already on order.
--   * forge_supply_counts (CNT-): a room (or one category in it) is counted line by line (per lot for lot items), blind if
--     wanted. Submitting posts the differences as adjustments, measured against what was expected when the count started,
--     so stock that moves during the count isn't lost. With require_count_approval a count with differences waits for
--     approval (supplies.manage). Serialized units are checked by inspection instead.
--   * forge_supply_inspections: serialized units (harnesses, monitors ...) pass or fail. A failed unit on the shelf goes out
--     of service; the next inspection date follows the item's interval.
--   * forge_supply_kits (KIT-): first-aid, spill and other kits with their contents, checks (what was found, expiry) and
--     restock from a supply room (movement kind kit_restock). A kit is ready, needs restock, expired or out of service.
--   * forge_supply_recalls (RCL-): a recall notice names an item and lot or serial numbers; Forge finds the affected lots,
--     units, stock and the people holding them, and each is quarantined, removed or cleared until the recall is closed.
--   * New permissions supplies.purchase (vendors, purchase requests and orders) and supplies.inspect (unit inspections and
--     kit checks).

-- ---------------------------------------------------------------------------
-- Settings
-- ---------------------------------------------------------------------------

alter table public.forge_supply_settings
  add column if not exists require_count_approval boolean not null default false,
  add column if not exists blind_counts boolean not null default false,
  add column if not exists require_po_approval boolean not null default false,
  add column if not exists enable_purchase_requests boolean not null default true,
  add column if not exists inspection_warning_days integer not null default 14 check (inspection_warning_days between 1 and 365);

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
    v.require_count_approval := false;
    v.blind_counts := false;
    v.require_po_approval := false;
    v.enable_purchase_requests := true;
    v.inspection_warning_days := 14;
  end if;
  return v;
end;
$$;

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
  insert into public.forge_supply_settings (organization_id, allow_negative_stock, require_signature, allow_training_override, expiry_warning_days,
    require_count_approval, blind_counts, require_po_approval, enable_purchase_requests, inspection_warning_days, updated_by, updated_at)
  values (p_organization_id,
    coalesce((p_data->>'allow_negative_stock')::boolean, v.allow_negative_stock), coalesce((p_data->>'require_signature')::boolean, v.require_signature),
    coalesce((p_data->>'allow_training_override')::boolean, v.allow_training_override), coalesce(nullif(p_data->>'expiry_warning_days', '')::integer, v.expiry_warning_days),
    coalesce((p_data->>'require_count_approval')::boolean, v.require_count_approval), coalesce((p_data->>'blind_counts')::boolean, v.blind_counts),
    coalesce((p_data->>'require_po_approval')::boolean, v.require_po_approval), coalesce((p_data->>'enable_purchase_requests')::boolean, v.enable_purchase_requests),
    coalesce(nullif(p_data->>'inspection_warning_days', '')::integer, v.inspection_warning_days),
    p_actor_user_id, now())
  on conflict (organization_id) do update set allow_negative_stock = excluded.allow_negative_stock, require_signature = excluded.require_signature,
    allow_training_override = excluded.allow_training_override, expiry_warning_days = excluded.expiry_warning_days,
    require_count_approval = excluded.require_count_approval, blind_counts = excluded.blind_counts, require_po_approval = excluded.require_po_approval,
    enable_purchase_requests = excluded.enable_purchase_requests, inspection_warning_days = excluded.inspection_warning_days,
    updated_by = excluded.updated_by, updated_at = now();
  perform public.forge_supply_log(p_organization_id, 'settings', null, 'updated', 'Safety Supplies settings changed', p_actor_user_id, p_data);
end;
$$;

-- ---------------------------------------------------------------------------
-- Tables
-- ---------------------------------------------------------------------------

create table if not exists public.forge_supply_vendors (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  vendor_number text not null,
  name text not null check (btrim(name) <> ''),
  account_number text,
  contact_name text,
  phone text,
  email text,
  website text,
  address_line1 text,
  address_line2 text,
  city text,
  region text,
  postal_code text,
  country text,
  payment_terms text,
  shipping_terms text,
  notes text,
  status text not null default 'active' check (status in ('active','inactive')),
  created_by uuid references auth.users(id) on delete set null,
  updated_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create unique index if not exists forge_supply_vendors_number_idx on public.forge_supply_vendors (organization_id, vendor_number);
create unique index if not exists forge_supply_vendors_name_idx on public.forge_supply_vendors (organization_id, lower(name));

create table if not exists public.forge_supply_vendor_items (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  vendor_id uuid not null references public.forge_supply_vendors(id) on delete restrict,
  item_id uuid not null references public.forge_supply_items(id) on delete restrict,
  variant_id uuid references public.forge_supply_variants(id) on delete restrict,
  vendor_part_number text,
  package_size numeric(14,4) check (package_size is null or package_size > 0),
  unit_cost numeric(14,4) check (unit_cost is null or unit_cost >= 0),
  minimum_order numeric(14,4) check (minimum_order is null or minimum_order > 0),
  lead_time_days integer check (lead_time_days is null or lead_time_days >= 0),
  preferred boolean not null default false,
  last_purchased_on date,
  last_cost numeric(14,4),
  notes text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create unique index if not exists forge_supply_vendor_items_key_idx on public.forge_supply_vendor_items (vendor_id, item_id, variant_id) nulls not distinct;
create unique index if not exists forge_supply_vendor_items_preferred_idx on public.forge_supply_vendor_items (item_id, variant_id) nulls not distinct where preferred;
create index if not exists forge_supply_vendor_items_item_idx on public.forge_supply_vendor_items (item_id);

create table if not exists public.forge_supply_purchase_orders (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  po_number text not null,
  vendor_id uuid not null references public.forge_supply_vendors(id) on delete restrict,
  supply_location_id uuid not null references public.forge_supply_locations(id) on delete restrict,
  location_id uuid not null references public.locations(id) on delete restrict,
  status text not null default 'draft' check (status in ('draft','approved','ordered','partially_received','received','closed','cancelled')),
  order_date date,
  expected_on date,
  vendor_reference text,
  notes text,
  subtotal numeric(14,2) not null default 0,
  tax numeric(14,2) not null default 0 check (tax >= 0),
  shipping numeric(14,2) not null default 0 check (shipping >= 0),
  total numeric(14,2) generated always as (subtotal + tax + shipping) stored,
  created_by uuid references auth.users(id) on delete set null,
  approved_by uuid references auth.users(id) on delete set null,
  approved_at timestamptz,
  ordered_by uuid references auth.users(id) on delete set null,
  ordered_at timestamptz,
  received_at timestamptz,
  closed_by uuid references auth.users(id) on delete set null,
  closed_at timestamptz,
  close_reason text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create unique index if not exists forge_supply_purchase_orders_number_idx on public.forge_supply_purchase_orders (organization_id, po_number);
create index if not exists forge_supply_purchase_orders_status_idx on public.forge_supply_purchase_orders (organization_id, status, created_at desc);
create index if not exists forge_supply_purchase_orders_vendor_idx on public.forge_supply_purchase_orders (vendor_id, created_at desc);

create table if not exists public.forge_supply_purchase_requests (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  request_number text not null,
  supply_location_id uuid not null references public.forge_supply_locations(id) on delete restrict,
  location_id uuid not null references public.locations(id) on delete restrict,
  vendor_id uuid references public.forge_supply_vendors(id) on delete set null,
  needed_by date,
  reason text,
  status text not null default 'submitted' check (status in ('submitted','approved','rejected','ordered','cancelled')),
  purchase_order_id uuid references public.forge_supply_purchase_orders(id) on delete set null,
  requested_by uuid references auth.users(id) on delete set null,
  submitted_at timestamptz not null default now(),
  decided_by uuid references auth.users(id) on delete set null,
  decided_at timestamptz,
  decision_note text,
  updated_at timestamptz not null default now()
);

create unique index if not exists forge_supply_purchase_requests_number_idx on public.forge_supply_purchase_requests (organization_id, request_number);
create index if not exists forge_supply_purchase_requests_status_idx on public.forge_supply_purchase_requests (organization_id, status, submitted_at desc);

create table if not exists public.forge_supply_purchase_request_lines (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  purchase_request_id uuid not null references public.forge_supply_purchase_requests(id) on delete cascade,
  line_number integer not null,
  item_id uuid references public.forge_supply_items(id) on delete restrict,
  variant_id uuid references public.forge_supply_variants(id) on delete restrict,
  description text,
  quantity numeric(14,4) not null check (quantity > 0),
  estimated_unit_cost numeric(14,4) check (estimated_unit_cost is null or estimated_unit_cost >= 0),
  note text,
  check ((item_id is null) <> (description is null))
);

create index if not exists forge_supply_purchase_request_lines_idx on public.forge_supply_purchase_request_lines (purchase_request_id, line_number);

create table if not exists public.forge_supply_purchase_order_lines (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  purchase_order_id uuid not null references public.forge_supply_purchase_orders(id) on delete cascade,
  line_number integer not null,
  item_id uuid references public.forge_supply_items(id) on delete restrict,
  variant_id uuid references public.forge_supply_variants(id) on delete restrict,
  description text,
  vendor_part_number text,
  quantity_ordered numeric(14,4) not null check (quantity_ordered > 0),
  quantity_received numeric(14,4) not null default 0 check (quantity_received >= 0),
  unit_cost numeric(14,4) not null default 0 check (unit_cost >= 0),
  line_total numeric(14,2) generated always as (round(quantity_ordered * unit_cost, 2)) stored,
  purchase_request_line_id uuid references public.forge_supply_purchase_request_lines(id) on delete set null,
  note text,
  check ((item_id is null) <> (description is null)),
  check (quantity_received <= quantity_ordered)
);

create index if not exists forge_supply_purchase_order_lines_idx on public.forge_supply_purchase_order_lines (purchase_order_id, line_number);
create index if not exists forge_supply_purchase_order_lines_item_idx on public.forge_supply_purchase_order_lines (item_id);

create table if not exists public.forge_supply_receipts (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  receipt_number text not null,
  purchase_order_id uuid not null references public.forge_supply_purchase_orders(id) on delete restrict,
  supply_location_id uuid not null references public.forge_supply_locations(id) on delete restrict,
  location_id uuid not null references public.locations(id) on delete restrict,
  received_on date not null,
  packing_slip text,
  note text,
  received_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now()
);

create unique index if not exists forge_supply_receipts_number_idx on public.forge_supply_receipts (organization_id, receipt_number);
create index if not exists forge_supply_receipts_po_idx on public.forge_supply_receipts (purchase_order_id, created_at);

create table if not exists public.forge_supply_receipt_lines (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  receipt_id uuid not null references public.forge_supply_receipts(id) on delete restrict,
  purchase_order_line_id uuid not null references public.forge_supply_purchase_order_lines(id) on delete restrict,
  item_id uuid references public.forge_supply_items(id) on delete restrict,
  variant_id uuid references public.forge_supply_variants(id) on delete restrict,
  quantity numeric(14,4) not null check (quantity > 0),
  unit_cost numeric(14,4),
  lot_id uuid references public.forge_supply_lots(id) on delete restrict,
  lot_number text,
  expires_on date,
  serial_ids uuid[] not null default '{}',
  created_at timestamptz not null default now()
);

create index if not exists forge_supply_receipt_lines_idx on public.forge_supply_receipt_lines (receipt_id);

create table if not exists public.forge_supply_counts (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  count_number text not null,
  supply_location_id uuid not null references public.forge_supply_locations(id) on delete restrict,
  location_id uuid not null references public.locations(id) on delete restrict,
  category_id uuid references public.forge_supply_categories(id) on delete set null,
  count_type text not null default 'cycle' check (count_type in ('cycle','full','spot')),
  blind boolean not null default false,
  status text not null default 'in_progress' check (status in ('in_progress','submitted','completed','cancelled')),
  note text,
  started_by uuid references auth.users(id) on delete set null,
  started_at timestamptz not null default now(),
  submitted_by uuid references auth.users(id) on delete set null,
  submitted_at timestamptz,
  approved_by uuid references auth.users(id) on delete set null,
  completed_at timestamptz,
  cancelled_by uuid references auth.users(id) on delete set null,
  cancelled_at timestamptz,
  cancel_reason text,
  review_note text,
  updated_at timestamptz not null default now()
);

create unique index if not exists forge_supply_counts_number_idx on public.forge_supply_counts (organization_id, count_number);
create unique index if not exists forge_supply_counts_open_idx on public.forge_supply_counts (supply_location_id) where status in ('in_progress','submitted');
create index if not exists forge_supply_counts_status_idx on public.forge_supply_counts (organization_id, status, started_at desc);

create table if not exists public.forge_supply_count_lines (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  count_id uuid not null references public.forge_supply_counts(id) on delete cascade,
  line_number integer not null,
  item_id uuid not null references public.forge_supply_items(id) on delete restrict,
  variant_id uuid references public.forge_supply_variants(id) on delete restrict,
  lot_id uuid references public.forge_supply_lots(id) on delete restrict,
  expected numeric(14,4) not null,
  counted numeric(14,4) check (counted is null or counted >= 0),
  variance numeric(14,4) generated always as (counted - expected) stored,
  note text,
  counted_by uuid references auth.users(id) on delete set null,
  counted_at timestamptz,
  adjusted boolean not null default false
);

create unique index if not exists forge_supply_count_lines_key_idx on public.forge_supply_count_lines (count_id, item_id, variant_id, lot_id) nulls not distinct;

create table if not exists public.forge_supply_inspections (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  serial_id uuid not null references public.forge_supply_serials(id) on delete restrict,
  item_id uuid not null references public.forge_supply_items(id) on delete restrict,
  location_id uuid references public.locations(id) on delete restrict,
  inspection_type text not null default 'periodic' check (inspection_type in ('periodic','pre_use','annual','post_incident','other')),
  inspected_on date not null,
  inspector_user_id uuid references auth.users(id) on delete set null,
  inspector_personnel_id uuid references public.forge_personnel(id) on delete set null,
  inspector_name text,
  result text not null check (result in ('pass','fail')),
  condition text not null check (condition in ('new','good','fair','damaged','unsafe')),
  checklist jsonb not null default '[]'::jsonb,
  deficiencies text,
  corrective_action text,
  next_inspection_on date,
  status_before text,
  status_after text,
  created_at timestamptz not null default now(),
  check (result = 'pass' or deficiencies is not null)
);

create index if not exists forge_supply_inspections_serial_idx on public.forge_supply_inspections (serial_id, inspected_on desc);
create index if not exists forge_supply_inspections_org_idx on public.forge_supply_inspections (organization_id, inspected_on desc);
create index if not exists forge_supply_serials_due_idx on public.forge_supply_serials (organization_id, next_inspection_on) where next_inspection_on is not null and status not in ('lost','retired');

create table if not exists public.forge_supply_kits (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  kit_number text not null,
  name text not null check (btrim(name) <> ''),
  kit_type text not null default 'first_aid' check (kit_type in ('first_aid','spill','eyewash','aed','fire','trauma','other')),
  supply_location_id uuid not null references public.forge_supply_locations(id) on delete restrict,
  location_id uuid not null references public.locations(id) on delete restrict,
  placement text,
  status text not null default 'needs_restock' check (status in ('ready','needs_restock','expired','out_of_service','archived')),
  status_note text,
  check_interval_days integer check (check_interval_days is null or check_interval_days > 0),
  last_checked_on date,
  next_check_on date,
  notes text,
  created_by uuid references auth.users(id) on delete set null,
  updated_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create unique index if not exists forge_supply_kits_number_idx on public.forge_supply_kits (organization_id, kit_number);
create index if not exists forge_supply_kits_status_idx on public.forge_supply_kits (organization_id, status);

create table if not exists public.forge_supply_kit_contents (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  kit_id uuid not null references public.forge_supply_kits(id) on delete cascade,
  item_id uuid not null references public.forge_supply_items(id) on delete restrict,
  variant_id uuid references public.forge_supply_variants(id) on delete restrict,
  expected_quantity numeric(14,4) not null check (expected_quantity > 0),
  current_quantity numeric(14,4) not null default 0 check (current_quantity >= 0),
  expires_on date,
  updated_at timestamptz not null default now()
);

create unique index if not exists forge_supply_kit_contents_key_idx on public.forge_supply_kit_contents (kit_id, item_id, variant_id) nulls not distinct;

create table if not exists public.forge_supply_kit_checks (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  kit_id uuid not null references public.forge_supply_kits(id) on delete restrict,
  kind text not null check (kind in ('check','restock')),
  checked_on date not null,
  status_after text not null,
  lines jsonb not null default '[]'::jsonb,
  notes text,
  supply_location_id uuid references public.forge_supply_locations(id) on delete restrict,
  checked_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now()
);

create index if not exists forge_supply_kit_checks_idx on public.forge_supply_kit_checks (kit_id, created_at desc);

create table if not exists public.forge_supply_recalls (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  recall_number text not null,
  title text not null check (btrim(title) <> ''),
  manufacturer text,
  reference text,
  notice_date date,
  item_id uuid references public.forge_supply_items(id) on delete restrict,
  model text,
  lot_numbers text[] not null default '{}',
  serial_numbers text[] not null default '{}',
  description text,
  action_required text,
  status text not null default 'open' check (status in ('open','closed')),
  closed_by uuid references auth.users(id) on delete set null,
  closed_at timestamptz,
  close_note text,
  created_by uuid references auth.users(id) on delete set null,
  updated_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create unique index if not exists forge_supply_recalls_number_idx on public.forge_supply_recalls (organization_id, recall_number);

create table if not exists public.forge_supply_recall_matches (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  recall_id uuid not null references public.forge_supply_recalls(id) on delete cascade,
  match_kind text not null check (match_kind in ('lot','serial','stock','assignment')),
  lot_id uuid references public.forge_supply_lots(id) on delete restrict,
  serial_id uuid references public.forge_supply_serials(id) on delete restrict,
  stock_id uuid references public.forge_supply_stock(id) on delete restrict,
  assignment_id uuid references public.forge_supply_assignments(id) on delete restrict,
  item_id uuid not null references public.forge_supply_items(id) on delete restrict,
  variant_id uuid references public.forge_supply_variants(id) on delete restrict,
  supply_location_id uuid references public.forge_supply_locations(id) on delete restrict,
  location_id uuid references public.locations(id) on delete restrict,
  personnel_id uuid references public.forge_personnel(id) on delete set null,
  quantity numeric(14,4),
  status text not null default 'open' check (status in ('open','quarantined','removed','cleared')),
  note text,
  resolved_by uuid references auth.users(id) on delete set null,
  resolved_at timestamptz,
  created_at timestamptz not null default now(),
  check (num_nonnulls(lot_id, serial_id, stock_id, assignment_id) = 1)
);

create unique index if not exists forge_supply_recall_matches_key_idx on public.forge_supply_recall_matches (recall_id, coalesce(lot_id, serial_id, stock_id, assignment_id));

-- The ledger links receipts, counts, kits and recalls.
alter table public.forge_supply_movements add column if not exists receipt_id uuid references public.forge_supply_receipts(id) on delete restrict;
alter table public.forge_supply_movements add column if not exists count_id uuid references public.forge_supply_counts(id) on delete restrict;
alter table public.forge_supply_movements add column if not exists kit_id uuid references public.forge_supply_kits(id) on delete restrict;
alter table public.forge_supply_movements add column if not exists recall_id uuid references public.forge_supply_recalls(id) on delete restrict;

alter table public.forge_supply_movements drop constraint if exists forge_supply_movements_kind_check;
alter table public.forge_supply_movements
  add constraint forge_supply_movements_kind_check check (kind in ('receive','issue','return','transfer_out','transfer_in','adjust','ppe_return','reserve','release','kit_restock'));

alter table public.forge_supply_activity drop constraint if exists forge_supply_activity_subject_kind_check;
alter table public.forge_supply_activity
  add constraint forge_supply_activity_subject_kind_check check (subject_kind in ('item','location','serial','lot','assignment','settings','category','station',
    'vendor','purchase_request','purchase_order','count','kit','recall'));

-- ---------------------------------------------------------------------------
-- The slice 28 stock functions, passing the new ledger links through
-- ---------------------------------------------------------------------------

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
    lot_id, serial_id, issue_id, transfer_id, assignment_id, personnel_id, department_id, receipt_id, count_id, kit_id, recall_id, unit_cost, reason, performed_by)
  values (p_organization_id, p_kind, p_item_id, p_variant_id, p_supply_location_id, v_location, coalesce(p_quantity, 0), coalesce(p_reserved_change, 0), v_stock.on_hand, v_on_hand,
    nullif(p_extra->>'lot_id', '')::uuid, nullif(p_extra->>'serial_id', '')::uuid, nullif(p_extra->>'issue_id', '')::uuid, nullif(p_extra->>'transfer_id', '')::uuid,
    nullif(p_extra->>'assignment_id', '')::uuid, nullif(p_extra->>'personnel_id', '')::uuid, nullif(p_extra->>'department_id', '')::uuid,
    nullif(p_extra->>'receipt_id', '')::uuid, nullif(p_extra->>'count_id', '')::uuid, nullif(p_extra->>'kit_id', '')::uuid, nullif(p_extra->>'recall_id', '')::uuid,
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

-- Receive stock into a supply room (slice 28), now also linking a purchase order receipt (receipt_id).
-- p_data: { item_id, variant_id, supply_location_id, quantity, unit_cost, lot_number, manufacturer_lot, expires_on, received_on,
--           serials: ["mfr serial or blank", ...] (one per unit for a serialized item), reason, receipt_id }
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
        jsonb_build_object('serial_id', v_sid, 'unit_cost', p_data->>'unit_cost', 'reason', p_data->>'reason', 'receipt_id', p_data->>'receipt_id'));
    end loop;
    return jsonb_build_object('serial_ids', to_jsonb(v_serial_ids));
  end if;
  v_movement := public.forge_supply_apply(p_organization_id, p_actor_user_id, 'receive', v_item.id, v_variant, v_room, v_qty, 0,
    jsonb_build_object('lot_id', v_lot, 'unit_cost', p_data->>'unit_cost', 'reason', p_data->>'reason', 'receipt_id', p_data->>'receipt_id'));
  return jsonb_build_object('movement_id', v_movement, 'lot_id', v_lot);
end;
$$;

-- Set what is actually on hand (slice 28), now also linking a count (count_id) or recall (recall_id).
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
    set quantity = v_new, status = case when v_new = 0 and status <> 'quarantined' then 'depleted' when status = 'depleted' and v_new > 0 then 'current' else status end, updated_at = now()
    where id = v_lot.id;
  else
    select on_hand into v_current from public.forge_supply_stock where item_id = v_item.id and variant_id is not distinct from v_variant and supply_location_id = v_room;
    v_delta := v_new - coalesce(v_current, 0);
  end if;
  if v_delta = 0 then
    return null;
  end if;
  return public.forge_supply_apply(p_organization_id, p_actor_user_id, 'adjust', v_item.id, v_variant, v_room, v_delta, 0,
    jsonb_build_object('lot_id', v_lot.id, 'reason', v_reason, 'counted', coalesce((p_data->>'counted')::boolean, false),
      'count_id', p_data->>'count_id', 'recall_id', p_data->>'recall_id'));
end;
$$;

-- ---------------------------------------------------------------------------
-- Vendors
-- ---------------------------------------------------------------------------

-- Add or change a vendor. p_data: { name, account_number, contact_name, phone, email, website, address_line1, address_line2, city,
-- region, postal_code, country, payment_terms, shipping_terms, notes, status: active | inactive }
create or replace function public.forge_supply_vendor_save(p_organization_id uuid, p_actor_user_id uuid, p_vendor_id uuid, p_data jsonb)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_id uuid := p_vendor_id;
  v_name text := nullif(btrim(p_data->>'name'), '');
  v_status text := coalesce(nullif(p_data->>'status', ''), 'active');
  v_email text := nullif(btrim(p_data->>'email'), '');
begin
  perform set_config('forge.supply_workflow', 'on', true);
  if v_name is null then
    raise exception 'Enter the vendor''s name.' using errcode = '22023';
  end if;
  if v_status not in ('active','inactive') then
    raise exception 'Choose active or inactive.' using errcode = '22023';
  end if;
  if v_email is not null and v_email !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' then
    raise exception 'Enter a valid email address for the vendor.' using errcode = '22023';
  end if;
  if exists (select 1 from public.forge_supply_vendors where organization_id = p_organization_id and lower(name) = lower(v_name) and id is distinct from v_id) then
    raise exception 'There''s already a vendor named %.', v_name using errcode = '23505';
  end if;
  if v_id is null then
    insert into public.forge_supply_vendors (organization_id, vendor_number, name, account_number, contact_name, phone, email, website, address_line1, address_line2,
      city, region, postal_code, country, payment_terms, shipping_terms, notes, status, created_by, updated_by)
    values (p_organization_id, public.forge_supply_next_number(p_organization_id, 'VEN'), v_name, nullif(btrim(p_data->>'account_number'), ''),
      nullif(btrim(p_data->>'contact_name'), ''), nullif(btrim(p_data->>'phone'), ''), v_email, nullif(btrim(p_data->>'website'), ''),
      nullif(btrim(p_data->>'address_line1'), ''), nullif(btrim(p_data->>'address_line2'), ''), nullif(btrim(p_data->>'city'), ''), nullif(btrim(p_data->>'region'), ''),
      nullif(btrim(p_data->>'postal_code'), ''), nullif(btrim(p_data->>'country'), ''), nullif(btrim(p_data->>'payment_terms'), ''),
      nullif(btrim(p_data->>'shipping_terms'), ''), nullif(btrim(p_data->>'notes'), ''), v_status, p_actor_user_id, p_actor_user_id)
    returning id into v_id;
    perform public.forge_supply_log(p_organization_id, 'vendor', v_id, 'created', 'Vendor ' || v_name || ' added', p_actor_user_id);
  else
    update public.forge_supply_vendors
    set name = v_name, account_number = nullif(btrim(p_data->>'account_number'), ''), contact_name = nullif(btrim(p_data->>'contact_name'), ''),
        phone = nullif(btrim(p_data->>'phone'), ''), email = v_email, website = nullif(btrim(p_data->>'website'), ''),
        address_line1 = nullif(btrim(p_data->>'address_line1'), ''), address_line2 = nullif(btrim(p_data->>'address_line2'), ''),
        city = nullif(btrim(p_data->>'city'), ''), region = nullif(btrim(p_data->>'region'), ''), postal_code = nullif(btrim(p_data->>'postal_code'), ''),
        country = nullif(btrim(p_data->>'country'), ''), payment_terms = nullif(btrim(p_data->>'payment_terms'), ''),
        shipping_terms = nullif(btrim(p_data->>'shipping_terms'), ''), notes = nullif(btrim(p_data->>'notes'), ''), status = v_status,
        updated_by = p_actor_user_id, updated_at = now()
    where id = v_id and organization_id = p_organization_id;
    if not found then
      raise exception 'Vendor not found.' using errcode = 'P0002';
    end if;
    perform public.forge_supply_log(p_organization_id, 'vendor', v_id, 'updated', 'Vendor ' || v_name || ' changed', p_actor_user_id);
  end if;
  return v_id;
end;
$$;

-- What a vendor sells: add or change one item (and size). p_data: { vendor_id, item_id, variant_id, vendor_part_number, package_size,
-- unit_cost, minimum_order, lead_time_days, preferred, notes }. Making a vendor preferred unmarks the item's other preferred vendor.
create or replace function public.forge_supply_vendor_item_save(p_organization_id uuid, p_actor_user_id uuid, p_vendor_item_id uuid, p_data jsonb)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_id uuid := p_vendor_item_id;
  v_vendor uuid := nullif(p_data->>'vendor_id', '')::uuid;
  v_item uuid := nullif(p_data->>'item_id', '')::uuid;
  v_variant uuid := nullif(p_data->>'variant_id', '')::uuid;
  v_preferred boolean := coalesce((p_data->>'preferred')::boolean, false);
  v_old public.forge_supply_vendor_items;
begin
  perform set_config('forge.supply_workflow', 'on', true);
  if v_id is not null then
    select * into v_old from public.forge_supply_vendor_items where id = v_id and organization_id = p_organization_id for update;
    if not found then
      raise exception 'Vendor item not found.' using errcode = 'P0002';
    end if;
    v_vendor := v_old.vendor_id;
    v_item := v_old.item_id;
    v_variant := v_old.variant_id;
  end if;
  if not exists (select 1 from public.forge_supply_vendors where id = v_vendor and organization_id = p_organization_id) then
    raise exception 'Vendor not found.' using errcode = 'P0002';
  end if;
  if not exists (select 1 from public.forge_supply_items where id = v_item and organization_id = p_organization_id) then
    raise exception 'Choose the item.' using errcode = '22023';
  end if;
  if v_variant is not null and not exists (select 1 from public.forge_supply_variants where id = v_variant and item_id = v_item) then
    raise exception 'That size isn''t one of the item''s sizes.' using errcode = '22023';
  end if;
  if v_id is null and exists (select 1 from public.forge_supply_vendor_items where vendor_id = v_vendor and item_id = v_item and variant_id is not distinct from v_variant) then
    raise exception 'This vendor already lists that item.' using errcode = '23505';
  end if;
  if v_preferred then
    update public.forge_supply_vendor_items set preferred = false, updated_at = now()
    where item_id = v_item and variant_id is not distinct from v_variant and preferred and id is distinct from v_id;
  end if;
  if v_id is null then
    insert into public.forge_supply_vendor_items (organization_id, vendor_id, item_id, variant_id, vendor_part_number, package_size, unit_cost, minimum_order,
      lead_time_days, preferred, notes)
    values (p_organization_id, v_vendor, v_item, v_variant, nullif(btrim(p_data->>'vendor_part_number'), ''), nullif(p_data->>'package_size', '')::numeric,
      nullif(p_data->>'unit_cost', '')::numeric, nullif(p_data->>'minimum_order', '')::numeric, nullif(p_data->>'lead_time_days', '')::integer, v_preferred,
      nullif(btrim(p_data->>'notes'), ''))
    returning id into v_id;
  else
    update public.forge_supply_vendor_items
    set vendor_part_number = nullif(btrim(p_data->>'vendor_part_number'), ''), package_size = nullif(p_data->>'package_size', '')::numeric,
        unit_cost = nullif(p_data->>'unit_cost', '')::numeric, minimum_order = nullif(p_data->>'minimum_order', '')::numeric,
        lead_time_days = nullif(p_data->>'lead_time_days', '')::integer, preferred = v_preferred, notes = nullif(btrim(p_data->>'notes'), ''), updated_at = now()
    where id = v_id;
  end if;
  perform public.forge_supply_log(p_organization_id, 'vendor', v_vendor, 'item_saved',
    (select name from public.forge_supply_items where id = v_item) || ' listed' || case when v_preferred then ' (preferred)' else '' end, p_actor_user_id,
    jsonb_build_object('item_id', v_item, 'variant_id', v_variant));
  return v_id;
end;
$$;

create or replace function public.forge_supply_vendor_item_remove(p_organization_id uuid, p_actor_user_id uuid, p_vendor_item_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v public.forge_supply_vendor_items;
begin
  perform set_config('forge.supply_workflow', 'on', true);
  delete from public.forge_supply_vendor_items where id = p_vendor_item_id and organization_id = p_organization_id returning * into v;
  if not found then
    raise exception 'Vendor item not found.' using errcode = 'P0002';
  end if;
  perform public.forge_supply_log(p_organization_id, 'vendor', v.vendor_id, 'item_removed',
    (select name from public.forge_supply_items where id = v.item_id) || ' no longer listed', p_actor_user_id, jsonb_build_object('item_id', v.item_id));
end;
$$;

-- The vendor's line for an item: the size's own line first, then the item's.
create or replace function public.forge_supply_vendor_line(p_vendor_id uuid, p_item_id uuid, p_variant_id uuid)
returns public.forge_supply_vendor_items
language sql
stable
security definer
set search_path = public
as $$
  select * from public.forge_supply_vendor_items
  where vendor_id = p_vendor_id and item_id = p_item_id and (variant_id is not distinct from p_variant_id or variant_id is null)
  order by variant_id nulls last
  limit 1;
$$;

-- ---------------------------------------------------------------------------
-- Purchase orders
-- ---------------------------------------------------------------------------

create or replace function public.forge_supply_po_lock(p_organization_id uuid, p_po_id uuid, p_statuses text[])
returns public.forge_supply_purchase_orders
language plpgsql
security definer
set search_path = public
as $$
declare
  v public.forge_supply_purchase_orders;
begin
  select * into v from public.forge_supply_purchase_orders where id = p_po_id and organization_id = p_organization_id for update;
  if not found then
    raise exception 'Purchase order not found.' using errcode = 'P0002';
  end if;
  if not (v.status = any (p_statuses)) then
    raise exception 'Purchase order % is %: it can''t be changed that way now.', v.po_number, replace(v.status, '_', ' ') using errcode = '22023';
  end if;
  return v;
end;
$$;

create or replace function public.forge_supply_po_totals(p_po_id uuid)
returns void
language sql
security definer
set search_path = public
as $$
  update public.forge_supply_purchase_orders
  set subtotal = coalesce((select sum(line_total) from public.forge_supply_purchase_order_lines where purchase_order_id = p_po_id), 0), updated_at = now()
  where id = p_po_id;
$$;

-- A new draft purchase order. p_data: { expected_on, vendor_reference, notes, tax, shipping }
create or replace function public.forge_supply_po_create(p_organization_id uuid, p_actor_user_id uuid, p_vendor_id uuid, p_supply_location_id uuid, p_data jsonb)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_location uuid;
  v_id uuid;
  v_number text;
begin
  perform set_config('forge.supply_workflow', 'on', true);
  if not exists (select 1 from public.forge_supply_vendors where id = p_vendor_id and organization_id = p_organization_id and status = 'active') then
    raise exception 'Choose an active vendor.' using errcode = '22023';
  end if;
  select location_id into v_location from public.forge_supply_locations where id = p_supply_location_id and organization_id = p_organization_id and archived_at is null;
  if v_location is null then
    raise exception 'Choose the supply room the order ships to.' using errcode = '22023';
  end if;
  v_number := public.forge_supply_next_number(p_organization_id, 'PO');
  insert into public.forge_supply_purchase_orders (organization_id, po_number, vendor_id, supply_location_id, location_id, expected_on, vendor_reference, notes, tax, shipping, created_by)
  values (p_organization_id, v_number, p_vendor_id, p_supply_location_id, v_location, nullif(p_data->>'expected_on', '')::date, nullif(btrim(p_data->>'vendor_reference'), ''),
    nullif(btrim(p_data->>'notes'), ''), coalesce(nullif(p_data->>'tax', '')::numeric, 0), coalesce(nullif(p_data->>'shipping', '')::numeric, 0), p_actor_user_id)
  returning id into v_id;
  perform public.forge_supply_log(p_organization_id, 'purchase_order', v_id, 'created', 'Purchase order ' || v_number || ' drafted', p_actor_user_id);
  return v_id;
end;
$$;

-- Add a line to a draft order. The unit cost defaults to the vendor's price, then the item's last or standard cost.
create or replace function public.forge_supply_po_add_line(p_po public.forge_supply_purchase_orders, p_item_id uuid, p_variant_id uuid, p_description text,
  p_quantity numeric, p_unit_cost numeric, p_request_line_id uuid default null, p_note text default null)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_vendor public.forge_supply_vendor_items;
  v_cost numeric := p_unit_cost;
  v_id uuid;
begin
  perform set_config('forge.supply_workflow', 'on', true);
  if p_quantity is null or p_quantity <= 0 then
    raise exception 'Enter a quantity over zero for each line.' using errcode = '22023';
  end if;
  if v_cost is not null and v_cost < 0 then
    raise exception 'The unit cost can''t be negative.' using errcode = '22023';
  end if;
  if p_item_id is not null then
    perform public.forge_supply_check_line(p_po.organization_id, p_item_id, p_variant_id, p_po.supply_location_id);
    if exists (select 1 from public.forge_supply_items where id = p_item_id and serial_tracking) and p_quantity <> trunc(p_quantity) then
      raise exception 'Serialized items are ordered in whole units.' using errcode = '22023';
    end if;
    v_vendor := public.forge_supply_vendor_line(p_po.vendor_id, p_item_id, p_variant_id);
    v_cost := coalesce(v_cost, v_vendor.unit_cost, (select coalesce(last_cost, standard_cost) from public.forge_supply_items where id = p_item_id), 0);
  elsif nullif(btrim(p_description), '') is null then
    raise exception 'Describe what is being ordered.' using errcode = '22023';
  end if;
  insert into public.forge_supply_purchase_order_lines (organization_id, purchase_order_id, line_number, item_id, variant_id, description, vendor_part_number,
    quantity_ordered, unit_cost, purchase_request_line_id, note)
  values (p_po.organization_id, p_po.id, coalesce((select max(line_number) from public.forge_supply_purchase_order_lines where purchase_order_id = p_po.id), 0) + 1,
    p_item_id, p_variant_id, case when p_item_id is null then btrim(p_description) end, v_vendor.vendor_part_number, p_quantity, coalesce(v_cost, 0), p_request_line_id,
    nullif(btrim(p_note), ''))
  returning id into v_id;
  return v_id;
end;
$$;

-- Write a draft purchase order (new when p_po_id is null). p_data: { vendor_id, supply_location_id, expected_on, vendor_reference, notes,
-- tax, shipping, lines: [{ id, item_id, variant_id, description, quantity, unit_cost, note }] }. Lines given replace the order's lines
-- (a line keeping its id keeps its link to a purchase request). Returns the order id.
create or replace function public.forge_supply_po_save(p_organization_id uuid, p_actor_user_id uuid, p_po_id uuid, p_data jsonb)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v public.forge_supply_purchase_orders;
  v_line jsonb;
  v_keep uuid[] := '{}';
  v_old public.forge_supply_purchase_order_lines;
  v_new uuid;
  v_n integer := 0;
  v_vendor uuid := nullif(p_data->>'vendor_id', '')::uuid;
  v_room uuid := nullif(p_data->>'supply_location_id', '')::uuid;
begin
  perform set_config('forge.supply_workflow', 'on', true);
  if nullif(p_data->>'tax', '')::numeric < 0 or nullif(p_data->>'shipping', '')::numeric < 0 then
    raise exception 'Tax and shipping can''t be negative.' using errcode = '22023';
  end if;
  if p_po_id is null then
    v := public.forge_supply_po_lock(p_organization_id, public.forge_supply_po_create(p_organization_id, p_actor_user_id, v_vendor, v_room, p_data), array['draft']);
  else
    v := public.forge_supply_po_lock(p_organization_id, p_po_id, array['draft']);
    if v_vendor is not null and v_vendor <> v.vendor_id and not exists (select 1 from public.forge_supply_vendors where id = v_vendor and organization_id = p_organization_id and status = 'active') then
      raise exception 'Choose an active vendor.' using errcode = '22023';
    end if;
    if v_room is not null and v_room <> v.supply_location_id then
      if not exists (select 1 from public.forge_supply_locations where id = v_room and organization_id = p_organization_id and archived_at is null) then
        raise exception 'Choose the supply room the order ships to.' using errcode = '22023';
      end if;
    end if;
    update public.forge_supply_purchase_orders
    set vendor_id = coalesce(v_vendor, vendor_id),
        supply_location_id = coalesce(v_room, supply_location_id),
        location_id = coalesce((select location_id from public.forge_supply_locations where id = v_room), location_id),
        expected_on = nullif(p_data->>'expected_on', '')::date, vendor_reference = nullif(btrim(p_data->>'vendor_reference'), ''),
        notes = nullif(btrim(p_data->>'notes'), ''), tax = coalesce(nullif(p_data->>'tax', '')::numeric, 0), shipping = coalesce(nullif(p_data->>'shipping', '')::numeric, 0),
        updated_at = now()
    where id = v.id
    returning * into v;
  end if;
  if p_data ? 'lines' then
    if jsonb_array_length(p_data->'lines') > 200 then
      raise exception 'A purchase order can have at most 200 lines.' using errcode = '22023';
    end if;
    for v_line in select * from jsonb_array_elements(p_data->'lines')
    loop
      continue when nullif(v_line->>'item_id', '') is null and nullif(btrim(v_line->>'description'), '') is null;
      v_n := v_n + 1;
      select * into v_old from public.forge_supply_purchase_order_lines where id = nullif(v_line->>'id', '')::uuid and purchase_order_id = v.id;
      v_new := public.forge_supply_po_add_line(v, nullif(v_line->>'item_id', '')::uuid, nullif(v_line->>'variant_id', '')::uuid, v_line->>'description',
        nullif(v_line->>'quantity', '')::numeric, nullif(v_line->>'unit_cost', '')::numeric, v_old.purchase_request_line_id, v_line->>'note');
      update public.forge_supply_purchase_order_lines set line_number = v_n where id = v_new;
      v_keep := v_keep || v_new;
      v_old := null;
    end loop;
    delete from public.forge_supply_purchase_order_lines where purchase_order_id = v.id and not (id = any (v_keep));
  end if;
  perform public.forge_supply_po_totals(v.id);
  return v.id;
end;
$$;

-- Approve a draft order. With require_po_approval the approver can't be who wrote it.
create or replace function public.forge_supply_po_approve(p_organization_id uuid, p_actor_user_id uuid, p_po_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v public.forge_supply_purchase_orders := public.forge_supply_po_lock(p_organization_id, p_po_id, array['draft']);
begin
  perform set_config('forge.supply_workflow', 'on', true);
  if not exists (select 1 from public.forge_supply_purchase_order_lines where purchase_order_id = v.id) then
    raise exception 'Add at least one line before approving.' using errcode = '22023';
  end if;
  if (public.forge_supply_settings_for(p_organization_id)).require_po_approval and v.created_by = p_actor_user_id then
    raise exception 'Someone other than who wrote the order must approve it.' using errcode = '42501';
  end if;
  update public.forge_supply_purchase_orders set status = 'approved', approved_by = p_actor_user_id, approved_at = now(), updated_at = now() where id = v.id;
  perform public.forge_supply_log(p_organization_id, 'purchase_order', v.id, 'approved', 'Purchase order ' || v.po_number || ' approved', p_actor_user_id);
end;
$$;

-- Mark the order placed with the vendor. p_data: { order_date, expected_on, vendor_reference }
create or replace function public.forge_supply_po_order(p_organization_id uuid, p_actor_user_id uuid, p_po_id uuid, p_data jsonb)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v public.forge_supply_purchase_orders := public.forge_supply_po_lock(p_organization_id, p_po_id, array['draft','approved']);
  v_today date := public.forge_supply_today(p_organization_id);
  v_order_date date := coalesce(nullif(p_data->>'order_date', '')::date, v_today);
  v_lead integer;
begin
  perform set_config('forge.supply_workflow', 'on', true);
  if v.status = 'draft' and (public.forge_supply_settings_for(p_organization_id)).require_po_approval then
    raise exception 'Purchase order % needs approval before it is ordered.', v.po_number using errcode = '22023';
  end if;
  if not exists (select 1 from public.forge_supply_purchase_order_lines where purchase_order_id = v.id) then
    raise exception 'Add at least one line before ordering.' using errcode = '22023';
  end if;
  select max(coalesce(vi.lead_time_days, i.lead_time_days)) into v_lead
  from public.forge_supply_purchase_order_lines l
  join public.forge_supply_items i on i.id = l.item_id
  left join lateral (select * from public.forge_supply_vendor_line(v.vendor_id, l.item_id, l.variant_id)) vi on true
  where l.purchase_order_id = v.id;
  update public.forge_supply_purchase_orders
  set status = 'ordered', order_date = v_order_date, ordered_by = p_actor_user_id, ordered_at = now(),
      expected_on = coalesce(nullif(p_data->>'expected_on', '')::date, expected_on, v_order_date + v_lead),
      vendor_reference = coalesce(nullif(btrim(p_data->>'vendor_reference'), ''), vendor_reference),
      approved_by = coalesce(approved_by, case when status = 'draft' then p_actor_user_id end),
      approved_at = coalesce(approved_at, case when status = 'draft' then now() end),
      updated_at = now()
  where id = v.id;
  perform public.forge_supply_log(p_organization_id, 'purchase_order', v.id, 'ordered', 'Purchase order ' || v.po_number || ' ordered', p_actor_user_id);
end;
$$;

-- Receive against an order into its ship-to room. p_data: { received_on, packing_slip, note,
--   lines: [{ line_id, quantity, unit_cost, lot_number, manufacturer_lot, expires_on, serials: [] }] }
-- Returns { id, receipt_number }.
create or replace function public.forge_supply_po_receive(p_organization_id uuid, p_actor_user_id uuid, p_po_id uuid, p_data jsonb)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v public.forge_supply_purchase_orders := public.forge_supply_po_lock(p_organization_id, p_po_id, array['ordered','partially_received']);
  v_today date := public.forge_supply_today(p_organization_id);
  v_received date := coalesce(nullif(p_data->>'received_on', '')::date, v_today);
  v_receipt uuid;
  v_number text;
  v_line jsonb;
  v_po_line public.forge_supply_purchase_order_lines;
  v_qty numeric;
  v_cost numeric;
  v_result jsonb;
  v_any boolean := false;
  v_name text;
begin
  perform set_config('forge.supply_workflow', 'on', true);
  if v_received > v_today then
    raise exception 'The received date can''t be in the future.' using errcode = '22023';
  end if;
  v_number := public.forge_supply_next_number(p_organization_id, 'RCT');
  insert into public.forge_supply_receipts (organization_id, receipt_number, purchase_order_id, supply_location_id, location_id, received_on, packing_slip, note, received_by)
  values (p_organization_id, v_number, v.id, v.supply_location_id, v.location_id, v_received, nullif(btrim(p_data->>'packing_slip'), ''), nullif(btrim(p_data->>'note'), ''), p_actor_user_id)
  returning id into v_receipt;

  for v_line in select * from jsonb_array_elements(coalesce(p_data->'lines', '[]'::jsonb))
  loop
    v_qty := nullif(v_line->>'quantity', '')::numeric;
    continue when v_qty is null or v_qty = 0;
    select * into v_po_line from public.forge_supply_purchase_order_lines where id = nullif(v_line->>'line_id', '')::uuid and purchase_order_id = v.id for update;
    if not found then
      raise exception 'That line isn''t on purchase order %.', v.po_number using errcode = '22023';
    end if;
    v_name := coalesce((select name from public.forge_supply_items where id = v_po_line.item_id), v_po_line.description);
    if v_qty < 0 then
      raise exception 'Enter the quantity received for %.', v_name using errcode = '22023';
    end if;
    if v_po_line.quantity_received + v_qty > v_po_line.quantity_ordered then
      raise exception 'Only % of % is still to come on this order.', trim_scale(v_po_line.quantity_ordered - v_po_line.quantity_received)::text, v_name using errcode = '22023';
    end if;
    v_cost := coalesce(nullif(v_line->>'unit_cost', '')::numeric, v_po_line.unit_cost);
    v_result := '{}'::jsonb;
    if v_po_line.item_id is not null then
      v_result := public.forge_supply_receive(p_organization_id, p_actor_user_id, jsonb_build_object(
        'item_id', v_po_line.item_id, 'variant_id', v_po_line.variant_id, 'supply_location_id', v.supply_location_id, 'quantity', v_qty, 'unit_cost', v_cost,
        'lot_number', v_line->>'lot_number', 'manufacturer_lot', v_line->>'manufacturer_lot', 'expires_on', v_line->>'expires_on', 'received_on', v_received,
        'serials', coalesce(v_line->'serials', '[]'::jsonb), 'reason', v.po_number || ' / ' || v_number, 'receipt_id', v_receipt));
      update public.forge_supply_vendor_items
      set last_purchased_on = v_received, last_cost = v_cost, updated_at = now()
      where id = (public.forge_supply_vendor_line(v.vendor_id, v_po_line.item_id, v_po_line.variant_id)).id;
      if not found then
        insert into public.forge_supply_vendor_items (organization_id, vendor_id, item_id, variant_id, vendor_part_number, unit_cost, last_purchased_on, last_cost)
        values (p_organization_id, v.vendor_id, v_po_line.item_id, v_po_line.variant_id, v_po_line.vendor_part_number, v_cost, v_received, v_cost);
      end if;
    end if;
    insert into public.forge_supply_receipt_lines (organization_id, receipt_id, purchase_order_line_id, item_id, variant_id, quantity, unit_cost, lot_id, lot_number, expires_on, serial_ids)
    values (p_organization_id, v_receipt, v_po_line.id, v_po_line.item_id, v_po_line.variant_id, v_qty, v_cost, nullif(v_result->>'lot_id', '')::uuid,
      nullif(btrim(v_line->>'lot_number'), ''), nullif(v_line->>'expires_on', '')::date,
      coalesce((select array_agg(x::uuid) from jsonb_array_elements_text(coalesce(v_result->'serial_ids', '[]'::jsonb)) x), '{}'));
    update public.forge_supply_purchase_order_lines set quantity_received = quantity_received + v_qty where id = v_po_line.id;
    v_any := true;
  end loop;

  if not v_any then
    raise exception 'Enter what was received.' using errcode = '22023';
  end if;
  update public.forge_supply_purchase_orders
  set status = case when exists (select 1 from public.forge_supply_purchase_order_lines where purchase_order_id = v.id and quantity_received < quantity_ordered)
                    then 'partially_received' else 'received' end,
      received_at = now(), updated_at = now()
  where id = v.id;
  perform public.forge_supply_log(p_organization_id, 'purchase_order', v.id, 'received', v_number || ' received against ' || v.po_number, p_actor_user_id,
    jsonb_build_object('receipt_id', v_receipt));
  return jsonb_build_object('id', v_receipt, 'receipt_number', v_number);
end;
$$;

-- Close a part-received order: the rest won't come. p_data: { reason }
create or replace function public.forge_supply_po_close(p_organization_id uuid, p_actor_user_id uuid, p_po_id uuid, p_data jsonb)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v public.forge_supply_purchase_orders := public.forge_supply_po_lock(p_organization_id, p_po_id, array['partially_received']);
  v_reason text := nullif(btrim(p_data->>'reason'), '');
begin
  perform set_config('forge.supply_workflow', 'on', true);
  if v_reason is null then
    raise exception 'Give a reason for closing the order short.' using errcode = '22023';
  end if;
  update public.forge_supply_purchase_orders set status = 'closed', closed_by = p_actor_user_id, closed_at = now(), close_reason = v_reason, updated_at = now() where id = v.id;
  perform public.forge_supply_log(p_organization_id, 'purchase_order', v.id, 'closed', 'Purchase order ' || v.po_number || ' closed short: ' || v_reason, p_actor_user_id);
end;
$$;

-- Cancel an order nothing has been received on. Purchase requests on it go back to approved. p_data: { reason }
create or replace function public.forge_supply_po_cancel(p_organization_id uuid, p_actor_user_id uuid, p_po_id uuid, p_data jsonb)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v public.forge_supply_purchase_orders := public.forge_supply_po_lock(p_organization_id, p_po_id, array['draft','approved','ordered']);
  v_reason text := nullif(btrim(p_data->>'reason'), '');
begin
  perform set_config('forge.supply_workflow', 'on', true);
  if v.status = 'ordered' and v_reason is null then
    raise exception 'Give a reason for cancelling a placed order.' using errcode = '22023';
  end if;
  update public.forge_supply_purchase_orders set status = 'cancelled', closed_by = p_actor_user_id, closed_at = now(), close_reason = v_reason, updated_at = now() where id = v.id;
  update public.forge_supply_purchase_requests set status = 'approved', purchase_order_id = null, updated_at = now() where purchase_order_id = v.id and status = 'ordered';
  perform public.forge_supply_log(p_organization_id, 'purchase_order', v.id, 'cancelled', 'Purchase order ' || v.po_number || ' cancelled' || coalesce(': ' || v_reason, ''), p_actor_user_id);
end;
$$;

-- What is on order and still to come, per item, size and ship-to room.
create or replace function public.forge_supply_on_order(p_organization_id uuid)
returns table (item_id uuid, variant_id uuid, supply_location_id uuid, quantity numeric)
language sql
stable
security definer
set search_path = public
as $$
  select l.item_id, l.variant_id, po.supply_location_id, sum(l.quantity_ordered - l.quantity_received)
  from public.forge_supply_purchase_order_lines l
  join public.forge_supply_purchase_orders po on po.id = l.purchase_order_id
  where po.organization_id = p_organization_id and po.status in ('draft','approved','ordered','partially_received') and l.item_id is not null
  group by l.item_id, l.variant_id, po.supply_location_id
  having sum(l.quantity_ordered - l.quantity_received) > 0;
$$;

-- Low stock to draft purchase orders: one per preferred vendor and supply room (an open draft for that pair is reused).
-- What is already on order is taken off the suggestion, and a vendor's minimum order is respected.
-- p_data: { stock_ids: [] }. Returns { orders: [{ id, po_number }], skipped: [{ stock_id, reason }] }.
create or replace function public.forge_supply_reorder(p_organization_id uuid, p_actor_user_id uuid, p_data jsonb)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_ids uuid[] := coalesce((select array_agg(x::uuid) from jsonb_array_elements_text(coalesce(p_data->'stock_ids', '[]'::jsonb)) x), '{}');
  v_low record;
  v_vendor public.forge_supply_vendor_items;
  v_po public.forge_supply_purchase_orders;
  v_qty numeric;
  v_orders uuid[] := '{}';
  v_skipped jsonb := '[]'::jsonb;
  v_ordered uuid[] := '{}';
begin
  perform set_config('forge.supply_workflow', 'on', true);
  if cardinality(v_ids) = 0 then
    raise exception 'Choose the stock to reorder.' using errcode = '22023';
  end if;
  for v_low in
    select l.*, coalesce(o.quantity, 0) as on_order, i.serial_tracking
    from public.forge_supply_low_stock(p_organization_id, null) l
    join public.forge_supply_items i on i.id = l.item_id
    left join public.forge_supply_on_order(p_organization_id) o
      on o.item_id = l.item_id and o.variant_id is not distinct from l.variant_id and o.supply_location_id = l.supply_location_id
    where l.stock_id = any (v_ids)
    order by l.item_name
  loop
    v_ordered := v_ordered || v_low.stock_id;
    select * into v_vendor from public.forge_supply_vendor_items vi
    where vi.item_id = v_low.item_id and (vi.variant_id is not distinct from v_low.variant_id or vi.variant_id is null) and vi.preferred
      and exists (select 1 from public.forge_supply_vendors ve where ve.id = vi.vendor_id and ve.status = 'active')
    order by vi.variant_id nulls last
    limit 1;
    if not found then
      v_skipped := v_skipped || jsonb_build_object('stock_id', v_low.stock_id, 'reason', 'No preferred vendor');
      continue;
    end if;
    v_qty := v_low.suggested - v_low.on_order;
    if v_qty <= 0 then
      v_skipped := v_skipped || jsonb_build_object('stock_id', v_low.stock_id, 'reason', 'Already on order');
      continue;
    end if;
    v_qty := greatest(v_qty, coalesce(v_vendor.minimum_order, 0));
    if v_low.serial_tracking then
      v_qty := ceil(v_qty);
    end if;
    select * into v_po from public.forge_supply_purchase_orders
    where organization_id = p_organization_id and vendor_id = v_vendor.vendor_id and supply_location_id = v_low.supply_location_id and status = 'draft'
    order by (id = any (v_orders)) desc, created_at desc
    limit 1
    for update;
    if not found then
      v_po := public.forge_supply_po_lock(p_organization_id,
        public.forge_supply_po_create(p_organization_id, p_actor_user_id, v_vendor.vendor_id, v_low.supply_location_id, '{}'::jsonb), array['draft']);
    end if;
    perform public.forge_supply_po_add_line(v_po, v_low.item_id, v_low.variant_id, null, v_qty, null, null, 'Reorder: ' || trim_scale(v_low.available)::text || ' available');
    perform public.forge_supply_po_totals(v_po.id);
    if not (v_po.id = any (v_orders)) then
      v_orders := v_orders || v_po.id;
    end if;
  end loop;
  select v_skipped || coalesce(jsonb_agg(jsonb_build_object('stock_id', x, 'reason', 'Not low')), '[]'::jsonb) into v_skipped
  from unnest(v_ids) x where not (x = any (v_ordered));
  return jsonb_build_object(
    'orders', coalesce((select jsonb_agg(jsonb_build_object('id', id, 'po_number', po_number) order by po_number) from public.forge_supply_purchase_orders where id = any (v_orders)), '[]'::jsonb),
    'skipped', v_skipped);
end;
$$;

-- ---------------------------------------------------------------------------
-- Purchase requests
-- ---------------------------------------------------------------------------

create or replace function public.forge_supply_pr_lock(p_organization_id uuid, p_request_id uuid, p_statuses text[])
returns public.forge_supply_purchase_requests
language plpgsql
security definer
set search_path = public
as $$
declare
  v public.forge_supply_purchase_requests;
begin
  select * into v from public.forge_supply_purchase_requests where id = p_request_id and organization_id = p_organization_id for update;
  if not found then
    raise exception 'Purchase request not found.' using errcode = 'P0002';
  end if;
  if not (v.status = any (p_statuses)) then
    raise exception 'Purchase request % is %: it can''t be changed that way now.', v.request_number, v.status using errcode = '22023';
  end if;
  return v;
end;
$$;

-- Ask for something to be bought. p_data: { supply_location_id, vendor_id, needed_by, reason,
--   lines: [{ item_id, variant_id, quantity, estimated_unit_cost, note } | { description, quantity, estimated_unit_cost, note }] }
-- Returns { id, request_number }.
create or replace function public.forge_supply_pr_submit(p_organization_id uuid, p_actor_user_id uuid, p_data jsonb)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_room uuid := nullif(p_data->>'supply_location_id', '')::uuid;
  v_vendor uuid := nullif(p_data->>'vendor_id', '')::uuid;
  v_location uuid;
  v_id uuid;
  v_number text;
  v_line jsonb;
  v_item uuid;
  v_qty numeric;
  v_n integer := 0;
begin
  perform set_config('forge.supply_workflow', 'on', true);
  if not (public.forge_supply_settings_for(p_organization_id)).enable_purchase_requests then
    raise exception 'Purchase requests are turned off in the Safety Supplies settings.' using errcode = '22023';
  end if;
  select location_id into v_location from public.forge_supply_locations where id = v_room and organization_id = p_organization_id and archived_at is null;
  if v_location is null then
    raise exception 'Choose the supply room the supplies are for.' using errcode = '22023';
  end if;
  if v_vendor is not null and not exists (select 1 from public.forge_supply_vendors where id = v_vendor and organization_id = p_organization_id and status = 'active') then
    raise exception 'Choose an active vendor.' using errcode = '22023';
  end if;
  if jsonb_array_length(coalesce(p_data->'lines', '[]'::jsonb)) > 100 then
    raise exception 'A purchase request can have at most 100 lines.' using errcode = '22023';
  end if;
  v_number := public.forge_supply_next_number(p_organization_id, 'PRQ');
  insert into public.forge_supply_purchase_requests (organization_id, request_number, supply_location_id, location_id, vendor_id, needed_by, reason, requested_by)
  values (p_organization_id, v_number, v_room, v_location, v_vendor, nullif(p_data->>'needed_by', '')::date, nullif(btrim(p_data->>'reason'), ''), p_actor_user_id)
  returning id into v_id;
  for v_line in select * from jsonb_array_elements(coalesce(p_data->'lines', '[]'::jsonb))
  loop
    v_item := nullif(v_line->>'item_id', '')::uuid;
    continue when v_item is null and nullif(btrim(v_line->>'description'), '') is null;
    v_qty := nullif(v_line->>'quantity', '')::numeric;
    if v_qty is null or v_qty <= 0 then
      raise exception 'Enter a quantity over zero for each line.' using errcode = '22023';
    end if;
    if nullif(v_line->>'estimated_unit_cost', '')::numeric < 0 then
      raise exception 'The estimated cost can''t be negative.' using errcode = '22023';
    end if;
    if v_item is not null then
      perform public.forge_supply_check_line(p_organization_id, v_item, nullif(v_line->>'variant_id', '')::uuid, v_room);
    end if;
    v_n := v_n + 1;
    insert into public.forge_supply_purchase_request_lines (organization_id, purchase_request_id, line_number, item_id, variant_id, description, quantity, estimated_unit_cost, note)
    values (p_organization_id, v_id, v_n, v_item, case when v_item is not null then nullif(v_line->>'variant_id', '')::uuid end,
      case when v_item is null then btrim(v_line->>'description') end, v_qty, nullif(v_line->>'estimated_unit_cost', '')::numeric, nullif(btrim(v_line->>'note'), ''));
  end loop;
  if v_n = 0 then
    raise exception 'Add at least one item.' using errcode = '22023';
  end if;
  perform public.forge_supply_log(p_organization_id, 'purchase_request', v_id, 'submitted', 'Purchase request ' || v_number || ' submitted', p_actor_user_id);
  return jsonb_build_object('id', v_id, 'request_number', v_number);
end;
$$;

-- Approve or reject. p_data: { approve: bool, note } (a note is needed to reject)
create or replace function public.forge_supply_pr_decide(p_organization_id uuid, p_actor_user_id uuid, p_request_id uuid, p_data jsonb)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v public.forge_supply_purchase_requests := public.forge_supply_pr_lock(p_organization_id, p_request_id, array['submitted']);
  v_approve boolean := coalesce((p_data->>'approve')::boolean, false);
  v_note text := nullif(btrim(p_data->>'note'), '');
begin
  perform set_config('forge.supply_workflow', 'on', true);
  if not v_approve and v_note is null then
    raise exception 'Give a reason for rejecting the request.' using errcode = '22023';
  end if;
  update public.forge_supply_purchase_requests
  set status = case when v_approve then 'approved' else 'rejected' end, decided_by = p_actor_user_id, decided_at = now(), decision_note = v_note, updated_at = now()
  where id = v.id;
  perform public.forge_supply_log(p_organization_id, 'purchase_request', v.id, case when v_approve then 'approved' else 'rejected' end,
    'Purchase request ' || v.request_number || case when v_approve then ' approved' else ' rejected: ' || v_note end, p_actor_user_id);
end;
$$;

-- Put an approved request on a purchase order: a new draft for the vendor, or an open draft to the same supply room.
-- p_data: { vendor_id, purchase_order_id }. Returns the order id.
create or replace function public.forge_supply_pr_order(p_organization_id uuid, p_actor_user_id uuid, p_request_id uuid, p_data jsonb)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v public.forge_supply_purchase_requests := public.forge_supply_pr_lock(p_organization_id, p_request_id, array['approved']);
  v_po public.forge_supply_purchase_orders;
  v_line public.forge_supply_purchase_request_lines;
begin
  perform set_config('forge.supply_workflow', 'on', true);
  if nullif(p_data->>'purchase_order_id', '') is not null then
    v_po := public.forge_supply_po_lock(p_organization_id, (p_data->>'purchase_order_id')::uuid, array['draft']);
    if v_po.supply_location_id <> v.supply_location_id then
      raise exception 'Purchase order % ships to a different supply room.', v_po.po_number using errcode = '22023';
    end if;
  else
    v_po := public.forge_supply_po_lock(p_organization_id,
      public.forge_supply_po_create(p_organization_id, p_actor_user_id, coalesce(nullif(p_data->>'vendor_id', '')::uuid, v.vendor_id), v.supply_location_id,
        jsonb_build_object('notes', 'From ' || v.request_number)), array['draft']);
  end if;
  for v_line in select * from public.forge_supply_purchase_request_lines where purchase_request_id = v.id order by line_number
  loop
    perform public.forge_supply_po_add_line(v_po, v_line.item_id, v_line.variant_id, v_line.description, v_line.quantity, null, v_line.id, v_line.note);
  end loop;
  perform public.forge_supply_po_totals(v_po.id);
  update public.forge_supply_purchase_requests set status = 'ordered', purchase_order_id = v_po.id, updated_at = now() where id = v.id;
  perform public.forge_supply_log(p_organization_id, 'purchase_request', v.id, 'ordered', 'Purchase request ' || v.request_number || ' put on ' || v_po.po_number, p_actor_user_id,
    jsonb_build_object('purchase_order_id', v_po.id));
  return v_po.id;
end;
$$;

-- Withdraw a request not yet ordered. p_data: { reason }
create or replace function public.forge_supply_pr_cancel(p_organization_id uuid, p_actor_user_id uuid, p_request_id uuid, p_data jsonb)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v public.forge_supply_purchase_requests := public.forge_supply_pr_lock(p_organization_id, p_request_id, array['submitted','approved']);
begin
  perform set_config('forge.supply_workflow', 'on', true);
  update public.forge_supply_purchase_requests
  set status = 'cancelled', decided_by = p_actor_user_id, decided_at = now(), decision_note = coalesce(nullif(btrim(p_data->>'reason'), ''), decision_note), updated_at = now()
  where id = v.id;
  perform public.forge_supply_log(p_organization_id, 'purchase_request', v.id, 'cancelled', 'Purchase request ' || v.request_number || ' cancelled', p_actor_user_id);
end;
$$;

-- ---------------------------------------------------------------------------
-- Cycle counts
-- ---------------------------------------------------------------------------

create or replace function public.forge_supply_count_lock(p_organization_id uuid, p_count_id uuid, p_statuses text[])
returns public.forge_supply_counts
language plpgsql
security definer
set search_path = public
as $$
declare
  v public.forge_supply_counts;
begin
  select * into v from public.forge_supply_counts where id = p_count_id and organization_id = p_organization_id for update;
  if not found then
    raise exception 'Count not found.' using errcode = 'P0002';
  end if;
  if not (v.status = any (p_statuses)) then
    raise exception 'Count % is %: it can''t be changed that way now.', v.count_number, replace(v.status, '_', ' ') using errcode = '22023';
  end if;
  return v;
end;
$$;

-- Start counting a supply room (or one category in it). What is expected is taken now: one line per stock row, per lot for lot
-- items. Serialized units are checked by inspection instead. p_data: { supply_location_id, category_id, count_type, blind, note }
-- Returns { id, count_number }.
create or replace function public.forge_supply_count_start(p_organization_id uuid, p_actor_user_id uuid, p_data jsonb)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_room uuid := nullif(p_data->>'supply_location_id', '')::uuid;
  v_category uuid := nullif(p_data->>'category_id', '')::uuid;
  v_type text := coalesce(nullif(p_data->>'count_type', ''), 'cycle');
  v_location uuid;
  v_open text;
  v_id uuid;
  v_number text;
  v_lines integer;
begin
  perform set_config('forge.supply_workflow', 'on', true);
  select location_id into v_location from public.forge_supply_locations where id = v_room and organization_id = p_organization_id and archived_at is null;
  if v_location is null then
    raise exception 'Choose the supply room to count.' using errcode = '22023';
  end if;
  if v_type not in ('cycle','full','spot') then
    raise exception 'Choose the kind of count.' using errcode = '22023';
  end if;
  select count_number into v_open from public.forge_supply_counts where supply_location_id = v_room and status in ('in_progress','submitted');
  if v_open is not null then
    raise exception 'Count % is already open for this supply room.', v_open using errcode = '23505';
  end if;
  v_number := public.forge_supply_next_number(p_organization_id, 'CNT');
  insert into public.forge_supply_counts (organization_id, count_number, supply_location_id, location_id, category_id, count_type, blind, note, started_by)
  values (p_organization_id, v_number, v_room, v_location, v_category, v_type,
    coalesce((p_data->>'blind')::boolean, (public.forge_supply_settings_for(p_organization_id)).blind_counts), nullif(btrim(p_data->>'note'), ''), p_actor_user_id)
  returning id into v_id;
  insert into public.forge_supply_count_lines (organization_id, count_id, line_number, item_id, variant_id, lot_id, expected)
  select p_organization_id, v_id, row_number() over (order by x.item_name, x.variant_name nulls first, x.lot_number nulls first), x.item_id, x.variant_id, x.lot_id, x.expected
  from (
    select i.id as item_id, i.name as item_name, l.variant_id, v.name as variant_name, l.id as lot_id, l.lot_number, l.quantity as expected
    from public.forge_supply_lots l
    join public.forge_supply_items i on i.id = l.item_id
    left join public.forge_supply_variants v on v.id = l.variant_id
    where l.supply_location_id = v_room and i.lot_tracking and i.archived_at is null and l.quantity > 0
      and (v_category is null or i.category_id = v_category)
    union all
    select i.id, i.name, s.variant_id, v.name, null, null, s.on_hand
    from public.forge_supply_stock s
    join public.forge_supply_items i on i.id = s.item_id
    left join public.forge_supply_variants v on v.id = s.variant_id
    where s.supply_location_id = v_room and not i.lot_tracking and not i.serial_tracking and i.archived_at is null
      and (v_category is null or i.category_id = v_category)
  ) x;
  get diagnostics v_lines = row_count;
  if v_lines = 0 then
    raise exception 'There''s nothing to count there.' using errcode = '22023';
  end if;
  perform public.forge_supply_log(p_organization_id, 'count', v_id, 'started', 'Count ' || v_number || ' started', p_actor_user_id);
  return jsonb_build_object('id', v_id, 'count_number', v_number);
end;
$$;

-- Record what was counted. p_data: { lines: [{ line_id, counted (blank to clear), note }] }
create or replace function public.forge_supply_count_record(p_organization_id uuid, p_actor_user_id uuid, p_count_id uuid, p_data jsonb)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v public.forge_supply_counts := public.forge_supply_count_lock(p_organization_id, p_count_id, array['in_progress']);
  v_line jsonb;
  v_counted numeric;
begin
  perform set_config('forge.supply_workflow', 'on', true);
  for v_line in select * from jsonb_array_elements(coalesce(p_data->'lines', '[]'::jsonb))
  loop
    v_counted := nullif(v_line->>'counted', '')::numeric;
    if v_counted < 0 then
      raise exception 'A count can''t be below zero.' using errcode = '22023';
    end if;
    update public.forge_supply_count_lines
    set counted = v_counted, note = nullif(btrim(v_line->>'note'), ''),
        counted_by = case when v_counted is null then null else p_actor_user_id end, counted_at = case when v_counted is null then null else now() end
    where id = nullif(v_line->>'line_id', '')::uuid and count_id = v.id;
    if not found then
      raise exception 'That line isn''t on count %.', v.count_number using errcode = '22023';
    end if;
  end loop;
  update public.forge_supply_counts set updated_at = now() where id = v.id;
end;
$$;

-- Post a count's differences as adjustments, against stock as it is now: what was counted less what was expected at the start.
create or replace function public.forge_supply_count_post(p_count public.forge_supply_counts, p_actor_user_id uuid)
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  v_line record;
  v_now numeric;
  v_posted integer := 0;
begin
  perform set_config('forge.supply_workflow', 'on', true);
  for v_line in
    select cl.*, i.name as item_name, l.lot_number
    from public.forge_supply_count_lines cl
    join public.forge_supply_items i on i.id = cl.item_id
    left join public.forge_supply_lots l on l.id = cl.lot_id
    where cl.count_id = p_count.id and cl.variance <> 0
    order by cl.line_number
  loop
    if v_line.lot_id is not null then
      select quantity into v_now from public.forge_supply_lots where id = v_line.lot_id;
    else
      select on_hand into v_now from public.forge_supply_stock where item_id = v_line.item_id and variant_id is not distinct from v_line.variant_id and supply_location_id = p_count.supply_location_id;
    end if;
    if coalesce(v_now, 0) + v_line.variance < 0 then
      raise exception '% moved during the count: recount it.', v_line.item_name || coalesce(' lot ' || v_line.lot_number, '') using errcode = '22023';
    end if;
    perform public.forge_supply_adjust(p_count.organization_id, p_actor_user_id, jsonb_build_object(
      'item_id', v_line.item_id, 'variant_id', v_line.variant_id, 'supply_location_id', p_count.supply_location_id, 'lot_id', v_line.lot_id,
      'quantity', coalesce(v_now, 0) + v_line.variance, 'counted', true, 'count_id', p_count.id,
      'reason', p_count.count_number || ' count: ' || trim_scale(v_line.counted)::text || ' counted, ' || trim_scale(v_line.expected)::text || ' expected'));
    update public.forge_supply_count_lines set adjusted = true where id = v_line.id;
    v_posted := v_posted + 1;
  end loop;
  update public.forge_supply_stock s
  set last_counted_at = now(), updated_at = now()
  where s.supply_location_id = p_count.supply_location_id
    and exists (select 1 from public.forge_supply_count_lines cl where cl.count_id = p_count.id and cl.item_id = s.item_id and cl.variant_id is not distinct from s.variant_id);
  update public.forge_supply_counts set status = 'completed', completed_at = now(), updated_at = now() where id = p_count.id;
  return v_posted;
end;
$$;

-- Submit the count. Every line must be counted. Differences post at once, or wait for approval with require_count_approval.
-- Returns { status, adjusted }.
create or replace function public.forge_supply_count_submit(p_organization_id uuid, p_actor_user_id uuid, p_count_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v public.forge_supply_counts := public.forge_supply_count_lock(p_organization_id, p_count_id, array['in_progress']);
  v_left integer;
  v_diff integer;
  v_posted integer;
begin
  perform set_config('forge.supply_workflow', 'on', true);
  select count(*) filter (where counted is null), count(*) filter (where variance <> 0) into v_left, v_diff
  from public.forge_supply_count_lines where count_id = v.id;
  if v_left > 0 then
    raise exception 'Count every line before submitting: % to go.', v_left using errcode = '22023';
  end if;
  update public.forge_supply_counts set submitted_by = p_actor_user_id, submitted_at = now(), updated_at = now() where id = v.id returning * into v;
  if v_diff > 0 and (public.forge_supply_settings_for(p_organization_id)).require_count_approval then
    update public.forge_supply_counts set status = 'submitted' where id = v.id;
    perform public.forge_supply_log(p_organization_id, 'count', v.id, 'submitted', 'Count ' || v.count_number || ' submitted for approval (' || v_diff || ' differences)', p_actor_user_id);
    return jsonb_build_object('status', 'submitted', 'adjusted', 0);
  end if;
  v_posted := public.forge_supply_count_post(v, p_actor_user_id);
  perform public.forge_supply_log(p_organization_id, 'count', v.id, 'completed', 'Count ' || v.count_number || ' completed (' || v_posted || ' adjusted)', p_actor_user_id);
  return jsonb_build_object('status', 'completed', 'adjusted', v_posted);
end;
$$;

-- Approve a submitted count and post it. p_data: { note }
create or replace function public.forge_supply_count_approve(p_organization_id uuid, p_actor_user_id uuid, p_count_id uuid, p_data jsonb)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v public.forge_supply_counts := public.forge_supply_count_lock(p_organization_id, p_count_id, array['submitted']);
  v_posted integer;
begin
  perform set_config('forge.supply_workflow', 'on', true);
  update public.forge_supply_counts set approved_by = p_actor_user_id, review_note = nullif(btrim(p_data->>'note'), ''), updated_at = now() where id = v.id returning * into v;
  v_posted := public.forge_supply_count_post(v, p_actor_user_id);
  perform public.forge_supply_log(p_organization_id, 'count', v.id, 'approved', 'Count ' || v.count_number || ' approved (' || v_posted || ' adjusted)', p_actor_user_id);
  return jsonb_build_object('status', 'completed', 'adjusted', v_posted);
end;
$$;

-- Send a submitted count back to be counted again. p_data: { note }
create or replace function public.forge_supply_count_reopen(p_organization_id uuid, p_actor_user_id uuid, p_count_id uuid, p_data jsonb)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v public.forge_supply_counts := public.forge_supply_count_lock(p_organization_id, p_count_id, array['submitted']);
  v_note text := nullif(btrim(p_data->>'note'), '');
begin
  perform set_config('forge.supply_workflow', 'on', true);
  if v_note is null then
    raise exception 'Say what needs recounting.' using errcode = '22023';
  end if;
  update public.forge_supply_counts set status = 'in_progress', review_note = v_note, submitted_at = null, submitted_by = null, updated_at = now() where id = v.id;
  perform public.forge_supply_log(p_organization_id, 'count', v.id, 'reopened', 'Count ' || v.count_number || ' sent back: ' || v_note, p_actor_user_id);
end;
$$;

-- Cancel a count; nothing is adjusted. p_data: { reason }
create or replace function public.forge_supply_count_cancel(p_organization_id uuid, p_actor_user_id uuid, p_count_id uuid, p_data jsonb)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v public.forge_supply_counts := public.forge_supply_count_lock(p_organization_id, p_count_id, array['in_progress','submitted']);
begin
  perform set_config('forge.supply_workflow', 'on', true);
  update public.forge_supply_counts
  set status = 'cancelled', cancelled_by = p_actor_user_id, cancelled_at = now(), cancel_reason = nullif(btrim(p_data->>'reason'), ''), updated_at = now()
  where id = v.id;
  perform public.forge_supply_log(p_organization_id, 'count', v.id, 'cancelled', 'Count ' || v.count_number || ' cancelled', p_actor_user_id);
end;
$$;

-- ---------------------------------------------------------------------------
-- Unit inspections
-- ---------------------------------------------------------------------------

-- Inspect a serialized unit. p_data: { inspection_type, inspected_on, inspector_personnel_id, inspector_name, result: pass | fail,
--   condition, checklist: [{ label, ok }], deficiencies, corrective_action, next_inspection_on, return_to_service }
-- A failed unit on the shelf goes out of service; one with a person is marked unsafe (record its return to take it out).
-- A passed unit that was out of service goes back in with return_to_service. Returns the inspection id.
create or replace function public.forge_supply_inspect(p_organization_id uuid, p_actor_user_id uuid, p_serial_id uuid, p_data jsonb)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v public.forge_supply_serials;
  v_item public.forge_supply_items;
  v_today date := public.forge_supply_today(p_organization_id);
  v_on date := coalesce(nullif(p_data->>'inspected_on', '')::date, v_today);
  v_result text := nullif(p_data->>'result', '');
  v_condition text := coalesce(nullif(p_data->>'condition', ''), case when nullif(p_data->>'result', '') = 'fail' then 'damaged' else 'good' end);
  v_type text := coalesce(nullif(p_data->>'inspection_type', ''), 'periodic');
  v_deficiencies text := nullif(btrim(p_data->>'deficiencies'), '');
  v_next date := nullif(p_data->>'next_inspection_on', '')::date;
  v_status text;
  v_id uuid;
begin
  perform set_config('forge.supply_workflow', 'on', true);
  select * into v from public.forge_supply_serials where id = p_serial_id and organization_id = p_organization_id for update;
  if not found then
    raise exception 'Unit not found.' using errcode = 'P0002';
  end if;
  select * into v_item from public.forge_supply_items where id = v.item_id;
  if v.status in ('lost','retired') then
    raise exception 'Unit % is %.', v.asset_number, v.status using errcode = '22023';
  end if;
  if v_result not in ('pass','fail') then
    raise exception 'Choose pass or fail.' using errcode = '22023';
  end if;
  if v_type not in ('periodic','pre_use','annual','post_incident','other') then
    raise exception 'Choose the kind of inspection.' using errcode = '22023';
  end if;
  if v_condition not in ('new','good','fair','damaged','unsafe') then
    raise exception 'Choose the unit''s condition.' using errcode = '22023';
  end if;
  if v_on > v_today then
    raise exception 'The inspection date can''t be in the future.' using errcode = '22023';
  end if;
  if v_result = 'fail' and v_deficiencies is null then
    raise exception 'Describe what failed.' using errcode = '22023';
  end if;
  if v_result = 'pass' and v_condition in ('damaged','unsafe') then
    raise exception 'A damaged or unsafe unit can''t pass.' using errcode = '22023';
  end if;
  if v_next is not null and v_next <= v_on then
    raise exception 'The next inspection must be after this one.' using errcode = '22023';
  end if;
  if v_next is null and v_item.inspection_interval_days is not null then
    v_next := v_on + v_item.inspection_interval_days;
  end if;

  v_status := v.status;
  if v_result = 'fail' and v.status = 'available' then
    v_status := 'out_of_service';
    perform public.forge_supply_apply(p_organization_id, p_actor_user_id, 'adjust', v.item_id, v.variant_id, v.supply_location_id, -1, 0,
      jsonb_build_object('serial_id', v.id, 'reason', v.asset_number || ' failed inspection: ' || v_deficiencies));
  elsif v_result = 'pass' and v.status = 'out_of_service' and coalesce((p_data->>'return_to_service')::boolean, false) then
    if v.supply_location_id is null then
      raise exception 'Unit % has no supply room to go back to.', v.asset_number using errcode = '22023';
    end if;
    v_status := 'available';
    perform public.forge_supply_apply(p_organization_id, p_actor_user_id, 'adjust', v.item_id, v.variant_id, v.supply_location_id, 1, 0,
      jsonb_build_object('serial_id', v.id, 'reason', v.asset_number || ' passed inspection, back in service'));
  end if;

  insert into public.forge_supply_inspections (organization_id, serial_id, item_id, location_id, inspection_type, inspected_on, inspector_user_id, inspector_personnel_id,
    inspector_name, result, condition, checklist, deficiencies, corrective_action, next_inspection_on, status_before, status_after)
  values (p_organization_id, v.id, v.item_id, v.location_id, v_type, v_on, p_actor_user_id, nullif(p_data->>'inspector_personnel_id', '')::uuid,
    nullif(btrim(p_data->>'inspector_name'), ''), v_result, case when v_result = 'fail' and v.status in ('issued','assigned') then 'unsafe' else v_condition end,
    coalesce(p_data->'checklist', '[]'::jsonb), v_deficiencies, nullif(btrim(p_data->>'corrective_action'), ''), v_next, v.status, v_status)
  returning id into v_id;

  update public.forge_supply_serials
  set status = v_status,
      condition = case when v_result = 'fail' and v.status in ('issued','assigned') then 'unsafe' else v_condition end,
      last_inspected_on = greatest(coalesce(last_inspected_on, v_on), v_on),
      next_inspection_on = case when last_inspected_on is null or v_on >= last_inspected_on then v_next else next_inspection_on end,
      status_note = case when v_result = 'fail' then 'Failed inspection: ' || v_deficiencies when v_status <> v.status then null else status_note end,
      updated_at = now()
  where id = v.id;
  perform public.forge_supply_log(p_organization_id, 'serial', v.id, 'inspected', v.asset_number || ' ' || case when v_result = 'pass' then 'passed' else 'failed' end || ' inspection',
    p_actor_user_id, jsonb_build_object('inspection_id', v_id, 'result', v_result));
  return v_id;
end;
$$;

-- ---------------------------------------------------------------------------
-- Kits
-- ---------------------------------------------------------------------------

-- A kit's status from its contents: expired before short; out of service and archived are kept.
create or replace function public.forge_supply_kit_refresh(p_kit_id uuid)
returns text
language plpgsql
security definer
set search_path = public
as $$
declare
  v public.forge_supply_kits;
  v_status text;
  v_today date;
begin
  perform set_config('forge.supply_workflow', 'on', true);
  select * into v from public.forge_supply_kits where id = p_kit_id;
  if v.status in ('out_of_service','archived') then
    return v.status;
  end if;
  v_today := public.forge_supply_today(v.organization_id);
  v_status := case
    when exists (select 1 from public.forge_supply_kit_contents where kit_id = v.id and current_quantity > 0 and expires_on < v_today) then 'expired'
    when exists (select 1 from public.forge_supply_kit_contents where kit_id = v.id and current_quantity < expected_quantity) then 'needs_restock'
    else 'ready' end;
  if v_status <> v.status then
    update public.forge_supply_kits set status = v_status, updated_at = now() where id = v.id;
  end if;
  return v_status;
end;
$$;

-- Add or change a kit. p_data: { name, kit_type, supply_location_id (restocked from), placement, check_interval_days, notes,
--   contents: [{ item_id, variant_id, expected_quantity }] } (contents given replace the list; what is in the kit is kept).
create or replace function public.forge_supply_kit_save(p_organization_id uuid, p_actor_user_id uuid, p_kit_id uuid, p_data jsonb)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_id uuid := p_kit_id;
  v_name text := nullif(btrim(p_data->>'name'), '');
  v_type text := coalesce(nullif(p_data->>'kit_type', ''), 'first_aid');
  v_room uuid := nullif(p_data->>'supply_location_id', '')::uuid;
  v_interval integer := nullif(p_data->>'check_interval_days', '')::integer;
  v_location uuid;
  v_line jsonb;
  v_item uuid;
  v_variant uuid;
  v_qty numeric;
  v_keep uuid[] := '{}';
  v_content uuid;
  v_number text;
begin
  perform set_config('forge.supply_workflow', 'on', true);
  if v_name is null then
    raise exception 'Enter the kit''s name.' using errcode = '22023';
  end if;
  if v_type not in ('first_aid','spill','eyewash','aed','fire','trauma','other') then
    raise exception 'Choose the kind of kit.' using errcode = '22023';
  end if;
  if v_interval is not null and v_interval <= 0 then
    raise exception 'The check interval must be at least a day.' using errcode = '22023';
  end if;
  select location_id into v_location from public.forge_supply_locations where id = v_room and organization_id = p_organization_id and archived_at is null;
  if v_location is null then
    raise exception 'Choose the supply room the kit is restocked from.' using errcode = '22023';
  end if;
  if v_id is null then
    v_number := public.forge_supply_next_number(p_organization_id, 'KIT');
    insert into public.forge_supply_kits (organization_id, kit_number, name, kit_type, supply_location_id, location_id, placement, check_interval_days, notes,
      next_check_on, created_by, updated_by)
    values (p_organization_id, v_number, v_name, v_type, v_room, v_location, nullif(btrim(p_data->>'placement'), ''), v_interval, nullif(btrim(p_data->>'notes'), ''),
      case when v_interval is not null then public.forge_supply_today(p_organization_id) end, p_actor_user_id, p_actor_user_id)
    returning id into v_id;
    perform public.forge_supply_log(p_organization_id, 'kit', v_id, 'created', 'Kit ' || v_number || ' ' || v_name || ' added', p_actor_user_id);
  else
    update public.forge_supply_kits
    set name = v_name, kit_type = v_type, supply_location_id = v_room, location_id = v_location, placement = nullif(btrim(p_data->>'placement'), ''),
        check_interval_days = v_interval, notes = nullif(btrim(p_data->>'notes'), ''),
        next_check_on = case when v_interval is null then null when last_checked_on is not null then last_checked_on + v_interval else coalesce(next_check_on, public.forge_supply_today(p_organization_id)) end,
        updated_by = p_actor_user_id, updated_at = now()
    where id = v_id and organization_id = p_organization_id and status <> 'archived';
    if not found then
      raise exception 'Kit not found.' using errcode = 'P0002';
    end if;
    perform public.forge_supply_log(p_organization_id, 'kit', v_id, 'updated', 'Kit ' || v_name || ' changed', p_actor_user_id);
  end if;
  if p_data ? 'contents' then
    for v_line in select * from jsonb_array_elements(p_data->'contents')
    loop
      v_item := nullif(v_line->>'item_id', '')::uuid;
      continue when v_item is null;
      v_variant := nullif(v_line->>'variant_id', '')::uuid;
      v_qty := nullif(v_line->>'expected_quantity', '')::numeric;
      if v_qty is null or v_qty <= 0 then
        raise exception 'Enter how many of each item the kit holds.' using errcode = '22023';
      end if;
      if not exists (select 1 from public.forge_supply_items where id = v_item and organization_id = p_organization_id) then
        raise exception 'Item not found.' using errcode = 'P0002';
      end if;
      if exists (select 1 from public.forge_supply_items where id = v_item and serial_tracking) then
        raise exception 'Serialized items can''t go in a kit.' using errcode = '22023';
      end if;
      if v_variant is not null and not exists (select 1 from public.forge_supply_variants where id = v_variant and item_id = v_item) then
        raise exception 'That size isn''t one of the item''s sizes.' using errcode = '22023';
      end if;
      insert into public.forge_supply_kit_contents (organization_id, kit_id, item_id, variant_id, expected_quantity)
      values (p_organization_id, v_id, v_item, v_variant, v_qty)
      on conflict (kit_id, item_id, variant_id) do update set expected_quantity = excluded.expected_quantity, updated_at = now()
      returning id into v_content;
      v_keep := v_keep || v_content;
    end loop;
    delete from public.forge_supply_kit_contents where kit_id = v_id and not (id = any (v_keep));
  end if;
  perform public.forge_supply_kit_refresh(v_id);
  return v_id;
end;
$$;

-- Check a kit: what is found in good order (expired items are thrown out, not counted). p_data: { checked_on, notes,
--   lines: [{ content_id, found, expires_on }] }. Returns the kit's status.
create or replace function public.forge_supply_kit_check(p_organization_id uuid, p_actor_user_id uuid, p_kit_id uuid, p_data jsonb)
returns text
language plpgsql
security definer
set search_path = public
as $$
declare
  v public.forge_supply_kits;
  v_today date := public.forge_supply_today(p_organization_id);
  v_on date := coalesce(nullif(p_data->>'checked_on', '')::date, v_today);
  v_line jsonb;
  v_found numeric;
  v_expires date;
  v_content public.forge_supply_kit_contents;
  v_lines jsonb := '[]'::jsonb;
  v_status text;
begin
  perform set_config('forge.supply_workflow', 'on', true);
  select * into v from public.forge_supply_kits where id = p_kit_id and organization_id = p_organization_id and status <> 'archived' for update;
  if not found then
    raise exception 'Kit not found.' using errcode = 'P0002';
  end if;
  if v_on > v_today then
    raise exception 'The check date can''t be in the future.' using errcode = '22023';
  end if;
  for v_line in select * from jsonb_array_elements(coalesce(p_data->'lines', '[]'::jsonb))
  loop
    select * into v_content from public.forge_supply_kit_contents where id = nullif(v_line->>'content_id', '')::uuid and kit_id = v.id for update;
    if not found then
      raise exception 'That item isn''t in kit %.', v.kit_number using errcode = '22023';
    end if;
    v_found := nullif(v_line->>'found', '')::numeric;
    if v_found is null or v_found < 0 then
      raise exception 'Enter how many of each item are in the kit.' using errcode = '22023';
    end if;
    v_expires := case when v_found = 0 then null else coalesce(nullif(v_line->>'expires_on', '')::date, v_content.expires_on) end;
    update public.forge_supply_kit_contents set current_quantity = v_found, expires_on = v_expires, updated_at = now() where id = v_content.id;
    v_lines := v_lines || jsonb_build_object('content_id', v_content.id, 'item_id', v_content.item_id, 'variant_id', v_content.variant_id,
      'expected', v_content.expected_quantity, 'before', v_content.current_quantity, 'found', v_found, 'expires_on', v_expires);
  end loop;
  update public.forge_supply_kits
  set last_checked_on = greatest(coalesce(last_checked_on, v_on), v_on),
      next_check_on = case when check_interval_days is not null then greatest(coalesce(last_checked_on, v_on), v_on) + check_interval_days end,
      updated_at = now()
  where id = v.id;
  v_status := public.forge_supply_kit_refresh(v.id);
  insert into public.forge_supply_kit_checks (organization_id, kit_id, kind, checked_on, status_after, lines, notes, checked_by)
  values (p_organization_id, v.id, 'check', v_on, v_status, v_lines, nullif(btrim(p_data->>'notes'), ''), p_actor_user_id);
  perform public.forge_supply_log(p_organization_id, 'kit', v.id, 'checked', 'Kit ' || v.kit_number || ' checked: ' || replace(v_status, '_', ' '), p_actor_user_id);
  return v_status;
end;
$$;

-- Restock a kit from a supply room (its own unless another is given): stock leaves the room (first-expiring lots first) as
-- kit_restock. p_data: { supply_location_id, notes, lines: [{ content_id, quantity, lot_id, expires_on }] }. Returns the kit's status.
create or replace function public.forge_supply_kit_restock(p_organization_id uuid, p_actor_user_id uuid, p_kit_id uuid, p_data jsonb)
returns text
language plpgsql
security definer
set search_path = public
as $$
declare
  v public.forge_supply_kits;
  v_room uuid;
  v_line jsonb;
  v_qty numeric;
  v_content public.forge_supply_kit_contents;
  v_item public.forge_supply_items;
  v_taken jsonb;
  v_part jsonb;
  v_expires date;
  v_lines jsonb := '[]'::jsonb;
  v_status text;
  v_any boolean := false;
begin
  perform set_config('forge.supply_workflow', 'on', true);
  select * into v from public.forge_supply_kits where id = p_kit_id and organization_id = p_organization_id and status <> 'archived' for update;
  if not found then
    raise exception 'Kit not found.' using errcode = 'P0002';
  end if;
  v_room := coalesce(nullif(p_data->>'supply_location_id', '')::uuid, v.supply_location_id);
  for v_line in select * from jsonb_array_elements(coalesce(p_data->'lines', '[]'::jsonb))
  loop
    v_qty := nullif(v_line->>'quantity', '')::numeric;
    continue when v_qty is null or v_qty = 0;
    if v_qty < 0 then
      raise exception 'Enter a quantity over zero.' using errcode = '22023';
    end if;
    select * into v_content from public.forge_supply_kit_contents where id = nullif(v_line->>'content_id', '')::uuid and kit_id = v.id for update;
    if not found then
      raise exception 'That item isn''t in kit %.', v.kit_number using errcode = '22023';
    end if;
    select * into v_item from public.forge_supply_items where id = v_content.item_id;
    v_expires := nullif(v_line->>'expires_on', '')::date;
    if v_item.lot_tracking then
      v_taken := public.forge_supply_take_lots(p_organization_id, v_item.id, v_content.variant_id, v_room, v_qty, nullif(v_line->>'lot_id', '')::uuid);
      for v_part in select * from jsonb_array_elements(v_taken)
      loop
        perform public.forge_supply_apply(p_organization_id, p_actor_user_id, 'kit_restock', v_item.id, v_content.variant_id, v_room, -(v_part->>'quantity')::numeric, 0,
          jsonb_build_object('lot_id', v_part->>'lot_id', 'kit_id', v.id, 'reason', 'Restock ' || v.kit_number || ' ' || v.name));
      end loop;
      select coalesce(v_expires, min(l.expires_on)) into v_expires
      from public.forge_supply_lots l where l.id in (select (x->>'lot_id')::uuid from jsonb_array_elements(v_taken) x);
    else
      perform public.forge_supply_apply(p_organization_id, p_actor_user_id, 'kit_restock', v_item.id, v_content.variant_id, v_room, -v_qty, 0,
        jsonb_build_object('kit_id', v.id, 'reason', 'Restock ' || v.kit_number || ' ' || v.name));
    end if;
    update public.forge_supply_kit_contents
    set current_quantity = current_quantity + v_qty,
        expires_on = case when current_quantity > 0 and expires_on is not null and v_expires is not null then least(expires_on, v_expires)
                          when current_quantity > 0 then coalesce(expires_on, v_expires) else v_expires end,
        updated_at = now()
    where id = v_content.id;
    v_lines := v_lines || jsonb_build_object('content_id', v_content.id, 'item_id', v_item.id, 'variant_id', v_content.variant_id, 'quantity', v_qty, 'expires_on', v_expires);
    v_any := true;
  end loop;
  if not v_any then
    raise exception 'Enter what was put in the kit.' using errcode = '22023';
  end if;
  v_status := public.forge_supply_kit_refresh(v.id);
  insert into public.forge_supply_kit_checks (organization_id, kit_id, kind, checked_on, status_after, lines, notes, supply_location_id, checked_by)
  values (p_organization_id, v.id, 'restock', public.forge_supply_today(p_organization_id), v_status, v_lines, nullif(btrim(p_data->>'notes'), ''), v_room, p_actor_user_id);
  perform public.forge_supply_log(p_organization_id, 'kit', v.id, 'restocked', 'Kit ' || v.kit_number || ' restocked', p_actor_user_id);
  return v_status;
end;
$$;

-- Take a kit out of service, put it back, or archive it. p_data: { status: out_of_service | in_service | archived, note }
create or replace function public.forge_supply_kit_status(p_organization_id uuid, p_actor_user_id uuid, p_kit_id uuid, p_data jsonb)
returns text
language plpgsql
security definer
set search_path = public
as $$
declare
  v public.forge_supply_kits;
  v_to text := nullif(p_data->>'status', '');
  v_note text := nullif(btrim(p_data->>'note'), '');
begin
  perform set_config('forge.supply_workflow', 'on', true);
  select * into v from public.forge_supply_kits where id = p_kit_id and organization_id = p_organization_id and status <> 'archived' for update;
  if not found then
    raise exception 'Kit not found.' using errcode = 'P0002';
  end if;
  if v_to not in ('out_of_service','in_service','archived') then
    raise exception 'Choose the kit''s new status.' using errcode = '22023';
  end if;
  if v_to = 'out_of_service' and v_note is null then
    raise exception 'Give a reason.' using errcode = '22023';
  end if;
  update public.forge_supply_kits
  set status = case when v_to = 'in_service' then 'needs_restock' else v_to end, status_note = case when v_to = 'in_service' then null else v_note end, updated_at = now()
  where id = v.id;
  perform public.forge_supply_log(p_organization_id, 'kit', v.id, v_to, 'Kit ' || v.kit_number || ': ' || replace(v_to, '_', ' ') || coalesce(' (' || v_note || ')', ''), p_actor_user_id);
  return public.forge_supply_kit_refresh(v.id);
end;
$$;

-- ---------------------------------------------------------------------------
-- Recalls
-- ---------------------------------------------------------------------------

-- Add or change a recall notice. p_data: { title, manufacturer, reference, notice_date, item_id, model, lot_numbers: [], serial_numbers: [],
--   description, action_required }
create or replace function public.forge_supply_recall_save(p_organization_id uuid, p_actor_user_id uuid, p_recall_id uuid, p_data jsonb)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_id uuid := p_recall_id;
  v_title text := nullif(btrim(p_data->>'title'), '');
  v_item uuid := nullif(p_data->>'item_id', '')::uuid;
  v_lots text[] := coalesce((select array_agg(distinct btrim(x)) from jsonb_array_elements_text(coalesce(p_data->'lot_numbers', '[]'::jsonb)) x where btrim(x) <> ''), '{}');
  v_serials text[] := coalesce((select array_agg(distinct btrim(x)) from jsonb_array_elements_text(coalesce(p_data->'serial_numbers', '[]'::jsonb)) x where btrim(x) <> ''), '{}');
  v_number text;
begin
  perform set_config('forge.supply_workflow', 'on', true);
  if v_title is null then
    raise exception 'Enter the recall''s title.' using errcode = '22023';
  end if;
  if v_item is null then
    raise exception 'Choose the recalled item.' using errcode = '22023';
  end if;
  if not exists (select 1 from public.forge_supply_items where id = v_item and organization_id = p_organization_id) then
    raise exception 'Item not found.' using errcode = 'P0002';
  end if;
  if v_id is null then
    v_number := public.forge_supply_next_number(p_organization_id, 'RCL');
    insert into public.forge_supply_recalls (organization_id, recall_number, title, manufacturer, reference, notice_date, item_id, model, lot_numbers, serial_numbers,
      description, action_required, created_by, updated_by)
    values (p_organization_id, v_number, v_title, nullif(btrim(p_data->>'manufacturer'), ''), nullif(btrim(p_data->>'reference'), ''), nullif(p_data->>'notice_date', '')::date,
      v_item, nullif(btrim(p_data->>'model'), ''), v_lots, v_serials, nullif(btrim(p_data->>'description'), ''), nullif(btrim(p_data->>'action_required'), ''),
      p_actor_user_id, p_actor_user_id)
    returning id into v_id;
    perform public.forge_supply_log(p_organization_id, 'recall', v_id, 'created', 'Recall ' || v_number || ' ' || v_title || ' opened', p_actor_user_id);
  else
    update public.forge_supply_recalls
    set title = v_title, manufacturer = nullif(btrim(p_data->>'manufacturer'), ''), reference = nullif(btrim(p_data->>'reference'), ''),
        notice_date = nullif(p_data->>'notice_date', '')::date, item_id = v_item, model = nullif(btrim(p_data->>'model'), ''), lot_numbers = v_lots, serial_numbers = v_serials,
        description = nullif(btrim(p_data->>'description'), ''), action_required = nullif(btrim(p_data->>'action_required'), ''), updated_by = p_actor_user_id, updated_at = now()
    where id = v_id and organization_id = p_organization_id and status = 'open';
    if not found then
      raise exception 'Open recall not found.' using errcode = 'P0002';
    end if;
    perform public.forge_supply_log(p_organization_id, 'recall', v_id, 'updated', 'Recall ' || v_title || ' changed', p_actor_user_id);
  end if;
  return v_id;
end;
$$;

-- Find what a recall affects: the item's lots and units with the listed numbers (all of them when none are listed), plain stock
-- of the item when no numbers are listed, and people holding the item. Already found records are kept. Returns how many were added.
create or replace function public.forge_supply_recall_scan(p_organization_id uuid, p_actor_user_id uuid, p_recall_id uuid)
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  v public.forge_supply_recalls;
  v_item public.forge_supply_items;
  v_lots text[];
  v_serials text[];
  v_all boolean;
  v_added integer := 0;
  v_n integer;
begin
  perform set_config('forge.supply_workflow', 'on', true);
  select * into v from public.forge_supply_recalls where id = p_recall_id and organization_id = p_organization_id and status = 'open' for update;
  if not found then
    raise exception 'Open recall not found.' using errcode = 'P0002';
  end if;
  select * into v_item from public.forge_supply_items where id = v.item_id;
  v_lots := (select coalesce(array_agg(lower(x)), '{}') from unnest(v.lot_numbers) x);
  v_serials := (select coalesce(array_agg(lower(x)), '{}') from unnest(v.serial_numbers) x);
  v_all := cardinality(v_lots) = 0 and cardinality(v_serials) = 0;

  insert into public.forge_supply_recall_matches (organization_id, recall_id, match_kind, lot_id, item_id, variant_id, supply_location_id, location_id, quantity)
  select p_organization_id, v.id, 'lot', l.id, l.item_id, l.variant_id, l.supply_location_id, l.location_id, l.quantity
  from public.forge_supply_lots l
  where l.item_id = v.item_id and (l.quantity > 0 or l.status = 'quarantined')
    and (v_all or lower(l.lot_number) = any (v_lots) or lower(l.manufacturer_lot) = any (v_lots))
  on conflict do nothing;
  get diagnostics v_n = row_count;
  v_added := v_added + v_n;

  insert into public.forge_supply_recall_matches (organization_id, recall_id, match_kind, serial_id, item_id, variant_id, supply_location_id, location_id, personnel_id, quantity)
  select p_organization_id, v.id, 'serial', s.id, s.item_id, s.variant_id, s.supply_location_id, s.location_id,
    case when s.status in ('issued','assigned') then s.assigned_personnel_id end, 1
  from public.forge_supply_serials s
  where s.item_id = v.item_id and s.status not in ('lost','retired')
    and (v_all or lower(s.asset_number) = any (v_serials) or lower(s.manufacturer_serial) = any (v_serials))
  on conflict do nothing;
  get diagnostics v_n = row_count;
  v_added := v_added + v_n;

  if v_all and not v_item.lot_tracking and not v_item.serial_tracking then
    insert into public.forge_supply_recall_matches (organization_id, recall_id, match_kind, stock_id, item_id, variant_id, supply_location_id, location_id, quantity)
    select p_organization_id, v.id, 'stock', s.id, s.item_id, s.variant_id, s.supply_location_id, s.location_id, s.on_hand
    from public.forge_supply_stock s
    where s.item_id = v.item_id and s.on_hand > 0
    on conflict do nothing;
    get diagnostics v_n = row_count;
    v_added := v_added + v_n;
  end if;

  -- People holding the item (units are found above): assignments of lot items from a recalled lot, or of the item when nothing is listed.
  if not v_item.serial_tracking then
    insert into public.forge_supply_recall_matches (organization_id, recall_id, match_kind, assignment_id, item_id, variant_id, location_id, personnel_id, quantity)
    select p_organization_id, v.id, 'assignment', a.id, a.item_id, a.variant_id, a.location_id, a.personnel_id, a.quantity
    from public.forge_supply_assignments a
    left join public.forge_supply_lots l on l.id = a.lot_id
    where a.item_id = v.item_id and a.status = 'assigned'
      and (v_all or lower(l.lot_number) = any (v_lots) or lower(l.manufacturer_lot) = any (v_lots))
    on conflict do nothing;
    get diagnostics v_n = row_count;
    v_added := v_added + v_n;
  end if;

  perform public.forge_supply_log(p_organization_id, 'recall', v.id, 'scanned', 'Recall ' || v.recall_number || ': ' || v_added || ' affected records found', p_actor_user_id);
  return v_added;
end;
$$;

-- Deal with what a recall found. p_data: { match_ids: [], action: quarantine | remove | clear, note }
--   quarantine: a lot is quarantined, a unit on the shelf goes out of service.
--   remove: a lot or plain stock is taken off the books, a unit is retired.
--   clear: not affected after all (a note is needed).
-- A unit or PPE a person holds is returned first (through the assignment return), except to clear it.
create or replace function public.forge_supply_recall_act(p_organization_id uuid, p_actor_user_id uuid, p_recall_id uuid, p_data jsonb)
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  v public.forge_supply_recalls;
  v_action text := nullif(p_data->>'action', '');
  v_note text := nullif(btrim(p_data->>'note'), '');
  v_ids uuid[] := coalesce((select array_agg(x::uuid) from jsonb_array_elements_text(coalesce(p_data->'match_ids', '[]'::jsonb)) x), '{}');
  v_m public.forge_supply_recall_matches;
  v_lot public.forge_supply_lots;
  v_serial public.forge_supply_serials;
  v_stock public.forge_supply_stock;
  v_reason text;
  v_done integer := 0;
begin
  perform set_config('forge.supply_workflow', 'on', true);
  select * into v from public.forge_supply_recalls where id = p_recall_id and organization_id = p_organization_id and status = 'open' for update;
  if not found then
    raise exception 'Open recall not found.' using errcode = 'P0002';
  end if;
  if v_action not in ('quarantine','remove','clear') then
    raise exception 'Choose what to do.' using errcode = '22023';
  end if;
  if v_action = 'clear' and v_note is null then
    raise exception 'Say why it isn''t affected.' using errcode = '22023';
  end if;
  if cardinality(v_ids) = 0 then
    raise exception 'Choose what the action applies to.' using errcode = '22023';
  end if;
  v_reason := 'Recall ' || v.recall_number || coalesce(': ' || v_note, '');
  for v_m in select * from public.forge_supply_recall_matches where recall_id = v.id and id = any (v_ids) order by created_at for update
  loop
    if v_action = 'clear' then
      null;
    elsif v_m.match_kind = 'lot' then
      select * into v_lot from public.forge_supply_lots where id = v_m.lot_id;
      if v_lot.status <> 'quarantined' then
        perform public.forge_supply_lot_quarantine(p_organization_id, p_actor_user_id, v_lot.id, jsonb_build_object('quarantined', true, 'reason', v_reason));
      end if;
      if v_action = 'remove' and v_lot.quantity > 0 then
        perform public.forge_supply_adjust(p_organization_id, p_actor_user_id, jsonb_build_object('item_id', v_lot.item_id, 'variant_id', v_lot.variant_id,
          'supply_location_id', v_lot.supply_location_id, 'lot_id', v_lot.id, 'quantity', 0, 'reason', v_reason, 'recall_id', v.id));
      end if;
    elsif v_m.match_kind = 'serial' then
      select * into v_serial from public.forge_supply_serials where id = v_m.serial_id;
      if v_serial.status in ('issued','assigned') then
        raise exception 'Unit % is with a person. Record its return first.', v_serial.asset_number using errcode = '22023';
      end if;
      if v_serial.status not in ('lost','retired') then
        perform public.forge_supply_serial_status(p_organization_id, p_actor_user_id, v_serial.id,
          jsonb_build_object('status', case when v_action = 'remove' then 'retired' else 'out_of_service' end, 'note', v_reason));
      end if;
    elsif v_m.match_kind = 'stock' then
      if v_action = 'quarantine' then
        raise exception 'Stock without lots can''t be quarantined: remove it, or clear it.' using errcode = '22023';
      end if;
      select * into v_stock from public.forge_supply_stock where id = v_m.stock_id;
      if v_stock.on_hand > 0 then
        perform public.forge_supply_adjust(p_organization_id, p_actor_user_id, jsonb_build_object('item_id', v_stock.item_id, 'variant_id', v_stock.variant_id,
          'supply_location_id', v_stock.supply_location_id, 'quantity', 0, 'reason', v_reason, 'recall_id', v.id));
      end if;
    elsif v_m.match_kind = 'assignment' then
      if exists (select 1 from public.forge_supply_assignments where id = v_m.assignment_id and status = 'assigned') then
        raise exception 'Some of the recalled PPE is still with a person. Record its return first.' using errcode = '22023';
      end if;
    end if;
    update public.forge_supply_recall_matches
    set status = case v_action when 'quarantine' then 'quarantined' when 'remove' then 'removed' else 'cleared' end,
        note = coalesce(v_note, note), resolved_by = p_actor_user_id, resolved_at = now()
    where id = v_m.id;
    v_done := v_done + 1;
  end loop;
  if v_done = 0 then
    raise exception 'Those records aren''t on this recall.' using errcode = '22023';
  end if;
  perform public.forge_supply_log(p_organization_id, 'recall', v.id, v_action, 'Recall ' || v.recall_number || ': ' || v_done || ' ' || v_action || 'd', p_actor_user_id);
  return v_done;
end;
$$;

-- Close a recall once everything it found is dealt with. p_data: { note }
create or replace function public.forge_supply_recall_close(p_organization_id uuid, p_actor_user_id uuid, p_recall_id uuid, p_data jsonb)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v public.forge_supply_recalls;
  v_open integer;
begin
  perform set_config('forge.supply_workflow', 'on', true);
  select * into v from public.forge_supply_recalls where id = p_recall_id and organization_id = p_organization_id and status = 'open' for update;
  if not found then
    raise exception 'Open recall not found.' using errcode = 'P0002';
  end if;
  select count(*) into v_open from public.forge_supply_recall_matches where recall_id = v.id and status = 'open';
  if v_open > 0 then
    raise exception 'Deal with the % affected records still open first.', v_open using errcode = '22023';
  end if;
  update public.forge_supply_recalls set status = 'closed', closed_by = p_actor_user_id, closed_at = now(), close_note = nullif(btrim(p_data->>'note'), ''), updated_at = now()
  where id = v.id;
  perform public.forge_supply_log(p_organization_id, 'recall', v.id, 'closed', 'Recall ' || v.recall_number || ' closed', p_actor_user_id);
end;
$$;

-- ---------------------------------------------------------------------------
-- Guards (the slice 28 guards, extended to the new tables and links)
-- ---------------------------------------------------------------------------

-- Same as slice 28b, plus receipts, inspections and kit checks are kept as recorded.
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
  if tg_table_name in ('forge_supply_movements','forge_supply_issues','forge_supply_transfers','forge_supply_activity','forge_supply_request_events',
    'forge_supply_receipts','forge_supply_receipt_lines','forge_supply_inspections','forge_supply_kit_checks') then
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
      ('actor_personnel_id', 'forge_personnel'), ('inspector_personnel_id', 'forge_personnel'),
      ('department_id', 'forge_departments'), ('lot_id', 'forge_supply_lots'), ('serial_id', 'forge_supply_serials'), ('issue_id', 'forge_supply_issues'),
      ('transfer_id', 'forge_supply_transfers'), ('assignment_id', 'forge_supply_assignments'), ('stock_id', 'forge_supply_stock'),
      ('station_id', 'forge_supply_stations'), ('request_id', 'forge_supply_requests'), ('qr_code_id', 'forge_qr_codes'),
      ('vendor_id', 'forge_supply_vendors'), ('purchase_order_id', 'forge_supply_purchase_orders'), ('purchase_request_id', 'forge_supply_purchase_requests'),
      ('purchase_order_line_id', 'forge_supply_purchase_order_lines'), ('purchase_request_line_id', 'forge_supply_purchase_request_lines'),
      ('receipt_id', 'forge_supply_receipts'), ('count_id', 'forge_supply_counts'), ('kit_id', 'forge_supply_kits'), ('recall_id', 'forge_supply_recalls')
    ) as m(col, tbl)
  loop
    continue when not (j ? v_col) or j->>v_col is null;
    execute format('select exists (select 1 from public.%I where id = $1 and organization_id = $2)', v_table) into v_ok using (j->>v_col)::uuid, v_org;
    exit when not v_ok;
  end loop;
  if v_ok and tg_table_name in ('forge_supply_stock','forge_supply_lots','forge_supply_movements','forge_supply_request_lines','forge_supply_vendor_items',
    'forge_supply_purchase_request_lines','forge_supply_purchase_order_lines','forge_supply_receipt_lines','forge_supply_count_lines','forge_supply_kit_contents',
    'forge_supply_recall_matches') and j->>'variant_id' is not null then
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
  foreach v_t in array array['forge_supply_vendors','forge_supply_vendor_items','forge_supply_purchase_requests','forge_supply_purchase_request_lines',
    'forge_supply_purchase_orders','forge_supply_purchase_order_lines','forge_supply_receipts','forge_supply_receipt_lines','forge_supply_counts','forge_supply_count_lines',
    'forge_supply_inspections','forge_supply_kits','forge_supply_kit_contents','forge_supply_kit_checks','forge_supply_recalls','forge_supply_recall_matches']
  loop
    execute format('drop trigger if exists %I on public.%I', v_t || '_workflow', v_t);
    execute format('create trigger %I before insert or update or delete on public.%I for each row execute function public.forge_supply_workflow_guard()', v_t || '_workflow', v_t);
    execute format('drop trigger if exists %I on public.%I', v_t || '_company', v_t);
    execute format('create trigger %I before insert or update on public.%I for each row execute function public.forge_supply_company_guard()', v_t || '_company', v_t);
  end loop;
  foreach v_t in array array['forge_supply_receipts','forge_supply_receipt_lines','forge_supply_inspections','forge_supply_kit_checks']
  loop
    execute format('drop trigger if exists %I on public.%I', v_t || '_record', v_t);
    execute format('create trigger %I before update or delete on public.%I for each row execute function public.forge_supply_record_guard()', v_t || '_record', v_t);
  end loop;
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
  foreach v_t in array array['forge_supply_vendors','forge_supply_vendor_items','forge_supply_purchase_requests','forge_supply_purchase_request_lines',
    'forge_supply_purchase_orders','forge_supply_purchase_order_lines','forge_supply_receipts','forge_supply_receipt_lines','forge_supply_counts','forge_supply_count_lines',
    'forge_supply_inspections','forge_supply_kits','forge_supply_kit_contents','forge_supply_kit_checks','forge_supply_recalls','forge_supply_recall_matches']
  loop
    execute format('alter table public.%I enable row level security', v_t);
    execute format('revoke all on public.%I from anon, authenticated', v_t);
    execute format('grant all on public.%I to service_role', v_t);
  end loop;
  foreach v_fn in array array[
    'forge_supply_settings_for(uuid)',
    'forge_supply_save_settings(uuid, uuid, jsonb)',
    'forge_supply_apply(uuid, uuid, text, uuid, uuid, uuid, numeric, numeric, jsonb)',
    'forge_supply_receive(uuid, uuid, jsonb)',
    'forge_supply_adjust(uuid, uuid, jsonb)',
    'forge_supply_vendor_save(uuid, uuid, uuid, jsonb)',
    'forge_supply_vendor_item_save(uuid, uuid, uuid, jsonb)',
    'forge_supply_vendor_item_remove(uuid, uuid, uuid)',
    'forge_supply_vendor_line(uuid, uuid, uuid)',
    'forge_supply_po_lock(uuid, uuid, text[])',
    'forge_supply_po_totals(uuid)',
    'forge_supply_po_create(uuid, uuid, uuid, uuid, jsonb)',
    'forge_supply_po_add_line(public.forge_supply_purchase_orders, uuid, uuid, text, numeric, numeric, uuid, text)',
    'forge_supply_po_save(uuid, uuid, uuid, jsonb)',
    'forge_supply_po_approve(uuid, uuid, uuid)',
    'forge_supply_po_order(uuid, uuid, uuid, jsonb)',
    'forge_supply_po_receive(uuid, uuid, uuid, jsonb)',
    'forge_supply_po_close(uuid, uuid, uuid, jsonb)',
    'forge_supply_po_cancel(uuid, uuid, uuid, jsonb)',
    'forge_supply_on_order(uuid)',
    'forge_supply_reorder(uuid, uuid, jsonb)',
    'forge_supply_pr_lock(uuid, uuid, text[])',
    'forge_supply_pr_submit(uuid, uuid, jsonb)',
    'forge_supply_pr_decide(uuid, uuid, uuid, jsonb)',
    'forge_supply_pr_order(uuid, uuid, uuid, jsonb)',
    'forge_supply_pr_cancel(uuid, uuid, uuid, jsonb)',
    'forge_supply_count_lock(uuid, uuid, text[])',
    'forge_supply_count_start(uuid, uuid, jsonb)',
    'forge_supply_count_record(uuid, uuid, uuid, jsonb)',
    'forge_supply_count_post(public.forge_supply_counts, uuid)',
    'forge_supply_count_submit(uuid, uuid, uuid)',
    'forge_supply_count_approve(uuid, uuid, uuid, jsonb)',
    'forge_supply_count_reopen(uuid, uuid, uuid, jsonb)',
    'forge_supply_count_cancel(uuid, uuid, uuid, jsonb)',
    'forge_supply_inspect(uuid, uuid, uuid, jsonb)',
    'forge_supply_kit_refresh(uuid)',
    'forge_supply_kit_save(uuid, uuid, uuid, jsonb)',
    'forge_supply_kit_check(uuid, uuid, uuid, jsonb)',
    'forge_supply_kit_restock(uuid, uuid, uuid, jsonb)',
    'forge_supply_kit_status(uuid, uuid, uuid, jsonb)',
    'forge_supply_recall_save(uuid, uuid, uuid, jsonb)',
    'forge_supply_recall_scan(uuid, uuid, uuid)',
    'forge_supply_recall_act(uuid, uuid, uuid, jsonb)',
    'forge_supply_recall_close(uuid, uuid, uuid, jsonb)'
  ]
  loop
    execute format('revoke all on function public.%s from public, anon, authenticated', v_fn);
    execute format('grant execute on function public.%s to service_role', v_fn);
  end loop;
end;
$$;

revoke all on function public.forge_supply_record_guard() from public, anon, authenticated;
revoke all on function public.forge_supply_company_guard() from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- Permissions
-- ---------------------------------------------------------------------------

insert into public.forge_permission_registry
  (permission_key, feature_key, name, description, permission_group, action, tenant_assignable, tenant_can_scope, default_scope, is_sensitive, requires_confirmation, audit_use, danger_level, sort_order)
values
  ('supplies.purchase', 'safety_supplies', 'Purchase Safety Supplies', 'Keep vendors, approve purchase requests, write and place purchase orders and reorder low stock.', 'Safety Supplies', 'purchase', true, true, 'location', true, false, true, 'sensitive', 35),
  ('supplies.inspect', 'safety_supplies', 'Inspect Supply Equipment', 'Inspect serialized equipment and check kits.', 'Safety Supplies', 'inspect', true, true, 'location', false, false, true, 'normal', 25)
on conflict (permission_key) do update
set feature_key = excluded.feature_key, name = excluded.name, description = excluded.description, permission_group = excluded.permission_group,
    action = excluded.action, tenant_can_scope = excluded.tenant_can_scope, default_scope = excluded.default_scope,
    is_sensitive = excluded.is_sensitive, danger_level = excluded.danger_level, sort_order = excluded.sort_order, updated_at = now();

insert into public.forge_role_template_permissions (template_id, permission_id, allowed, scope)
select rt.id, p.id, true, v.scope
from (values
  ('supervisor', 'supplies.inspect', 'location'),
  ('safety-manager', 'supplies.inspect', 'organization'),
  ('safety-manager', 'supplies.purchase', 'organization'),
  ('company-admin', 'supplies.inspect', 'organization'),
  ('company-admin', 'supplies.purchase', 'organization')
) as v(template_key, permission_key, scope)
join public.forge_role_templates rt on rt.template_key = v.template_key
join public.forge_permission_registry p on p.permission_key = v.permission_key
on conflict (template_id, permission_id) do update set allowed = true, scope = excluded.scope;

insert into public.forge_tenant_role_permissions (role_id, permission_id, allowed, scope)
select r.id, p.id, true, v.scope
from (values
  ('supervisor', 'supplies.inspect', 'location'),
  ('location-administrator', 'supplies.inspect', 'location'),
  ('location-administrator', 'supplies.purchase', 'location'),
  ('company-administrator', 'supplies.inspect', 'organization'),
  ('company-administrator', 'supplies.purchase', 'organization'),
  ('company-owner', 'supplies.inspect', 'organization'),
  ('company-owner', 'supplies.purchase', 'organization')
) as v(role_key, permission_key, scope)
join public.forge_tenant_roles r on r.role_key = v.role_key
join public.forge_permission_registry p on p.permission_key = v.permission_key
on conflict (role_id, permission_id) do update set allowed = true, scope = excluded.scope;
