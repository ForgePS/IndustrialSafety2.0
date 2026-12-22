-- =============================================================================
-- JSA lifecycle guard hardening (follow-up to 20270201100000_jsa_management_module.sql)
--
-- The module's lifecycle guard gated only moves INTO supervisor_review, safety_manager_review,
-- approved (from safety_manager_review) and active. Direct writes could still walk a draft to field
-- use: set validation_status = 'validated', then status suspended -> approved -> active. And the bare
-- workflow RPC (forge_perform_jsa_version_transition) could move a revision between review stages
-- without a signed decision. This migration closes both at the database:
--
--   1. A status change must be an active jsa.lifecycle workflow transition (from -> to).
--   2. Transitions whose rule_config.signature is true run only inside
--      forge_jsa_record_review_decision (the signed review decision).
--   3. validation_status / validated_by / validated_at change only through that decision, or as a
--      side effect of a status change made by forge_jsas_lifecycle_guard; nothing else may mark a
--      revision 'validated'.
--   4. forge_jsa_approvals rows are inserted only by that decision.
--
-- The decision marks its own transaction with the transaction-local setting
-- forge.jsa_review_decision = <jsa id>. forge.jsa_lifecycle_bypass (seed scripts) still skips
-- every gate. Idempotent.
-- =============================================================================

create or replace function public.forge_jsa_review_decision_active(p_jsa_id uuid)
returns boolean
language sql
stable
set search_path = public
as $$
  select coalesce(current_setting('forge.jsa_review_decision', true), '') = p_jsa_id::text
$$;

revoke all on function public.forge_jsa_review_decision_active(uuid) from public;
grant execute on function public.forge_jsa_review_decision_active(uuid) to service_role;

create or replace function public.forge_jsas_workflow_guard()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_known boolean;
  v_signed_only boolean;
begin
  if public.forge_jsa_lifecycle_bypassed() then
    return new;
  end if;

  if new.status is distinct from old.status then
    select count(*) > 0, coalesce(bool_and(coalesce((t.rule_config->>'signature')::boolean, false)), false)
    into v_known, v_signed_only
    from public.forge_workflow_transitions t
    join public.forge_workflow_definitions d on d.id = t.workflow_definition_id
    where d.workflow_key = 'jsa.lifecycle'
      and d.is_active
      and (d.organization_id is null or d.organization_id = new.organization_id)
      and t.is_active
      and t.from_state_key = old.status
      and t.to_state_key = new.status;

    if not v_known then
      raise exception 'JSA status cannot change from % to %: not a JSA workflow transition.', old.status, new.status
        using errcode = '42501';
    end if;

    if v_signed_only and not public.forge_jsa_review_decision_active(new.id) then
      raise exception 'Moving a JSA from % to % is a signed review decision; record it with forge_jsa_record_review_decision.', old.status, new.status
        using errcode = '42501';
    end if;
  end if;

  -- Site validation sign-off belongs to the signed decision. Status changes may reset it (the
  -- lifecycle guard does), but nothing outside the decision may mark a revision validated.
  if (new.validation_status = 'validated' and old.validation_status is distinct from 'validated')
     or (new.status is not distinct from old.status
         and (new.validation_status is distinct from old.validation_status
              or new.validated_by is distinct from old.validated_by
              or new.validated_at is distinct from old.validated_at)) then
    if not public.forge_jsa_review_decision_active(new.id) then
      raise exception 'Site validation is recorded only through the signed site validation decision.'
        using errcode = '42501';
    end if;
  end if;

  return new;
end;
$$;

-- Fires after forge_jsas_lifecycle_guard (BEFORE triggers run in name order), so its side effects
-- and its more specific gate messages come first.
drop trigger if exists forge_jsas_lifecycle_guard_workflow on public.forge_jsas;
create trigger forge_jsas_lifecycle_guard_workflow
  before update on public.forge_jsas
  for each row execute function public.forge_jsas_workflow_guard();

create or replace function public.forge_jsa_approvals_decision_only()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if public.forge_jsa_lifecycle_bypassed() or public.forge_jsa_review_decision_active(new.jsa_id) then
    return new;
  end if;
  raise exception 'JSA approvals carry a signature and are recorded only through forge_jsa_record_review_decision.'
    using errcode = '42501';
end;
$$;

drop trigger if exists forge_jsa_approvals_decision_only on public.forge_jsa_approvals;
create trigger forge_jsa_approvals_decision_only
  before insert on public.forge_jsa_approvals
  for each row execute function public.forge_jsa_approvals_decision_only();

