-- =============================================================================
-- JSA transition RPC: only real workflow transitions (follow-up to 20270201110000)
--
-- forge_perform_jsa_version_transition checked that the JSA was in p_expected_status but not that
-- p_transition_key leads from that status to p_to_status. A call such as submit on a JSA already in
-- site_validation (expected = to = site_validation) succeeded as a no-op: status unchanged, but
-- row_version bumped and a workflow event and history written. The lifecycle guard only sees status
-- changes, so it could not catch it.
--
-- The function is redefined unchanged except for one check before any write: the key must be an
-- active jsa.lifecycle transition from the current status to p_to_status (the core workflow or the
-- organization's own). forge.jsa_lifecycle_bypass (seeds) skips it, as it skips the guards.
-- Idempotent.
-- =============================================================================

create or replace function public.forge_perform_jsa_version_transition(
  p_organization_id uuid,
  p_jsa_id uuid,
  p_expected_status text,
  p_to_status text,
  p_transition_key text,
  p_actor_user_id uuid,
  p_comment text,
  p_jsa_patch jsonb,
  p_metadata jsonb,
  p_idempotency_key text,
  p_expected_row_version bigint default null,
  p_fail_after_domain_update boolean default false
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_jsa public.forge_jsas%rowtype;
  v_def_id uuid;
  v_instance public.forge_workflow_instances%rowtype;
  v_event_id uuid;
  v_existing uuid;
  v_complete boolean;
  v_cancel boolean;
  v_activity_id bigint;
  v_audit_id bigint;
  v_step_count integer;
  v_hazard_count integer;
  v_bad_hazard integer;
begin
  select * into v_jsa
  from public.forge_jsas
  where organization_id = p_organization_id
    and id = p_jsa_id
  for update;

  if not found then
    return jsonb_build_object('ok', false, 'error', 'JSA not found.');
  end if;

  if v_jsa.archived_at is not null then
    return jsonb_build_object('ok', false, 'error', 'Archived JSAs cannot transition.');
  end if;

  select d.id into v_def_id
  from public.forge_workflow_definitions d
  where d.workflow_key = 'jsa.lifecycle'
    and d.version = 1
    and d.organization_id is null
    and d.is_active = true
  limit 1;

  if v_def_id is null then
    return jsonb_build_object('ok', false, 'error', 'JSA workflow definition missing.');
  end if;

  select * into v_instance
  from public.forge_workflow_instances
  where organization_id = p_organization_id
    and resource_type = 'jsa'
    and resource_id = p_jsa_id
    and workflow_definition_id = v_def_id
  for update;

  if not found then
    insert into public.forge_workflow_instances (
      organization_id, workflow_definition_id, workflow_version,
      resource_type, resource_id, current_state_key
    ) values (
      p_organization_id, v_def_id, 1,
      'jsa', p_jsa_id, v_jsa.status
    )
    returning * into v_instance;

    insert into public.forge_workflow_events (
      organization_id, workflow_instance_id, resource_type, resource_id,
      transition_key, from_state_key, to_state_key, actor_user_id, comment, metadata
    ) values (
      p_organization_id, v_instance.id, 'jsa', p_jsa_id,
      'initialize', null, v_jsa.status, p_actor_user_id,
      'Workflow instance created during JSA transition.',
      jsonb_build_object('source', 'forge_perform_jsa_version_transition')
    );
  end if;

  if p_idempotency_key is not null and length(trim(p_idempotency_key)) > 0 then
    select result_event_id into v_existing
    from public.forge_workflow_idempotency_keys
    where organization_id = p_organization_id
      and workflow_instance_id = v_instance.id
      and idempotency_key = p_idempotency_key;

    if v_existing is not null then
      return jsonb_build_object(
        'ok', true,
        'duplicate', true,
        'event_id', v_existing,
        'jsa_status', v_jsa.status,
        'workflow_state', v_instance.current_state_key,
        'instance_id', v_instance.id,
        'row_version', v_jsa.row_version
      );
    end if;
  end if;

  if v_jsa.status is distinct from p_expected_status then
    return jsonb_build_object(
      'ok', false,
      'conflict', true,
      'error', 'JSA status changed. Reload and try again.',
      'current_status', v_jsa.status,
      'row_version', v_jsa.row_version
    );
  end if;

  if p_expected_row_version is not null and v_jsa.row_version is distinct from p_expected_row_version then
    return jsonb_build_object(
      'ok', false,
      'conflict', true,
      'error', 'This JSA changed after you opened it. Refresh before continuing.',
      'row_version', v_jsa.row_version
    );
  end if;

  if v_instance.current_state_key is distinct from p_expected_status then
    return jsonb_build_object(
      'ok', false,
      'error', 'Workflow state diverges from JSA status. Reconciliation required.',
      'jsa_status', v_jsa.status,
      'workflow_state', v_instance.current_state_key
    );
  end if;

  -- The key must name an active jsa.lifecycle transition from the current status to p_to_status.
  -- Without this, any key (for example submit on a JSA already in site_validation) was accepted as
  -- a same-status "transition" that bumped row_version and wrote workflow history.
  if not public.forge_jsa_lifecycle_bypassed() and not exists (
    select 1
    from public.forge_workflow_transitions t
    join public.forge_workflow_definitions d on d.id = t.workflow_definition_id
    where d.workflow_key = 'jsa.lifecycle'
      and d.is_active
      and (d.organization_id is null or d.organization_id = p_organization_id)
      and t.is_active
      and t.transition_key = p_transition_key
      and t.from_state_key = p_expected_status
      and t.to_state_key = p_to_status
  ) then
    return jsonb_build_object(
      'ok', false,
      'error', format('"%s" is not a JSA workflow transition from %s to %s.', p_transition_key, p_expected_status, p_to_status),
      'current_status', v_jsa.status,
      'row_version', v_jsa.row_version
    );
  end if;

  -- Approve business rules
  if p_to_status = 'approved' then
    if v_jsa.risk_matrix_id is null then
      return jsonb_build_object('ok', false, 'error', 'JSA must have a risk matrix before approval.');
    end if;

    select count(*) into v_step_count
    from public.forge_jsa_steps
    where organization_id = p_organization_id and jsa_id = p_jsa_id;

    if v_step_count < 1 then
      return jsonb_build_object('ok', false, 'error', 'JSA must have at least one step before approval.');
    end if;

    select count(*) into v_hazard_count
    from public.forge_jsa_hazards
    where organization_id = p_organization_id and jsa_id = p_jsa_id;

    if v_hazard_count < 1 then
      return jsonb_build_object('ok', false, 'error', 'JSA must have at least one hazard before approval.');
    end if;

    select count(*) into v_bad_hazard
    from public.forge_jsa_hazards h
    where h.organization_id = p_organization_id
      and h.jsa_id = p_jsa_id
      and (
        h.residual_likelihood_key is null
        or h.residual_severity_key is null
        or h.residual_score is null
        or not exists (
          select 1
          from public.forge_jsa_controls c
          where c.organization_id = p_organization_id
            and c.hazard_id = h.id
        )
      );

    if v_bad_hazard > 0 then
      return jsonb_build_object(
        'ok', false,
        'error', 'Each hazard must have ≥1 control and residual likelihood/severity/score before approval.'
      );
    end if;
  end if;

  -- Activate must use forge_activate_jsa_revision
  if p_to_status = 'active' then
    return jsonb_build_object(
      'ok', false,
      'error', 'Use forge_activate_jsa_revision to activate a JSA version.'
    );
  end if;

  v_complete := p_to_status in ('retired', 'superseded');
  v_cancel := false;

  update public.forge_jsas j
  set
    status = p_to_status,
    updated_by = p_actor_user_id,
    updated_at = now(),
    row_version = j.row_version + 1,
    approved_by = case
      when p_to_status = 'approved' and j.approved_at is null then p_actor_user_id
      else j.approved_by
    end,
    approved_at = case
      when p_to_status = 'approved' and j.approved_at is null then now()
      else j.approved_at
    end
  where j.id = p_jsa_id
    and j.organization_id = p_organization_id
  returning * into v_jsa;

  if coalesce(p_fail_after_domain_update, false) then
    raise exception 'NX02H_FORCED_FAILURE_AFTER_DOMAIN_UPDATE';
  end if;

  update public.forge_workflow_instances
  set
    current_state_key = p_to_status,
    updated_at = now(),
    completed_at = case when v_complete then now() else completed_at end,
    canceled_at = case when v_cancel then now() else canceled_at end
  where id = v_instance.id
    and organization_id = p_organization_id;

  insert into public.forge_workflow_events (
    organization_id, workflow_instance_id, resource_type, resource_id,
    transition_key, from_state_key, to_state_key, actor_user_id, comment, metadata
  ) values (
    p_organization_id, v_instance.id, 'jsa', p_jsa_id,
    p_transition_key, p_expected_status, p_to_status, p_actor_user_id,
    nullif(trim(coalesce(p_comment, '')), ''),
    coalesce(p_metadata, '{}'::jsonb) || jsonb_build_object('adapter', 'jsa_atomic')
  )
  returning id into v_event_id;

  if p_idempotency_key is not null and length(trim(p_idempotency_key)) > 0 then
    insert into public.forge_workflow_idempotency_keys (
      organization_id, workflow_instance_id, idempotency_key, transition_key, result_event_id
    ) values (
      p_organization_id, v_instance.id, p_idempotency_key, p_transition_key, v_event_id
    )
    on conflict (organization_id, workflow_instance_id, idempotency_key) do nothing;
  end if;

  insert into public.forge_jsa_activity (
    organization_id, jsa_id, activity_type, message, actor_user_id, metadata
  ) values (
    p_organization_id,
    p_jsa_id,
    'workflow_' || p_transition_key,
    'JSA transitioned from ' || p_expected_status || ' to ' || p_to_status || '.',
    p_actor_user_id,
    jsonb_build_object('event_id', v_event_id, 'transition_key', p_transition_key)
  )
  returning id into v_activity_id;

  insert into public.forge_record_activity (
    organization_id, resource_type, resource_id, activity_type, message, actor_user_id, metadata
  ) values (
    p_organization_id,
    'jsa',
    p_jsa_id,
    'workflow_transition',
    'Workflow transitioned to ' || p_to_status || '.',
    p_actor_user_id,
    jsonb_build_object('event_id', v_event_id, 'transition_key', p_transition_key)
  );

  insert into public.forge_creator_audit_log (
    actor_user_id, organization_id, action, entity_type, entity_id, before_value, after_value
  ) values (
    p_actor_user_id,
    p_organization_id,
    'jsa.lifecycle_transitioned',
    'jsa',
    p_jsa_id,
    jsonb_build_object('status', p_expected_status),
    jsonb_build_object(
      'status', p_to_status,
      'transition_key', p_transition_key,
      'event_id', v_event_id,
      'row_version', v_jsa.row_version
    )
  )
  returning id into v_audit_id;

  insert into public.forge_domain_event_outbox (
    organization_id, event_type, resource_type, resource_id, payload
  ) values (
    p_organization_id,
    'jsa.lifecycle_transitioned',
    'jsa',
    p_jsa_id,
    jsonb_build_object(
      'from_status', p_expected_status,
      'to_status', p_to_status,
      'transition_key', p_transition_key,
      'event_id', v_event_id,
      'audit_id', v_audit_id,
      'activity_id', v_activity_id
    )
  );

  return jsonb_build_object(
    'ok', true,
    'duplicate', false,
    'event_id', v_event_id,
    'jsa_status', p_to_status,
    'workflow_state', p_to_status,
    'instance_id', v_instance.id,
    'audit_id', v_audit_id,
    'row_version', v_jsa.row_version
  );
end;
$$;

revoke all on function public.forge_perform_jsa_version_transition(
  uuid, uuid, text, text, text, uuid, text, jsonb, jsonb, text, bigint, boolean
) from public;
grant execute on function public.forge_perform_jsa_version_transition(
  uuid, uuid, text, text, text, uuid, text, jsonb, jsonb, text, bigint, boolean
) to service_role;
