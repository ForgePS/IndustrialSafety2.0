-- Port slice 34 (1.0 data copy): workers' comp joins the 1.0 -> 2.0 copy (scripts/legacy-migration, module
-- workers_comp): carriers, cases, work status, restrictions, medical visits, weekly notes and signed forms.
-- forge_legacy_module_cutover accepts the module.

-- Added to the modules the check already allows (as 20270112100000_s31c_calendar_1x_copy does), so a module another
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
      select unnest(array['structure', 'users', 'personnel', 'incidents', 'osha', 'corrective_actions', 'forms', 'supplies', 'training', 'equipment', 'loto', 'scan', 'discipline', 'sanitation', 'calendar', 'workers_comp'])
    ) m
    order by module
  ) into v_modules;

  execute format('alter table %s drop constraint if exists forge_legacy_module_cutover_module_check', v_table);
  execute format('alter table %s add constraint forge_legacy_module_cutover_module_check check (module = any (%L::text[]))', v_table, v_modules);
end;
$$;

-- A case archived in 1.0 is copied archived with everything on it, and a later run can add a form that waited for its
-- PDF. Archived cases still refuse new work in the app: only the copy, in its own transaction, sets
-- forge.workers_comp_workflow. The rest of both guards is unchanged.
create or replace function public.forge_guard_wc_child()
returns trigger
language plpgsql
set search_path = public
as $$
declare
  v_case public.forge_wc_cases;
begin
  select * into v_case from public.forge_wc_cases where id = new.case_id;

  if v_case.id is null or v_case.organization_id <> new.organization_id then
    raise exception 'Workers'' comp case does not belong to this organization.' using errcode = '23503';
  end if;

  if v_case.status = 'archived' and coalesce(current_setting('forge.workers_comp_workflow', true), '') <> 'on' then
    raise exception 'Archived workers'' comp cases cannot be changed.' using errcode = '23514';
  end if;

  -- Nested so the start_date reference is only evaluated on the table that has the column.
  if tg_table_name = 'forge_wc_work_status_periods' then
    if (to_jsonb(new) ->> 'start_date')::date < v_case.injury_date then
      raise exception 'Work status periods cannot start before the injury date.' using errcode = '23514';
    end if;
  end if;

  new.updated_at := now();
  return new;
end;
$$;

create or replace function public.forge_wc_case_form_guard()
returns trigger
language plpgsql
set search_path = public
as $$
declare
  v_template public.forge_wc_form_templates%rowtype;
  v_case_status text;
begin
  if tg_op = 'DELETE' then
    -- Signed and voided forms are records. Only drafts may be deleted, unless the whole case or organization
    -- is being deleted (cascades can reach forms before or after their case).
    if old.status <> 'draft'
       and exists (select 1 from public.forge_wc_cases where id = old.case_id)
       and exists (select 1 from public.organizations where id = old.organization_id) then
      raise exception 'Signed or voided forms cannot be deleted. Void the form instead.' using errcode = '42501';
    end if;

    return old;
  end if;

  if tg_op = 'INSERT' then
    perform public.forge_assert_same_org('public.forge_wc_cases'::regclass, new.case_id, new.organization_id, 'Workers'' comp case');

    select * into v_template from public.forge_wc_form_templates where id = new.template_id;

    if not found or v_template.organization_id <> new.organization_id then
      raise exception 'Form template not found for this organization.' using errcode = '23503';
    end if;

    if v_template.form_key <> new.form_key then
      raise exception 'The form does not match its template.' using errcode = '23514';
    end if;

    if not v_template.is_active then
      raise exception 'This form template has been replaced. Start the form again.' using errcode = '23514';
    end if;

    select status into v_case_status from public.forge_wc_cases where id = new.case_id;

    if v_case_status = 'archived' and coalesce(current_setting('forge.workers_comp_workflow', true), '') <> 'on' then
      raise exception 'Archived cases cannot take new forms.' using errcode = '23514';
    end if;

    if new.status <> 'draft' or new.signed_at is not null or new.voided_at is not null then
      raise exception 'New forms start as drafts.' using errcode = '23514';
    end if;

    new.row_version := 1;

    return new;
  end if;

  -- UPDATE
  if new.organization_id <> old.organization_id or new.case_id <> old.case_id or new.template_id <> old.template_id
     or new.form_key <> old.form_key or new.created_by is distinct from old.created_by or new.created_at <> old.created_at then
    raise exception 'A form cannot move to another case or template.' using errcode = '42501';
  end if;

  if old.status = 'voided' then
    raise exception 'Voided forms cannot be changed.' using errcode = '42501';
  end if;

  if old.status = 'signed' then
    -- The only change a signed form allows is being voided.
    if new.status <> 'voided'
       or new.field_data <> old.field_data
       or new.signature_path is distinct from old.signature_path
       or new.signer_name is distinct from old.signer_name
       or new.signer_relationship is distinct from old.signer_relationship
       or new.signed_at is distinct from old.signed_at
       or new.signed_by is distinct from old.signed_by then
      raise exception 'Signed forms cannot be changed. Void the form and start a new one.' using errcode = '42501';
    end if;
  end if;

  if old.status = 'draft' and new.status = 'signed' and (new.signature_path is null or new.signer_name is null) then
    raise exception 'A signature and the signer''s name are required to sign.' using errcode = '23514';
  end if;

  new.updated_at := now();
  new.row_version := old.row_version + 1;

  return new;
end;
$$;

-- 1.0's signature pad saved some signatures as JPEG; they are kept as signed.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('forge-wc-forms', 'forge-wc-forms', false, 5242880, array['application/pdf', 'image/png', 'image/jpeg'])
on conflict (id) do update set allowed_mime_types = excluded.allowed_mime_types;
