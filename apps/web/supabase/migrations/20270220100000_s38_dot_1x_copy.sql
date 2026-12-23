-- Port slice 38: 1.0's driver qualification files (DQFs) and other DOT records, copied by the dot module of
-- scripts/legacy-migration/migrate-tenant.cjs.
--
-- 1.0 used one stored file in several places: a driver's license photo is on their DQF, their company-driver entry and
-- their profile. A file 2.0 reads where 1.0 stored it (forge-1x-documents) can therefore be on more than one DOT parent,
-- once in each slot. A file uploaded to 2.0 (forge-dot) still belongs to exactly one.
alter table public.forge_dot_files drop constraint if exists forge_dot_files_storage_path_key;

create unique index if not exists forge_dot_files_uploaded_path
  on public.forge_dot_files (storage_path) where storage_bucket = 'forge-dot';

create unique index if not exists forge_dot_files_1x_path
  on public.forge_dot_files (storage_path, slot, coalesce(driver_file_id, company_driver_id, record_id)) where storage_bucket = 'forge-1x-documents';

create or replace function public.forge_dot_files_guard()
returns trigger
language plpgsql
set search_path = public
as $$
declare
  v_count integer;
begin
  if tg_op = 'UPDATE' then
    if new.storage_path <> old.storage_path
       or new.storage_bucket <> old.storage_bucket
       or new.driver_file_id is distinct from old.driver_file_id
       or new.company_driver_id is distinct from old.company_driver_id
       or new.record_id is distinct from old.record_id
       or new.slot <> old.slot then
      raise exception 'An uploaded DOT file cannot move.' using errcode = '23514';
    end if;

    if old.removed_at is not null and new.removed_at is null then
      raise exception 'A removed DOT file cannot be restored.' using errcode = '23514';
    end if;

    return new;
  end if;

  if new.driver_file_id is not null then
    if not exists (select 1 from public.forge_dot_driver_files where id = new.driver_file_id and organization_id = new.organization_id) then
      raise exception 'DQF does not belong to this organization.' using errcode = '23503';
    end if;

    if new.slot not in (
      'license','medical_certificate','mvr','diabetic_eye_exam',
      'application','employment_eligibility_i9','previous_employer_request','previous_employer_safety','road_test',
      'mvr_consent','cdl_affidavit_ar','cdl_affidavit_ms','mer_form','registry_verification',
      'pre_employment_drug_consent','pre_employment_drug_completed','clearinghouse_consent','clearinghouse_completed',
      'drug_alcohol_consent','previous_da_statement','da_records_request','da_certified_receipt','drug_alcohol_log',
      'refusal_to_test','reasonable_suspicion','actual_knowledge','on_duty_hours','dqf_review'
    ) then
      raise exception 'Unknown DQF upload slot.' using errcode = '23514';
    end if;
  elsif new.company_driver_id is not null then
    perform public.forge_assert_same_org('public.forge_dot_company_drivers', new.company_driver_id, new.organization_id, 'Company driver');
  else
    perform public.forge_assert_same_org('public.forge_dot_records', new.record_id, new.organization_id, 'DOT record');
  end if;

  -- The limit is on what people upload to 2.0. 1.0 had none, so files read where 1.0 stored them don't count.
  if new.storage_bucket <> 'forge-dot' then
    return new;
  end if;

  select count(*) into v_count
  from public.forge_dot_files f
  where f.removed_at is null
    and f.storage_bucket = 'forge-dot'
    and f.slot = new.slot
    and f.driver_file_id is not distinct from new.driver_file_id
    and f.company_driver_id is not distinct from new.company_driver_id
    and f.record_id is not distinct from new.record_id;

  if v_count >= 10 then
    raise exception 'At most 10 files per document. Remove an old copy first.' using errcode = '23514';
  end if;

  return new;
end;
$$;
-- The cutover check accepts the module, keeping the ones it already allows (as 20270207100000_s32e_print_1x_copy does).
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
      select 'dot'
    ) m
    order by module
  ) into v_modules;

  execute format('alter table %s drop constraint if exists forge_legacy_module_cutover_module_check', v_table);
  execute format('alter table %s add constraint forge_legacy_module_cutover_module_check check (module = any (%L::text[]))', v_table, v_modules);
end;
$$;