-- The signed review decision, unchanged except that it marks its transaction (two set_config calls).
create or replace function public.forge_jsa_record_review_decision(
  p_organization_id uuid,
  p_jsa_id uuid,
  p_actor_user_id uuid,
  p_stage text,
  p_decision text,
  p_comments text,
  p_signature_method text,
  p_signature_name text,
  p_signature_data text,
  p_signature_reference text,
  p_expected_row_version bigint
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_jsa public.forge_jsas%rowtype;
  v_settings public.forge_jsa_settings%rowtype;
  v_to_status text;
  v_transition text;
  v_approval_id uuid;
  v_result jsonb;
  v_signed boolean;
begin
  select * into v_jsa from public.forge_jsas
  where organization_id = p_organization_id and id = p_jsa_id
  for update;

  if not found then
    return jsonb_build_object('ok', false, 'error', 'JSA not found.');
  end if;

  if p_expected_row_version is not null and v_jsa.row_version is distinct from p_expected_row_version then
    return jsonb_build_object('ok', false, 'conflict', true, 'error', 'This JSA changed after you opened it. Refresh before continuing.');
  end if;

  select * into v_settings from public.forge_jsa_settings where organization_id = p_organization_id;

  if p_stage = 'site_validation' then
    if v_jsa.status <> 'site_validation' then
      return jsonb_build_object('ok', false, 'error', 'The JSA is not in site validation.');
    end if;
    if p_decision = 'validated' then
      v_to_status := 'supervisor_review'; v_transition := 'complete_validation';
    elsif p_decision = 'changes_requested' then
      v_to_status := 'changes_requested'; v_transition := 'return_from_validation';
    else
      return jsonb_build_object('ok', false, 'error', 'Invalid site validation decision.');
    end if;
  elsif p_stage in ('supervisor_review', 'safety_manager_review') then
    if v_jsa.status <> p_stage then
      return jsonb_build_object('ok', false, 'error', 'The JSA is not awaiting ' || replace(p_stage, '_', ' ') || '.');
    end if;
    if p_decision = 'approved' then
      v_to_status := case when p_stage = 'supervisor_review' then 'safety_manager_review' else 'approved' end;
      v_transition := case when p_stage = 'supervisor_review' then 'supervisor_approve' else 'safety_manager_approve' end;
    elsif p_decision = 'changes_requested' then
      v_to_status := 'changes_requested';
      v_transition := case when p_stage = 'supervisor_review' then 'supervisor_request_changes' else 'safety_manager_request_changes' end;
    elsif p_decision = 'rejected' then
      v_to_status := 'rejected';
      v_transition := case when p_stage = 'supervisor_review' then 'supervisor_reject' else 'safety_manager_reject' end;
    else
      return jsonb_build_object('ok', false, 'error', 'Invalid review decision.');
    end if;
  else
    -- Configured additional stage: signed approval recorded during safety manager review, no status change.
    if v_jsa.status <> 'safety_manager_review' then
      return jsonb_build_object('ok', false, 'error', 'Additional approval stages are signed during safety manager review.');
    end if;
    if not coalesce(v_settings.additional_approval_stages, '[]'::jsonb) ? p_stage then
      return jsonb_build_object('ok', false, 'error', 'Unknown approval stage.');
    end if;
    if p_decision <> 'approved' then
      return jsonb_build_object('ok', false, 'error', 'Additional stages record approvals only; use the safety manager review to return or reject.');
    end if;
    v_to_status := null;
  end if;

  v_signed := p_decision in ('validated', 'approved');

  begin
    -- Marks this transaction's writes as a signed review decision for this JSA (see
    -- forge_jsa_review_decision_active). Transaction-local; rolled back with the block on failure.
    perform set_config('forge.jsa_review_decision', p_jsa_id::text, true);

    if p_stage = 'site_validation' and p_decision = 'validated' then
      update public.forge_jsas
      set validation_status = 'validated', validated_by = p_actor_user_id, validated_at = now(), updated_at = now()
      where organization_id = p_organization_id and id = p_jsa_id;
    end if;

    insert into public.forge_jsa_approvals (
      organization_id, jsa_id, review_cycle, approval_stage, approver_user_id, decision, comments,
      from_status, to_status, signature_method, signature_name, signature_data, signature_reference, signed_at
    ) values (
      p_organization_id, p_jsa_id, v_jsa.review_cycle, p_stage, p_actor_user_id, p_decision,
      nullif(trim(coalesce(p_comments, '')), ''), v_jsa.status, coalesce(v_to_status, v_jsa.status),
      case when v_signed then p_signature_method end,
      case when v_signed then nullif(trim(coalesce(p_signature_name, '')), '') end,
      case when v_signed then p_signature_data end,
      case when v_signed then p_signature_reference end,
      case when v_signed then now() end
    )
    returning id into v_approval_id;

    if v_to_status is not null then
      v_result := public.forge_perform_jsa_version_transition(
        p_organization_id, p_jsa_id, v_jsa.status, v_to_status, v_transition, p_actor_user_id,
        nullif(trim(coalesce(p_comments, '')), ''), '{}'::jsonb,
        jsonb_build_object('source', 'jsa_review_decision', 'approval_id', v_approval_id, 'stage', p_stage, 'decision', p_decision),
        'jsa-review-' || p_jsa_id::text || '-' || v_jsa.review_cycle::text || '-' || p_stage || '-' || p_decision || '-' || v_jsa.row_version::text,
        null, false
      );
      if not coalesce((v_result->>'ok')::boolean, false) then
        raise exception 'JSA_REVIEW_FAILED: %', coalesce(v_result->>'error', 'Transition failed.');
      end if;
    end if;

    perform set_config('forge.jsa_review_decision', '', true);
  exception
    when others then
      return jsonb_build_object('ok', false, 'error', regexp_replace(sqlerrm, '^(JSA_APPROVAL_BLOCKED|JSA_REVIEW_FAILED): ', ''));
  end;

  insert into public.forge_creator_audit_log (actor_user_id, organization_id, action, entity_type, entity_id, before_value, after_value)
  values (p_actor_user_id, p_organization_id, 'jsa.review_decision', 'jsa', p_jsa_id,
    jsonb_build_object('status', v_jsa.status, 'review_cycle', v_jsa.review_cycle),
    jsonb_build_object('stage', p_stage, 'decision', p_decision, 'to_status', coalesce(v_to_status, v_jsa.status), 'approval_id', v_approval_id, 'signature', case when v_signed then '(signed)' end));

  return jsonb_build_object('ok', true, 'approval_id', v_approval_id, 'status', coalesce(v_to_status, v_jsa.status));
end;
$$;

revoke all on function public.forge_jsa_record_review_decision(uuid, uuid, uuid, text, text, text, text, text, text, text, bigint) from public;
grant execute on function public.forge_jsa_record_review_decision(uuid, uuid, uuid, text, text, text, text, text, text, text, bigint) to service_role;
