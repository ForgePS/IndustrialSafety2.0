-- Port slice 23b: Import Center rollback helpers.
--
-- Rolling an import back removes the records it created, unless something now depends on them. The app checks that
-- with forge_import_dependents (every foreign key pointing at the record, less the record's own history), and removes
-- chemicals and containers through the two functions below, since those tables change only inside the Chemical Safety
-- workflow (forge.chemical_workflow). Both refuse unless the record was created by an import that is being rolled
-- back, and unless nothing depends on it. Service role only.

-- Rows that point at a record, by referencing table. p_ignore lists tables that are the record's own history.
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
  if p_table not in ('locations','forge_departments','forge_positions','forge_personnel','forge_training_completions','forge_fleet_vehicles','forge_chemicals','forge_chemical_containers') then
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

-- Whether a record is the target of a created row of an import now being rolled back.
create or replace function public.forge_import_rolling_back_target(p_organization_id uuid, p_table text, p_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1 from public.forge_import_rows r
    join public.forge_import_jobs j on j.id = r.job_id
    where r.organization_id = p_organization_id and r.target_table = p_table and r.target_id = p_id
      and r.status = 'created' and j.status = 'rolling_back'
  );
$$;

-- Remove a chemical an import added. Refused once it has containers, exposure samples, an uploaded SDS file or a
-- Document Control SDS, or links to other records. Its ingredients, SDS links and history go with it.
create or replace function public.forge_chemical_remove_imported(p_organization_id uuid, p_actor_user_id uuid, p_chemical_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_chem public.forge_chemicals;
begin
  perform set_config('forge.chemical_workflow', 'on', true);
  select * into v_chem from public.forge_chemicals where id = p_chemical_id and organization_id = p_organization_id for update;
  if not found then
    raise exception 'Chemical not found.' using errcode = 'P0002';
  end if;
  if not public.forge_import_rolling_back_target(p_organization_id, 'forge_chemicals', v_chem.id) then
    raise exception 'Only a chemical added by an import that is being rolled back can be removed.' using errcode = '42501';
  end if;
  if exists (select 1 from public.forge_chemical_containers where chemical_id = v_chem.id) then
    raise exception 'It has containers in the inventory.' using errcode = '22023';
  end if;
  if exists (select 1 from public.forge_chemical_exposures where chemical_id = v_chem.id) then
    raise exception 'It has exposure samples.' using errcode = '22023';
  end if;
  if exists (select 1 from public.forge_chemical_sds where chemical_id = v_chem.id and (storage_path is not null or document_id is not null)) then
    raise exception 'A safety data sheet was uploaded or linked to it after the import.' using errcode = '22023';
  end if;
  if exists (select 1 from public.forge_record_links where source_resource_id = v_chem.id or target_resource_id = v_chem.id) then
    raise exception 'Other records link to it.' using errcode = '22023';
  end if;
  delete from public.forge_chemical_notice_log where subject_id = v_chem.id;
  -- Ingredients, SDS links and history cascade (their guards let a cascaded delete through).
  delete from public.forge_chemicals where id = v_chem.id;
end;
$$;

-- Remove a container an import added. Refused once it has been counted, moved, emptied or disposed of.
create or replace function public.forge_chemical_container_remove_imported(p_organization_id uuid, p_actor_user_id uuid, p_container_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_box public.forge_chemical_containers;
begin
  perform set_config('forge.chemical_workflow', 'on', true);
  select * into v_box from public.forge_chemical_containers where id = p_container_id and organization_id = p_organization_id for update;
  if not found then
    raise exception 'Container not found.' using errcode = 'P0002';
  end if;
  if not public.forge_import_rolling_back_target(p_organization_id, 'forge_chemical_containers', v_box.id) then
    raise exception 'Only a container added by an import that is being rolled back can be removed.' using errcode = '42501';
  end if;
  if exists (select 1 from public.forge_chemical_inventory_log where container_id = v_box.id and action <> 'added') then
    raise exception 'It has been counted, moved or updated since the import.' using errcode = '22023';
  end if;
  delete from public.forge_chemical_notice_log where subject_id = v_box.id;
  delete from public.forge_chemical_containers where id = v_box.id;
end;
$$;

do $$
declare
  v_fn text;
begin
  foreach v_fn in array array[
    'forge_import_dependents(text, uuid, text[])',
    'forge_import_rolling_back_target(uuid, text, uuid)',
    'forge_chemical_remove_imported(uuid, uuid, uuid)',
    'forge_chemical_container_remove_imported(uuid, uuid, uuid)'
  ]
  loop
    execute format('revoke all on function public.%s from public, anon, authenticated', v_fn);
    execute format('grant execute on function public.%s to service_role', v_fn);
  end loop;
end;
$$;
