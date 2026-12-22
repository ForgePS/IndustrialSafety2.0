-- JSA lifecycle guard: a move into 'active' now requires the old status to be 'approved'.
--
-- 20270201100000_jsa_management_module.sql gated 'active' only on validation_status = 'validated',
-- so a direct UPDATE draft -> active (with validation_status set in the same statement) skipped
-- site validation, both review signatures and the approval blockers, and the row became
-- authorized_for_field_use. forge_jsas UPDATE is granted only to service/migrator roles, so this
-- closes a defence-in-depth gap for service code and future RPCs, not an end-user path.
--
-- Every legitimate activation comes from 'approved': forge_activate_jsa_revision refuses any other
-- candidate status, and reinstating a suspended JSA goes suspended -> approved, then is
-- re-published through the same RPC. The forge.jsa_lifecycle_bypass setting is unchanged.
-- Only the 'active' branch differs from the previous definition.

create or replace function public.forge_jsas_lifecycle_guard()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_content_cols text[] := array[
    'title','description','job_title','task_name','work_area','location_id','division_id','department_id',
    'work_area_id','equipment_id','job_classification','scope','authorized_personnel_requirements',
    'training_requirements_text','emergency_procedures','stop_work_criteria','site_validation_requirements',
    'risk_matrix_id','risk_matrix_version','version','parent_jsa_id','template_id','template_code',
    'template_revision','is_template','prepared_by_personnel_id','jsa_number','organization_id'
  ];
  v_validation_cols text[] := array['site_validation_checklist','validation_evidence','validation_status','validated_by','validated_at'];
  v_blockers jsonb;
begin
  if public.forge_jsa_lifecycle_bypassed() then
    return new;
  end if;

  -- 1) Immutability of what the caller changed.
  if old.status not in ('draft', 'changes_requested') then
    if (select jsonb_object_agg(k, to_jsonb(new) -> k) from unnest(v_content_cols) k)
       is distinct from (select jsonb_object_agg(k, to_jsonb(old) -> k) from unnest(v_content_cols) k) then
      raise exception 'Revision % is % and its content is immutable. Create a new revision to make changes.', old.revision_label, old.status
        using errcode = '42501';
    end if;
  end if;

  if old.status not in ('draft', 'changes_requested', 'site_validation') and new.status = old.status then
    if (select jsonb_object_agg(k, to_jsonb(new) -> k) from unnest(v_validation_cols) k)
       is distinct from (select jsonb_object_agg(k, to_jsonb(old) -> k) from unnest(v_validation_cols) k) then
      raise exception 'Site validation is locked once the revision leaves site validation.' using errcode = '42501';
    end if;
  end if;

  if new.status is not distinct from old.status then
    return new;
  end if;

  -- 2) Status change side effects and gates.
  if new.status = 'site_validation' then
    new.review_cycle := old.review_cycle + 1;
    new.submitted_at := now();
    new.validation_status := 'in_progress';
    new.validated_by := null;
    new.validated_at := null;
  elsif new.status in ('draft', 'changes_requested') then
    new.validation_status := 'not_validated';
    new.validated_by := null;
    new.validated_at := null;
  elsif new.status = 'supervisor_review' then
    if old.status <> 'site_validation' then
      raise exception 'Supervisor review follows site validation.' using errcode = '42501';
    end if;
    if new.validation_status <> 'validated' then
      raise exception 'Site-specific validation must be recorded before supervisor review.' using errcode = '42501';
    end if;
    v_blockers := public.forge_jsa_approval_blockers(new.organization_id, new.id, 'validation_complete');
    if jsonb_array_length(v_blockers) > 0 then
      raise exception 'JSA_APPROVAL_BLOCKED: %', (select string_agg(b->>'message', ' ') from jsonb_array_elements(v_blockers) b)
        using errcode = '42501';
    end if;
  elsif new.status = 'safety_manager_review' then
    if old.status <> 'supervisor_review' then
      raise exception 'Safety manager review follows supervisor review.' using errcode = '42501';
    end if;
  elsif new.status = 'approved' then
    if old.status not in ('safety_manager_review', 'suspended') then
      raise exception 'Approval requires the safety manager review stage (current: %).', old.status using errcode = '42501';
    end if;
    if old.status = 'safety_manager_review' then
      v_blockers := public.forge_jsa_approval_blockers(new.organization_id, new.id, 'approved');
      if jsonb_array_length(v_blockers) > 0 then
        raise exception 'JSA_APPROVAL_BLOCKED: %', (select string_agg(b->>'message', ' ') from jsonb_array_elements(v_blockers) b)
          using errcode = '42501';
      end if;
    end if;
  elsif new.status = 'active' then
    if old.status <> 'approved' then
      raise exception 'Only approved revisions can become active (current: %). Publish through forge_activate_jsa_revision.', old.status
        using errcode = '42501';
    end if;
    if new.validation_status <> 'validated' then
      raise exception 'Only site-validated revisions can become active.' using errcode = '42501';
    end if;
  elsif new.status = 'suspended' then
    new.suspended_at := now();
  elsif new.status = 'superseded' then
    new.superseded_at := coalesce(new.superseded_at, now());
  end if;

  if old.status = 'suspended' and new.status <> 'suspended' then
    new.suspended_reason := null;
  end if;

  return new;
end;
$$;
