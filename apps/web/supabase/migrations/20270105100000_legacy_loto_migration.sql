-- Consolidation phase 4: 1.0's LOTO procedures (industrial_loto_procedures, with their energy sources, isolation points
-- and steps), copied to 2.0's LOTO procedures by scripts/legacy-migration/migrate-tenant.cjs (docs/DATA_MIGRATION_1X.md).
-- LOTO joins the modules forge_legacy_module_cutover can switch.
--
-- Other modules join that list in their own migrations, so this one adds 'loto' to whatever the list already holds
-- instead of writing the list out again (which would drop a module added by a migration it doesn't know about).

do $$
declare
  v_table regclass := to_regclass('forge_legacy_module_cutover');
  v_modules text[];
begin
  select array(
    select distinct module
    from (
      -- Each quoted value in the check: 'scan' in an `in (...)` list, or '{scan,loto}' in an `any (...)` array.
      select unnest(string_to_array(btrim(q[1], '{}'), ',')) as module
      from pg_constraint c, regexp_matches(pg_get_constraintdef(c.oid), '''([^'']*)''', 'g') q
      where c.conrelid = v_table and c.conname = 'forge_legacy_module_cutover_module_check'
      union all
      select unnest(array['structure', 'users', 'personnel', 'incidents', 'osha', 'corrective_actions', 'forms', 'supplies', 'training', 'equipment', 'scan', 'loto'])
    ) m
    order by module
  ) into v_modules;

  execute format('alter table %s drop constraint if exists forge_legacy_module_cutover_module_check', v_table);
  execute format('alter table %s add constraint forge_legacy_module_cutover_module_check check (module = any (%L::text[]))', v_table, v_modules);
end;
$$;
