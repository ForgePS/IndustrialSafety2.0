-- Port slice 30 (1.0 data copy): sanitation joins the 1.0 -> 2.0 copy (scripts/legacy-migration, module sanitation).
--
--   * forge_legacy_module_cutover accepts the module.
--   * Photos copied from 1.0 are record evidence on the sanitation record (forge_record_evidence, resource types
--     sanitation_inspection, _finding, _dust, _task, _spill, _pest_check, _sample, _concern), where 1.0 stored them.
--     The record lists each as 1x:<evidence id>; 2.0's photo link opens one only for someone who may see the record
--     the evidence is on (forgeSanitation.ts photoLocation). So that a copied record still open in 2.0 (an inspection in
--     progress, a cleaning task) can be saved with them, the two photo checks accept 1x:<uuid> as well as uploads.

-- Added to the modules the check already allows (as 20270105100000_legacy_loto_migration does), so a module another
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
      select unnest(array['structure', 'users', 'personnel', 'incidents', 'osha', 'corrective_actions', 'forms', 'supplies', 'training', 'equipment', 'scan', 'discipline', 'sanitation'])
    ) m
    order by module
  ) into v_modules;

  execute format('alter table %s drop constraint if exists forge_legacy_module_cutover_module_check', v_table);
  execute format('alter table %s add constraint forge_legacy_module_cutover_module_check check (module = any (%L::text[]))', v_table, v_modules);
end;
$$;

create or replace function public.forge_sanitation_clean_responses(p_inspection public.forge_sanitation_inspections, p_responses jsonb)
returns jsonb
language plpgsql
immutable
as $$
declare
  v_ids text[];
  v_key text;
  v_value jsonb;
  v_out jsonb := '{}'::jsonb;
  v_answer text;
  v_entry jsonb;
  v_photo text;
  v_prefix text := p_inspection.organization_id || '/inspections/' || p_inspection.id || '/';
begin
  if p_responses is null then
    return '{}'::jsonb;
  end if;
  if jsonb_typeof(p_responses) <> 'object' then
    raise exception 'The answers could not be read.' using errcode = '22023';
  end if;
  select array_agg(q->>'id') into v_ids
  from jsonb_array_elements(p_inspection.sections) s, jsonb_array_elements(s->'questions') q;

  for v_key, v_value in select key, value from jsonb_each(p_responses) loop
    if not (v_key = any (coalesce(v_ids, '{}'))) then
      raise exception 'An answer was sent for a question that is not on this checklist.' using errcode = '22023';
    end if;
    if jsonb_typeof(v_value) <> 'object' then
      raise exception 'The answers could not be read.' using errcode = '22023';
    end if;
    v_answer := lower(coalesce(v_value->>'answer', ''));
    if v_answer not in ('pass', 'fail', 'na', '') then
      raise exception 'Answers are pass, fail or N/A.' using errcode = '22023';
    end if;
    if char_length(coalesce(v_value->>'notes', '')) > 2000 then
      raise exception 'Notes can be up to 2,000 characters.' using errcode = '22023';
    end if;
    v_entry := jsonb_build_object('answer', v_answer, 'notes', coalesce(v_value->>'notes', ''));
    if v_value ? 'photos' then
      if jsonb_typeof(v_value->'photos') <> 'array' or jsonb_array_length(v_value->'photos') > 10 then
        raise exception 'Each question can have up to 10 photos.' using errcode = '22023';
      end if;
      for v_photo in select jsonb_array_elements_text(v_value->'photos') loop
        if (left(v_photo, char_length(v_prefix)) <> v_prefix or v_photo like '%..%') and v_photo !~ '^1x:[0-9a-f-]{36}$' then
          raise exception 'A photo does not belong to this inspection.' using errcode = '22023';
        end if;
      end loop;
      v_entry := v_entry || jsonb_build_object('photos', v_value->'photos');
    end if;
    v_out := v_out || jsonb_build_object(v_key, v_entry);
  end loop;
  return v_out;
end;
$$;

create or replace function public.forge_sanitation_photo_paths(p_photos jsonb, p_prefix text)
returns text[]
language plpgsql
immutable
as $$
declare
  v text[] := '{}';
  p text;
begin
  if p_photos is null or jsonb_typeof(p_photos) <> 'array' then
    return v;
  end if;
  for p in select value from jsonb_array_elements_text(p_photos) loop
    if (p not like p_prefix || '%' or p like '%..%') and p !~ '^1x:[0-9a-f-]{36}$' then
      raise exception 'A photo isn''t one of this record''s uploads.' using errcode = '22023';
    end if;
    v := v || p;
  end loop;
  if cardinality(v) > 10 then
    raise exception 'Up to 10 photos.' using errcode = '22023';
  end if;
  return v;
end;
$$;

revoke all on function public.forge_sanitation_clean_responses(public.forge_sanitation_inspections, jsonb) from public, anon, authenticated;
grant execute on function public.forge_sanitation_clean_responses(public.forge_sanitation_inspections, jsonb) to service_role;
revoke all on function public.forge_sanitation_photo_paths(jsonb, text) from public, anon, authenticated;
grant execute on function public.forge_sanitation_photo_paths(jsonb, text) to service_role;
