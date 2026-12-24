-- Port slice 45: 1.0's other eleven record modules join its forklift, crane and machine safety records (slice 44), kept to
-- read on their own module's "Records from 1.0" page.

alter table public.forge_legacy_records drop constraint if exists forge_legacy_records_module_check;
alter table public.forge_legacy_records add constraint forge_legacy_records_module_check check (module in (
  'forklifts', 'cranes', 'machines', 'hot_work', 'confined_space', 'heights', 'electrical', 'chemicals', 'warehouse',
  'manufacturing', 'contractors', 'process_safety', 'environmental', 'emergency_response'
));

-- Added to the modules the check already allows, so a module another migration added isn't dropped.
do $$
declare
  v_table regclass := to_regclass('forge_legacy_module_cutover');
  v_modules text[];
begin
  select array(
    select distinct module
    from (
      select unnest(string_to_array(btrim(q[1], '{}'), ',')) as module
      from pg_constraint c, regexp_matches(pg_get_constraintdef(c.oid), '''([^'']*)''', 'g') q
      where c.conrelid = v_table and c.conname = 'forge_legacy_module_cutover_module_check'
      union all
      select unnest(array['hot_work', 'confined_space', 'heights', 'electrical', 'chemicals', 'warehouse', 'manufacturing', 'contractors', 'process_safety', 'environmental', 'emergency_response'])
    ) m
    order by module
  ) into v_modules;

  execute format('alter table %s drop constraint if exists forge_legacy_module_cutover_module_check', v_table);
  execute format('alter table %s add constraint forge_legacy_module_cutover_module_check check (module = any (%L::text[]))', v_table, v_modules);
end;
$$;
