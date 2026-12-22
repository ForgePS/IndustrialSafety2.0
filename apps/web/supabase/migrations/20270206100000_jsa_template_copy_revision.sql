-- JSA templates: copying a template and revising a template work again.
--
-- 20270201100000_jsa_management_module.sql limited each lineage to one open (pre-approval) revision. A template
-- is never approved or used in the field: it stays a draft, so that rule refused every copy of a template ("Create
-- JSA from template", which clones through this function and then detaches the copy) and every template revision.
-- The rule protects an operational JSA's approved revision; it does not apply when the source is a template.
-- Only that check changes; the rest of the function is as the module defined it.

create or replace function public.forge_create_jsa_revision(
  p_organization_id uuid,
  p_source_jsa_id uuid,
  p_actor_user_id uuid,
  p_change_summary text default null,
  p_idempotency_key text default null,
  p_fail_after text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_source public.forge_jsas%rowtype;
  v_root_id uuid;
  v_next_version integer;
  v_jsa_number text;
  v_new public.forge_jsas%rowtype;
  v_existing_event_id uuid;
  v_step record;
  v_hazard record;
  v_new_step_id uuid;
  v_new_hazard_id uuid;
  v_step_map jsonb := '{}'::jsonb;
  v_hazard_map jsonb := '{}'::jsonb;
  v_activity_id bigint;
  v_audit_id bigint;
  v_revision_id uuid;
begin
  if p_organization_id is null or p_source_jsa_id is null or p_actor_user_id is null then
    return jsonb_build_object('ok', false, 'error', 'organization_id, source_jsa_id, and actor_user_id are required.');
  end if;

  select * into v_source from public.forge_jsas
  where organization_id = p_organization_id and id = p_source_jsa_id;
  if not found then
    return jsonb_build_object('ok', false, 'error', 'Source JSA not found.');
  end if;

  v_root_id := public.forge_jsa_lineage_root_id(p_source_jsa_id);

  perform 1 from public.forge_jsas where organization_id = p_organization_id and id = v_root_id for update;

  if p_idempotency_key is not null and length(trim(p_idempotency_key)) > 0 then
    select (metadata->>'revision_jsa_id')::uuid into v_existing_event_id
    from public.forge_jsa_activity
    where organization_id = p_organization_id and jsa_id = v_root_id
      and activity_type = 'revision_created' and metadata->>'idempotency_key' = p_idempotency_key
    order by created_at desc limit 1;
    if v_existing_event_id is not null then
      select * into v_new from public.forge_jsas where organization_id = p_organization_id and id = v_existing_event_id;
      if found then
        return jsonb_build_object('ok', true, 'duplicate', true, 'jsa_id', v_new.id, 'version', v_new.version,
          'status', v_new.status, 'root_jsa_id', v_root_id, 'jsa_number', v_new.jsa_number);
      end if;
    end if;
  end if;

  -- Only one open (pre-approval) revision per lineage of an operational JSA. Templates stay drafts and are never
  -- approved, so the rule does not apply to them.
  if not coalesce(v_source.is_template, false) and exists (
    select 1 from public.forge_jsas j
    where j.organization_id = p_organization_id
      and (j.id = v_root_id or j.parent_jsa_id = v_root_id)
      and j.status in ('draft','site_validation','supervisor_review','safety_manager_review','changes_requested','in_review')
      and j.archived_at is null
  ) then
    return jsonb_build_object('ok', false, 'error', 'This JSA already has a revision in progress. Finish or archive it first.');
  end if;

  select coalesce(max(j.version), 0) + 1 into v_next_version
  from public.forge_jsas j
  where j.organization_id = p_organization_id and (j.id = v_root_id or j.parent_jsa_id = v_root_id);

  v_jsa_number := public.next_forge_jsa_number(p_organization_id);

  insert into public.forge_jsas (
    organization_id, jsa_number, title, description, job_title, task_name, work_area,
    location_id, division_id, department_id, work_area_id, equipment_id, prepared_by_personnel_id,
    supervisor_personnel_id, owner_user_id, effective_at, review_due_at, review_frequency_days,
    status, version, parent_jsa_id, is_template, risk_matrix_id, risk_matrix_version,
    template_id, template_code, template_revision, source_type, job_classification, scope,
    authorized_personnel_requirements, training_requirements_text, emergency_procedures,
    stop_work_criteria, site_validation_requirements, created_by, updated_by
  ) values (
    p_organization_id, v_jsa_number, v_source.title, v_source.description, v_source.job_title,
    v_source.task_name, v_source.work_area, v_source.location_id, v_source.division_id,
    v_source.department_id, v_source.work_area_id, v_source.equipment_id, v_source.prepared_by_personnel_id,
    v_source.supervisor_personnel_id, v_source.owner_user_id, null, v_source.review_due_at, v_source.review_frequency_days,
    'draft', v_next_version, v_root_id, false, v_source.risk_matrix_id, v_source.risk_matrix_version,
    v_source.template_id, v_source.template_code, v_source.template_revision, 'revision', v_source.job_classification, v_source.scope,
    v_source.authorized_personnel_requirements, v_source.training_requirements_text, v_source.emergency_procedures,
    v_source.stop_work_criteria, v_source.site_validation_requirements, p_actor_user_id, p_actor_user_id
  )
  returning * into v_new;

  if p_fail_after = 'after_jsa_insert' then
    raise exception 'NX02R_FORCED_FAILURE_AFTER_JSA_INSERT';
  end if;

  for v_step in
    select * from public.forge_jsa_steps where organization_id = p_organization_id and jsa_id = p_source_jsa_id
    order by sort_order, step_number
  loop
    insert into public.forge_jsa_steps (organization_id, jsa_id, step_number, title, description, sort_order, created_by)
    values (p_organization_id, v_new.id, v_step.step_number, v_step.title, v_step.description, v_step.sort_order, p_actor_user_id)
    returning id into v_new_step_id;
    v_step_map := v_step_map || jsonb_build_object(v_step.id::text, v_new_step_id::text);
  end loop;

  if p_fail_after = 'after_steps' then
    raise exception 'NX02R_FORCED_FAILURE_AFTER_STEPS';
  end if;

  for v_hazard in
    select * from public.forge_jsa_hazards where organization_id = p_organization_id and jsa_id = p_source_jsa_id
    order by sort_order, created_at
  loop
    v_new_step_id := nullif(v_step_map->>v_hazard.step_id::text, '')::uuid;
    if v_new_step_id is null then
      continue;
    end if;
    insert into public.forge_jsa_hazards (
      organization_id, jsa_id, step_id, hazard_description, category_key, potential_consequence,
      likelihood_key, severity_key, residual_likelihood_key, residual_severity_key,
      sort_order, created_by, assessed_by
    ) values (
      p_organization_id, v_new.id, v_new_step_id, v_hazard.hazard_description, v_hazard.category_key, v_hazard.potential_consequence,
      v_hazard.likelihood_key, v_hazard.severity_key, v_hazard.residual_likelihood_key, v_hazard.residual_severity_key,
      v_hazard.sort_order, p_actor_user_id, p_actor_user_id
    )
    returning id into v_new_hazard_id;
    v_hazard_map := v_hazard_map || jsonb_build_object(v_hazard.id::text, v_new_hazard_id::text);
  end loop;

  if p_fail_after = 'after_hazards' then
    raise exception 'NX02R_FORCED_FAILURE_AFTER_HAZARDS';
  end if;

  insert into public.forge_jsa_controls (
    organization_id, jsa_id, hazard_id, control_type, title, description, sort_order, created_by,
    responsible_role, mandatory, verification_required, verification_method, control_status
  )
  select p_organization_id, v_new.id, nullif(v_hazard_map->>c.hazard_id::text, '')::uuid,
         c.control_type, c.title, c.description, c.sort_order, p_actor_user_id,
         c.responsible_role, c.mandatory, c.verification_required, c.verification_method, 'proposed'
  from public.forge_jsa_controls c
  where c.organization_id = p_organization_id and c.jsa_id = p_source_jsa_id
    and nullif(v_hazard_map->>c.hazard_id::text, '') is not null;

  if p_fail_after = 'after_controls' then
    raise exception 'NX02R_FORCED_FAILURE_AFTER_CONTROLS';
  end if;

  insert into public.forge_jsa_ppe_items (organization_id, jsa_id, label, required, sort_order, created_by, ppe_type_key, conditional_requirement, inspection_requirements)
  select p_organization_id, v_new.id, p.label, p.required, p.sort_order, p_actor_user_id, p.ppe_type_key, p.conditional_requirement, p.inspection_requirements
  from public.forge_jsa_ppe_items p
  where p.organization_id = p_organization_id and p.jsa_id = p_source_jsa_id;

  insert into public.forge_jsa_training_requirements (organization_id, jsa_id, training_course_id, required, created_by)
  select p_organization_id, v_new.id, t.training_course_id, t.required, p_actor_user_id
  from public.forge_jsa_training_requirements t
  where t.organization_id = p_organization_id and t.jsa_id = p_source_jsa_id;

  insert into public.forge_jsa_permit_requirements (organization_id, jsa_id, permit_type_key, required, conditional_requirement, verification_requirements, sort_order, created_by)
  select p_organization_id, v_new.id, r.permit_type_key, r.required, r.conditional_requirement, r.verification_requirements, r.sort_order, p_actor_user_id
  from public.forge_jsa_permit_requirements r
  where r.organization_id = p_organization_id and r.jsa_id = p_source_jsa_id;

  insert into public.forge_jsa_regulatory_references (
    organization_id, jsa_id, library_id, regulatory_authority, standard_number, section_number, edition,
    applicability, facility_scope, description, source_url, verified_date, sort_order, created_by
  )
  select p_organization_id, v_new.id, r.library_id, r.regulatory_authority, r.standard_number, r.section_number, r.edition,
         r.applicability, r.facility_scope, r.description, r.source_url, r.verified_date, r.sort_order, p_actor_user_id
  from public.forge_jsa_regulatory_references r
  where r.organization_id = p_organization_id and r.jsa_id = p_source_jsa_id;

  insert into public.forge_jsa_revisions (organization_id, jsa_id, version_jsa_id, version, change_summary, created_by)
  values (p_organization_id, v_root_id, v_new.id, v_next_version, nullif(trim(coalesce(p_change_summary, '')), ''), p_actor_user_id)
  returning id into v_revision_id;

  if p_fail_after = 'after_lineage' then
    raise exception 'NX02R_FORCED_FAILURE_AFTER_LINEAGE';
  end if;

  insert into public.forge_jsa_activity (organization_id, jsa_id, activity_type, message, actor_user_id, metadata)
  values (p_organization_id, v_new.id, 'revision_created',
    'Revision ' || v_new.revision_label || ' created as draft from ' || v_source.jsa_number || '.',
    p_actor_user_id,
    jsonb_build_object('source_jsa_id', p_source_jsa_id, 'root_jsa_id', v_root_id, 'version', v_next_version,
      'revision_jsa_id', v_new.id, 'idempotency_key', p_idempotency_key,
      'change_summary', nullif(trim(coalesce(p_change_summary, '')), '')))
  returning id into v_activity_id;

  insert into public.forge_jsa_activity (organization_id, jsa_id, activity_type, message, actor_user_id, metadata)
  values (p_organization_id, v_root_id, 'revision_created',
    'Revision ' || v_new.revision_label || ' registered on lineage.', p_actor_user_id,
    jsonb_build_object('source_jsa_id', p_source_jsa_id, 'root_jsa_id', v_root_id, 'version', v_next_version,
      'revision_jsa_id', v_new.id, 'idempotency_key', p_idempotency_key));

  insert into public.forge_creator_audit_log (actor_user_id, organization_id, action, entity_type, entity_id, before_value, after_value)
  values (p_actor_user_id, p_organization_id, 'jsa.revision_created', 'jsa', v_new.id,
    jsonb_build_object('source_jsa_id', p_source_jsa_id, 'source_version', v_source.version),
    jsonb_build_object('version', v_next_version, 'status', 'draft', 'root_jsa_id', v_root_id))
  returning id into v_audit_id;

  return jsonb_build_object('ok', true, 'jsa_id', v_new.id, 'version', v_next_version, 'status', v_new.status,
    'root_jsa_id', v_root_id, 'jsa_number', v_new.jsa_number, 'revision_id', v_revision_id,
    'activity_id', v_activity_id, 'audit_id', v_audit_id, 'row_version', v_new.row_version);
end;
$$;

revoke all on function public.forge_create_jsa_revision(uuid, uuid, uuid, text, text, text) from public;
grant execute on function public.forge_create_jsa_revision(uuid, uuid, uuid, text, text, text) to service_role;
