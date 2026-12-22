-- Port slice 35c (1.0 data copy): JSAs join the 1.0 -> 2.0 copy (scripts/legacy-migration, module jsas). Each 1.0 JSA
-- becomes a 2.0 draft with its steps, hazards, controls and PPE, to go through 2.0's review and approval before field
-- use; crew sign-offs are kept on the draft as a record. forge_legacy_module_cutover accepts the module.

-- Added to the modules the check already allows (as 20270170100000_s35a_inspections_1x_copy does), so a module another
-- migration added isn't dropped.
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
      select unnest(array['structure', 'users', 'personnel', 'incidents', 'osha', 'corrective_actions', 'forms', 'supplies', 'training', 'equipment', 'loto', 'scan', 'discipline', 'sanitation', 'calendar', 'workers_comp', 'inspections', 'observations', 'jsas'])
    ) m
    order by module
  ) into v_modules;

  execute format('alter table %s drop constraint if exists forge_legacy_module_cutover_module_check', v_table);
  execute format('alter table %s add constraint forge_legacy_module_cutover_module_check check (module = any (%L::text[]))', v_table, v_modules);
end;
$$;
