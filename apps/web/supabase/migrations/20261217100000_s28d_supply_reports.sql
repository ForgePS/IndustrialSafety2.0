-- Port slice 28d: Safety Supplies reports, reminders, imports and the 1.0 data copy.
--
--   * Settings: reminders_enabled and ppe_replacement_warning_days for the daily reminders, and monthly_department_report
--     with monthly_report_id for 1.0's "Monthly Safety Supplies by Department" email. In 2.0 that email is a saved report
--     (supplies.department_usage, last month) with a monthly schedule in Reporting, which the settings page creates,
--     turns on and off; recipients can be changed on the saved report like any other schedule.
--   * forge_supply_notice_log: which reminder each person has had (low stock, lots expiring, PPE replacement, unit
--     inspections and kit checks), so a reminder goes once per subject, stage and due date. Low stock lines that are
--     restocked are cleared so they are reminded again the next time they run low.
--   * Import Center: supply_items (the catalog) and supply_stock (opening stock received into supply rooms). Rolling back
--     removes an imported item that nothing uses yet, and reverses an imported receipt with an adjustment while nothing
--     else has moved that stock since.
--   * 1.0 data copy: supplies joins the modules forge_legacy_module_cutover can switch.

-- ---------------------------------------------------------------------------
-- Settings
-- ---------------------------------------------------------------------------

alter table public.forge_supply_settings
  add column if not exists reminders_enabled boolean not null default true,
  add column if not exists ppe_replacement_warning_days integer not null default 30 check (ppe_replacement_warning_days between 1 and 365),
  add column if not exists monthly_department_report boolean not null default false,
  add column if not exists monthly_report_id uuid references public.forge_saved_reports(id) on delete set null;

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
    v.reminders_enabled := true;
    v.ppe_replacement_warning_days := 30;
    v.monthly_department_report := false;
  end if;
  return v;
end;
$$;

-- p_data may leave keys out: they keep their value. monthly_report_id is set only when p_data has the key.
create or replace function public.forge_supply_save_settings(p_organization_id uuid, p_actor_user_id uuid, p_data jsonb)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v public.forge_supply_settings := public.forge_supply_settings_for(p_organization_id);
  v_report uuid := case when p_data ? 'monthly_report_id' then nullif(p_data->>'monthly_report_id', '')::uuid else v.monthly_report_id end;
begin
  perform set_config('forge.supply_workflow', 'on', true);
  if v_report is not null and not exists (select 1 from public.forge_saved_reports where id = v_report and organization_id = p_organization_id) then
    raise exception 'Saved report not found.' using errcode = '22023';
  end if;
  insert into public.forge_supply_settings (organization_id, allow_negative_stock, require_signature, allow_training_override, expiry_warning_days,
    require_count_approval, blind_counts, require_po_approval, enable_purchase_requests, inspection_warning_days,
    reminders_enabled, ppe_replacement_warning_days, monthly_department_report, monthly_report_id, updated_by, updated_at)
  values (p_organization_id,
    coalesce((p_data->>'allow_negative_stock')::boolean, v.allow_negative_stock), coalesce((p_data->>'require_signature')::boolean, v.require_signature),
    coalesce((p_data->>'allow_training_override')::boolean, v.allow_training_override), coalesce(nullif(p_data->>'expiry_warning_days', '')::integer, v.expiry_warning_days),
    coalesce((p_data->>'require_count_approval')::boolean, v.require_count_approval), coalesce((p_data->>'blind_counts')::boolean, v.blind_counts),
    coalesce((p_data->>'require_po_approval')::boolean, v.require_po_approval), coalesce((p_data->>'enable_purchase_requests')::boolean, v.enable_purchase_requests),
    coalesce(nullif(p_data->>'inspection_warning_days', '')::integer, v.inspection_warning_days),
    coalesce((p_data->>'reminders_enabled')::boolean, v.reminders_enabled),
    coalesce(nullif(p_data->>'ppe_replacement_warning_days', '')::integer, v.ppe_replacement_warning_days),
    coalesce((p_data->>'monthly_department_report')::boolean, v.monthly_department_report), v_report,
    p_actor_user_id, now())
  on conflict (organization_id) do update set allow_negative_stock = excluded.allow_negative_stock, require_signature = excluded.require_signature,
    allow_training_override = excluded.allow_training_override, expiry_warning_days = excluded.expiry_warning_days,
    require_count_approval = excluded.require_count_approval, blind_counts = excluded.blind_counts, require_po_approval = excluded.require_po_approval,
    enable_purchase_requests = excluded.enable_purchase_requests, inspection_warning_days = excluded.inspection_warning_days,
    reminders_enabled = excluded.reminders_enabled, ppe_replacement_warning_days = excluded.ppe_replacement_warning_days,
    monthly_department_report = excluded.monthly_department_report, monthly_report_id = excluded.monthly_report_id,
    updated_by = excluded.updated_by, updated_at = now();
  perform public.forge_supply_log(p_organization_id, 'settings', null, 'updated', 'Safety Supplies settings changed', p_actor_user_id, p_data);
