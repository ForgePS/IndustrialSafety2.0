-- Port slice 24c: rack and dock imports in the Import Center.
--
-- Two new import types, warehouse_racks and warehouse_docks. Rows are saved through forge_warehouse_rack_save and
-- forge_warehouse_dock_save (the same checks as the forms). Rolling back removes a created rack or dock door through the
-- two functions below, since racks and docks change only inside the Warehouse Safety workflow and have no delete path of
-- their own. Both refuse unless the record was created by an import that is being rolled back, and unless nothing
-- depends on it (inspections, damage, dock checks, a QR code, links). The activity history is kept, with a last entry
-- saying the record was removed by the rollback. Service role only.

-- The import types the app has adapters for. Keep in step with IMPORT_TYPES in src/lib/forgeImportRules.ts.
create or replace function public.forge_import_type_valid(p_type text)
returns boolean
language sql
immutable
as $$
  select p_type in ('personnel','locations','departments','positions','training_completions','vehicles','chemicals','chemical_containers',
    'warehouse_racks','warehouse_docks');
$$;

-- Rows that point at a record, by referencing table (slice 23b), now also for racks and dock doors.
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
    'forge_warehouse_racks','forge_warehouse_docks') then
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

-- Remove a rack an import added. Refused once it has been inspected, has damage, a QR code or links, or was removed.
create or replace function public.forge_warehouse_rack_remove_imported(p_organization_id uuid, p_actor_user_id uuid, p_rack_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_rack public.forge_warehouse_racks;
begin
  perform set_config('forge.warehouse_workflow', 'on', true);
  select * into v_rack from public.forge_warehouse_racks where id = p_rack_id and organization_id = p_organization_id for update;
  if not found then
    raise exception 'Rack not found.' using errcode = 'P0002';
  end if;
  if not public.forge_import_rolling_back_target(p_organization_id, 'forge_warehouse_racks', v_rack.id) then
    raise exception 'Only a rack added by an import that is being rolled back can be removed.' using errcode = '42501';
  end if;
  if v_rack.status = 'removed' then
    raise exception 'It was removed in Warehouse Safety after the import.' using errcode = '22023';
  end if;
  if exists (select 1 from public.forge_warehouse_rack_inspections where rack_id = v_rack.id) then
    raise exception 'It has been inspected.' using errcode = '22023';
  end if;
  if exists (select 1 from public.forge_warehouse_rack_damage where rack_id = v_rack.id) then
    raise exception 'Damage is recorded on it.' using errcode = '22023';
  end if;
  if exists (select 1 from public.forge_qr_codes where target_type = 'warehouse_rack' and target_id = v_rack.id) then
    raise exception 'It has a QR code.' using errcode = '22023';
  end if;
  if exists (select 1 from public.forge_record_links where source_resource_id = v_rack.id or target_resource_id = v_rack.id) then
    raise exception 'Other records link to it.' using errcode = '22023';
  end if;
  delete from public.forge_warehouse_notice_log where subject_id = v_rack.id;
  delete from public.forge_warehouse_racks where id = v_rack.id;
  perform public.forge_warehouse_log(p_organization_id, 'rack', v_rack.id, null, 'removed',
    'Rack ' || v_rack.rack_number || ' removed: its import was rolled back', p_actor_user_id);
end;
$$;

-- Remove a dock door an import added. Refused once it has dock checks, a QR code or links.
create or replace function public.forge_warehouse_dock_remove_imported(p_organization_id uuid, p_actor_user_id uuid, p_dock_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_dock public.forge_warehouse_docks;
begin
  perform set_config('forge.warehouse_workflow', 'on', true);
  select * into v_dock from public.forge_warehouse_docks where id = p_dock_id and organization_id = p_organization_id for update;
  if not found then
    raise exception 'Dock not found.' using errcode = 'P0002';
  end if;
  if not public.forge_import_rolling_back_target(p_organization_id, 'forge_warehouse_docks', v_dock.id) then
    raise exception 'Only a dock door added by an import that is being rolled back can be removed.' using errcode = '42501';
  end if;
  if v_dock.archived_at is not null then
    raise exception 'It was removed in Warehouse Safety after the import.' using errcode = '22023';
  end if;
  if exists (select 1 from public.forge_warehouse_dock_checks where dock_id = v_dock.id) then
    raise exception 'Dock checks are recorded at it.' using errcode = '22023';
  end if;
  if exists (select 1 from public.forge_qr_codes where target_type = 'warehouse_dock' and target_id = v_dock.id) then
    raise exception 'It has a QR code.' using errcode = '22023';
  end if;
  if exists (select 1 from public.forge_record_links where source_resource_id = v_dock.id or target_resource_id = v_dock.id) then
    raise exception 'Other records link to it.' using errcode = '22023';
  end if;
  delete from public.forge_warehouse_docks where id = v_dock.id;
  perform public.forge_warehouse_log(p_organization_id, 'dock', v_dock.id, null, 'removed',
    'Dock door ' || v_dock.door_number || ' removed: its import was rolled back', p_actor_user_id);
end;
$$;

do $$
declare
  v_fn text;
begin
  foreach v_fn in array array[
    'forge_import_dependents(text, uuid, text[])',
    'forge_warehouse_rack_remove_imported(uuid, uuid, uuid)',
    'forge_warehouse_dock_remove_imported(uuid, uuid, uuid)'
  ]
  loop
    execute format('revoke all on function public.%s from public, anon, authenticated', v_fn);
    execute format('grant execute on function public.%s to service_role', v_fn);
  end loop;
end;
$$;
