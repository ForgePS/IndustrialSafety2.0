-- Divisions in the Import Center: a new import type that writes public.divisions. Rolling back removes a created
-- division only when nothing points at it, so the dependents check now knows the table too.
-- The check also finds its tables by the schema they are really in: on AWS that is forge2, where the earlier version
-- looked in "public", found nothing, and let a rollback delete records that were in use.

-- The import types the app has adapters for. Keep in step with IMPORT_TYPES in src/lib/forgeImportRules.ts.
create or replace function public.forge_import_type_valid(p_type text)
returns boolean
language sql
immutable
as $$
  select p_type in ('personnel','locations','divisions','departments','positions','training_completions','vehicles','chemicals','chemical_containers',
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
  -- A plain table reference, so the portability translator points it at the right schema.
  v_schema oid := (select relnamespace from pg_class where oid = 'public.divisions'::regclass);
  v_count bigint;
  v_out jsonb := '[]'::jsonb;
begin
  if p_table not in ('locations','divisions','forge_departments','forge_positions','forge_personnel','forge_training_completions','forge_fleet_vehicles','forge_chemicals','forge_chemical_containers',
    'forge_warehouse_racks','forge_warehouse_docks','forge_supply_items','forge_supply_movements') then
    raise exception 'Unknown import target.' using errcode = '22023';
  end if;
  for v_fk in
    select c.conrelid::regclass::text as tbl, a.attname as col
    from pg_constraint c
    join pg_attribute a on a.attrelid = c.conrelid and a.attnum = c.conkey[1]
    where c.contype = 'f' and c.confrelid = (select t.oid from pg_class t where t.relname = p_table and t.relnamespace = v_schema) and cardinality(c.conkey) = 1
      and c.connamespace = v_schema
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
