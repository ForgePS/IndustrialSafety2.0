-- Port slice 32e (1.0 data copy): Labels & Printing joins the 1.0 -> 2.0 copy (scripts/legacy-migration, module printing).
--
--   * forge_legacy_module_cutover accepts the module.
--   * A print job copied from 1.0 keeps its label where 1.0 stored it: legacy_artifact_key is 1.0's object key in 1.0's
--     document storage (forge-1x-documents), which 2.0 reads and never writes. The job's label page and reprint read it
--     there when the job has no label of 2.0's own (forge_print_job_artifacts). Published and archived label template
--     versions are copied as they were with forge.label_copy (20270120100000_s32a_label_templates).

-- Added to the modules the check already allows (as 20270109100000_s30e_sanitation_1x_copy does), so a module another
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
      select unnest(array['structure', 'users', 'personnel', 'incidents', 'osha', 'corrective_actions', 'forms', 'supplies', 'training', 'equipment', 'loto', 'scan', 'discipline', 'sanitation', 'printing'])
    ) m
    order by module
  ) into v_modules;

  execute format('alter table %s drop constraint if exists forge_legacy_module_cutover_module_check', v_table);
  execute format('alter table %s add constraint forge_legacy_module_cutover_module_check check (module = any (%L::text[]))', v_table, v_modules);
end;
$$;

alter table public.forge_print_jobs
  add column if not exists legacy_artifact_key text check (legacy_artifact_key is null or length(legacy_artifact_key) between 1 and 1024);

comment on column public.forge_print_jobs.legacy_artifact_key is
  'Port slice 32e: for a job copied from 1.0, the object key of the label 1.0 rendered, in 1.0''s document storage.';