end;
$$;

-- ---------------------------------------------------------------------------
-- Reminder log
-- ---------------------------------------------------------------------------

create table if not exists public.forge_supply_notice_log (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  -- stock (a stock line), lot, assignment, serial (a unit's inspection) or kit (a kit check).
  subject_kind text not null check (subject_kind in ('stock','lot','assignment','serial','kit')),
  subject_id uuid not null,
  -- low / out for stock; due_soon / overdue (expiring / expired for lots) for the others.
  stage text not null check (stage in ('low','out','due_soon','overdue','expiring','expired')),
  -- The due date the reminder was about ('' when there is none), so a new date is reminded again.
  due_key text not null default '',
  created_at timestamptz not null default now()
);

create unique index if not exists forge_supply_notice_log_key on public.forge_supply_notice_log (organization_id, user_id, subject_kind, subject_id, stage, due_key);
create index if not exists forge_supply_notice_log_subject_idx on public.forge_supply_notice_log (organization_id, subject_kind, subject_id);

alter table public.forge_supply_notice_log enable row level security;

comment on table public.forge_supply_notice_log is 'Safety Supplies reminders already sent, one row per person, subject, stage and due date. Service role only.';

-- ---------------------------------------------------------------------------
-- Import Center
-- ---------------------------------------------------------------------------

-- The import types the app has adapters for. Keep in step with IMPORT_TYPES in src/lib/forgeImportRules.ts.
create or replace function public.forge_import_type_valid(p_type text)
returns boolean
language sql
immutable
as $$
  select p_type in ('personnel','locations','departments','positions','training_completions','vehicles','chemicals','chemical_containers',
    'warehouse_racks','warehouse_docks','supply_items','supply_stock');
$$;

create or replace function public.forge_import_dependents(p_table text, p_id uuid, p_ignore text[] default '{}')
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_fk record;
  v_count bigint;
  v_out jsonb := '[]'::jsonb;
begin
  if p_table not in ('locations','forge_departments','forge_positions','forge_personnel','forge_training_completions','forge_fleet_vehicles','forge_chemicals','forge_chemical_containers',
    'forge_warehouse_racks','forge_warehouse_docks','forge_supply_items','forge_supply_movements') then
    raise exception 'Unknown import target.' using errcode = '22023';
  end if;
  for v_fk in
    select c.conrelid::regclass::text as tbl, a.attname as col
    from pg_constraint c
    join pg_attribute a on a.attrelid = c.conrelid and a.attnum = c.conkey[1]
    where c.contype = 'f' and c.confrelid = ('public.' || p_table)::regclass and cardinality(c.conkey) = 1
      and c.connamespace = 'public'::regnamespace
  loop
    if v_fk.tbl = any(coalesce(p_ignore, '{}')) then
      continue;
    end if;
    execute format('select count(*) from %s where %I = $1', v_fk.tbl, v_fk.col) into v_count using p_id;
    if v_count > 0 then
      v_out := v_out || jsonb_build_object('table', v_fk.tbl, 'column', v_fk.col, 'count', v_count);
    end if;
  end loop;
  return v_out;
end;
$$;

-- Remove a catalog item an import added. Refused once anything uses it: stock, sizes, lots, units, vendor prices, kits,
-- requests, orders, counts or recalls (every table that points at the item), a QR code or links.
create or replace function public.forge_supply_item_remove_imported(p_organization_id uuid, p_actor_user_id uuid, p_item_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_item public.forge_supply_items;
  v_uses jsonb;
begin
  perform set_config('forge.supply_workflow', 'on', true);
  select * into v_item from public.forge_supply_items where id = p_item_id and organization_id = p_organization_id for update;
  if not found then
    raise exception 'Item not found.' using errcode = 'P0002';
  end if;
  if not public.forge_import_rolling_back_target(p_organization_id, 'forge_supply_items', v_item.id) then
    raise exception 'Only an item added by an import that is being rolled back can be removed.' using errcode = '42501';
  end if;
  if v_item.archived_at is not null then
    raise exception 'It was archived in Safety Supplies after the import.' using errcode = '22023';
  end if;
  v_uses := public.forge_import_dependents('forge_supply_items', v_item.id);
  if jsonb_array_length(v_uses) > 0 then
    raise exception 'Safety Supplies records use it (%).', (select string_agg(replace(replace(e->>'table', 'forge_supply_', ''), '_', ' '), ', ') from jsonb_array_elements(v_uses) e)
      using errcode = '22023';
  end if;
  if exists (select 1 from public.forge_record_links where source_resource_id = v_item.id or target_resource_id = v_item.id) then
    raise exception 'Other records link to it.' using errcode = '22023';
  end if;
  delete from public.forge_supply_items where id = v_item.id;
  perform public.forge_supply_log(p_organization_id, 'item', v_item.id, 'removed',
    'Item ' || v_item.item_number || ' removed: its import was rolled back', p_actor_user_id);
end;
$$;

-- Reverse stock an import received, with an adjustment back to what the room held before. Refused once anything else
-- has moved that item in that room (or the lot), so the reversal never takes stock somebody counted, issued or moved.
create or replace function public.forge_supply_receipt_remove_imported(p_organization_id uuid, p_actor_user_id uuid, p_movement_id uuid)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_move public.forge_supply_movements;
  v_lot public.forge_supply_lots;
  v_item public.forge_supply_items;
begin
  perform set_config('forge.supply_workflow', 'on', true);
  select * into v_move from public.forge_supply_movements where id = p_movement_id and organization_id = p_organization_id;
  if not found or v_move.kind <> 'receive' then
    raise exception 'Receipt not found.' using errcode = 'P0002';
  end if;
  if not public.forge_import_rolling_back_target(p_organization_id, 'forge_supply_movements', v_move.id) then
    raise exception 'Only stock received by an import that is being rolled back can be reversed.' using errcode = '42501';
  end if;
  select * into v_item from public.forge_supply_items where id = v_move.item_id;
  if v_item.serial_tracking then
    raise exception 'Serialized units are not imported.' using errcode = '22023';
  end if;
  perform 1 from public.forge_supply_stock
  where item_id = v_move.item_id and variant_id is not distinct from v_move.variant_id and supply_location_id = v_move.supply_location_id
  for update;
  if exists (
    select 1 from public.forge_supply_movements m
    where m.item_id = v_move.item_id and m.variant_id is not distinct from v_move.variant_id and m.supply_location_id = v_move.supply_location_id
      and m.id <> v_move.id and (m.created_at, m.id) > (v_move.created_at, v_move.id)
  ) then
    raise exception 'That stock has moved since it was imported (issued, counted, moved or received again).' using errcode = '22023';
  end if;
  if v_move.lot_id is not null then
    select * into v_lot from public.forge_supply_lots where id = v_move.lot_id for update;
    if v_lot.quantity < v_move.quantity then
      raise exception 'The lot no longer holds what was imported.' using errcode = '22023';
    end if;
    update public.forge_supply_lots
    set quantity = quantity - v_move.quantity, status = case when quantity - v_move.quantity = 0 then 'depleted' else status end, updated_at = now()
    where id = v_lot.id;
  end if;
  return public.forge_supply_apply(p_organization_id, p_actor_user_id, 'adjust', v_move.item_id, v_move.variant_id, v_move.supply_location_id, -v_move.quantity, 0,
    jsonb_build_object('lot_id', v_move.lot_id, 'reason', 'Import rolled back'));
end;
$$;

-- ---------------------------------------------------------------------------
-- 1.0 data copy
-- ---------------------------------------------------------------------------

alter table public.forge_legacy_module_cutover drop constraint if exists forge_legacy_module_cutover_module_check;
alter table public.forge_legacy_module_cutover
  add constraint forge_legacy_module_cutover_module_check
  check (module in ('structure', 'users', 'personnel', 'incidents', 'osha', 'corrective_actions', 'forms', 'supplies'));

-- ---------------------------------------------------------------------------
-- Grants
-- ---------------------------------------------------------------------------

revoke all on public.forge_supply_notice_log from public, anon, authenticated;
grant all on public.forge_supply_notice_log to service_role;

do $$
declare
  v_fn text;
begin
  foreach v_fn in array array[
    'forge_supply_settings_for(uuid)',
    'forge_supply_save_settings(uuid, uuid, jsonb)',
    'forge_import_dependents(text, uuid, text[])',
    'forge_supply_item_remove_imported(uuid, uuid, uuid)',
    'forge_supply_receipt_remove_imported(uuid, uuid, uuid)'
  ]
  loop
    execute format('revoke all on function public.%s from public, anon, authenticated', v_fn);
    execute format('grant execute on function public.%s to service_role', v_fn);
  end loop;
end;
$$;
