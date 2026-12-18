-- JSA Generator: build a complete DRAFT JSA (steps -> hazards -> controls, PPE) in one transaction.
--
-- The generator UI starts from a curated task template (code: src/lib/forgeJsaTaskLibrary.ts), a
-- tenant JSA template, or a blank sheet, and may include AI hazard suggestions the user accepted.
-- Everything lands in the existing normalized JSA tables, so revisions, activation, executions and
-- crew acknowledgments work unchanged. This migration adds:
--   1. forge_jsa_generations: provenance for each generated draft (source, template version, AI counts).
--   2. forge_generate_jsa_draft(): atomic, server-only creation with matrix-authoritative risk scoring.
--   3. The suggest_jsa_hazards Forge AI capability (draft-only; it never writes records).

-- 1. Provenance ------------------------------------------------------------------------------

create table if not exists public.forge_jsa_generations (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  jsa_id uuid not null references public.forge_jsas(id) on delete cascade,
  source_kind text not null
    check (source_kind in ('library','tenant_template','blank')),
  library_template_key text,
  library_template_version integer,
  source_jsa_id uuid references public.forge_jsas(id) on delete set null,
  step_count integer not null default 0 check (step_count >= 0),
  hazard_count integer not null default 0 check (hazard_count >= 0),
  control_count integer not null default 0 check (control_count >= 0),
  ai_suggestions_accepted integer not null default 0 check (ai_suggestions_accepted >= 0),
  ai_agent_run_id uuid,
  idempotency_key text,
  created_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  unique (organization_id, jsa_id),
  constraint forge_jsa_generations_library_key_chk check (
    (source_kind = 'library' and library_template_key is not null and library_template_version is not null)
    or (source_kind <> 'library')
  )
);

create unique index if not exists forge_jsa_generations_idem_idx
  on public.forge_jsa_generations (organization_id, created_by, idempotency_key)
  where idempotency_key is not null;

create index if not exists forge_jsa_generations_org_idx
  on public.forge_jsa_generations (organization_id, created_at desc);

alter table public.forge_jsa_generations enable row level security;

drop policy if exists forge_jsa_generations_member_select on public.forge_jsa_generations;
create policy forge_jsa_generations_member_select
on public.forge_jsa_generations for select to authenticated
using (public.is_org_member(organization_id));

-- Writes go only through forge_generate_jsa_draft (service role).
revoke all on public.forge_jsa_generations from anon, authenticated;
grant select on public.forge_jsa_generations to authenticated;
grant all on public.forge_jsa_generations to service_role;

-- 2. Atomic draft generation -----------------------------------------------------------------

create or replace function public.forge_generate_jsa_draft(
  p_organization_id uuid,
  p_actor_user_id uuid,
  p_payload jsonb,
  p_idempotency_key text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_title text := nullif(btrim(coalesce(p_payload->>'title', '')), '');
  v_location_id uuid := nullif(p_payload->>'location_id', '')::uuid;
  v_division_id uuid := nullif(p_payload->>'division_id', '')::uuid;
  v_prepared_by uuid := nullif(p_payload->>'prepared_by_personnel_id', '')::uuid;
  v_matrix_id uuid := nullif(p_payload->>'risk_matrix_id', '')::uuid;
  v_source jsonb := coalesce(p_payload->'source', '{}'::jsonb);
  v_source_kind text := coalesce(nullif(p_payload->'source'->>'kind', ''), 'blank');
  v_source_jsa_id uuid := nullif(p_payload->'source'->>'source_jsa_id', '')::uuid;
  v_steps jsonb := coalesce(p_payload->'steps', '[]'::jsonb);
  v_ppe jsonb := coalesce(p_payload->'ppe', '[]'::jsonb);
  v_matrix public.forge_risk_matrices%rowtype;
  v_existing record;
  v_jsa public.forge_jsas%rowtype;
  v_jsa_number text;
  v_step jsonb;
  v_hazard jsonb;
  v_control jsonb;
  v_item jsonb;
  v_step_index integer := 0;
  v_hazard_index integer;
  v_control_index integer;
  v_step_id uuid;
  v_hazard_id uuid;
  v_score integer;
  v_band text;
  v_res_score integer;
  v_res_band text;
  v_step_count integer := 0;
  v_hazard_count integer := 0;
  v_control_count integer := 0;
  v_ppe_count integer := 0;
  v_ai_accepted integer := greatest(coalesce((p_payload->'source'->>'ai_suggestions_accepted')::integer, 0), 0);
  v_text text;
begin
  if p_organization_id is null or p_actor_user_id is null or p_payload is null then
    return jsonb_build_object('ok', false, 'error', 'organization_id, actor_user_id and payload are required.');
  end if;

  if not exists (
    select 1 from public.organization_memberships m
    where m.organization_id = p_organization_id and m.user_id = p_actor_user_id and m.is_active = true
  ) then
    return jsonb_build_object('ok', false, 'error', 'Actor is not an active member of this organization.');
  end if;

  -- Idempotent replay: the same user + key returns the draft already generated.
  if p_idempotency_key is not null and length(btrim(p_idempotency_key)) > 0 then
    select g.jsa_id, j.jsa_number, j.row_version into v_existing
    from public.forge_jsa_generations g
    join public.forge_jsas j on j.id = g.jsa_id
    where g.organization_id = p_organization_id
      and g.created_by = p_actor_user_id
      and g.idempotency_key = p_idempotency_key;
    if found then
      return jsonb_build_object('ok', true, 'replayed', true, 'jsa_id', v_existing.jsa_id,
        'jsa_number', v_existing.jsa_number, 'row_version', v_existing.row_version);
    end if;
  end if;

  if v_title is null or length(v_title) > 200 then
    return jsonb_build_object('ok', false, 'error', 'A title of 1 to 200 characters is required.');
  end if;

  if v_source_kind not in ('library','tenant_template','blank') then
    return jsonb_build_object('ok', false, 'error', 'Unknown generator source.');
  end if;

  if v_source_kind = 'library' and (
    nullif(v_source->>'template_key', '') is null or nullif(v_source->>'template_version', '') is null
  ) then
    return jsonb_build_object('ok', false, 'error', 'Library source needs a template key and version.');
  end if;

  if v_source_kind = 'tenant_template' then
    if v_source_jsa_id is null or not exists (
      select 1 from public.forge_jsas
      where organization_id = p_organization_id and id = v_source_jsa_id and is_template = true
    ) then
      return jsonb_build_object('ok', false, 'error', 'Tenant JSA template not found.');
    end if;
  end if;

  if jsonb_typeof(v_steps) <> 'array' or jsonb_array_length(v_steps) = 0 or jsonb_array_length(v_steps) > 40 then
    return jsonb_build_object('ok', false, 'error', 'A JSA needs 1 to 40 steps.');
  end if;

  if jsonb_typeof(v_ppe) <> 'array' or jsonb_array_length(v_ppe) > 40 then
    return jsonb_build_object('ok', false, 'error', 'Up to 40 PPE items are allowed.');
  end if;

  if v_location_id is not null and not exists (
    select 1 from public.locations where organization_id = p_organization_id and id = v_location_id
  ) then
    return jsonb_build_object('ok', false, 'error', 'Selected location is invalid for this organization.');
  end if;

  if v_division_id is not null and not exists (
    select 1 from public.divisions where organization_id = p_organization_id and id = v_division_id
  ) then
    return jsonb_build_object('ok', false, 'error', 'Selected division is invalid for this organization.');
  end if;

  if v_prepared_by is not null and not exists (
    select 1 from public.forge_personnel where organization_id = p_organization_id and id = v_prepared_by
  ) then
    return jsonb_build_object('ok', false, 'error', 'Selected personnel is invalid for this organization.');
  end if;

  select * into v_matrix from public.forge_risk_matrices
  where id = v_matrix_id
    and is_active = true
    and (organization_id = p_organization_id or organization_id is null);
  if not found then
    return jsonb_build_object('ok', false, 'error', 'An active risk matrix for this organization is required.');
  end if;

  v_jsa_number := public.next_forge_jsa_number(p_organization_id);

  insert into public.forge_jsas (
    organization_id, jsa_number, title, description, job_title, task_name, work_area,
    location_id, division_id, prepared_by_personnel_id, status, version, is_template,
    risk_matrix_id, risk_matrix_version, created_by, updated_by
  ) values (
    p_organization_id, v_jsa_number, v_title,
    nullif(left(btrim(coalesce(p_payload->>'description', '')), 4000), ''),
    nullif(left(btrim(coalesce(p_payload->>'job_title', '')), 200), ''),
    nullif(left(btrim(coalesce(p_payload->>'task_name', '')), 200), ''),
    nullif(left(btrim(coalesce(p_payload->>'work_area', '')), 200), ''),
    v_location_id, v_division_id, v_prepared_by, 'draft', 1, false,
    v_matrix.id, v_matrix.version, p_actor_user_id, p_actor_user_id
  )
  returning * into v_jsa;

  for v_step in select value from jsonb_array_elements(v_steps)
  loop
    v_step_index := v_step_index + 1;
    v_text := nullif(btrim(coalesce(v_step->>'title', '')), '');
    if v_text is null or length(v_text) > 300 then
      raise exception 'Step % needs a title of 1 to 300 characters.', v_step_index using errcode = '22023';
    end if;

    insert into public.forge_jsa_steps (organization_id, jsa_id, step_number, title, description, sort_order, created_by)
    values (p_organization_id, v_jsa.id, v_step_index, v_text,
      nullif(left(btrim(coalesce(v_step->>'description', '')), 2000), ''), v_step_index * 10, p_actor_user_id)
    returning id into v_step_id;
    v_step_count := v_step_count + 1;

    if jsonb_typeof(coalesce(v_step->'hazards', '[]'::jsonb)) <> 'array'
       or jsonb_array_length(coalesce(v_step->'hazards', '[]'::jsonb)) > 15 then
      raise exception 'Step % allows up to 15 hazards.', v_step_index using errcode = '22023';
    end if;

    v_hazard_index := 0;
    for v_hazard in select value from jsonb_array_elements(coalesce(v_step->'hazards', '[]'::jsonb))
    loop
      v_hazard_index := v_hazard_index + 1;
      v_text := nullif(btrim(coalesce(v_hazard->>'description', '')), '');
      if v_text is null or length(v_text) > 1000 then
        raise exception 'Step % hazard % needs a description of 1 to 1000 characters.', v_step_index, v_hazard_index
          using errcode = '22023';
      end if;

      -- Server-authoritative scoring from the matrix cells; the client never supplies a score.
      select c.score, b.band_key into v_score, v_band
      from public.forge_risk_matrix_cells c
      join public.forge_risk_likelihood_levels l on l.id = c.likelihood_level_id
      join public.forge_risk_severity_levels s on s.id = c.severity_level_id
      join public.forge_risk_bands b on b.id = c.risk_band_id
      where c.risk_matrix_id = v_matrix.id
        and l.level_key = v_hazard->>'likelihood_key'
        and s.level_key = v_hazard->>'severity_key';
      if not found then
        raise exception 'Step % hazard % needs a likelihood and severity from the risk matrix.', v_step_index, v_hazard_index
          using errcode = '22023';
      end if;

      v_res_score := null;
      v_res_band := null;
      if nullif(v_hazard->>'residual_likelihood_key', '') is not null
         or nullif(v_hazard->>'residual_severity_key', '') is not null then
        select c.score, b.band_key into v_res_score, v_res_band
        from public.forge_risk_matrix_cells c
        join public.forge_risk_likelihood_levels l on l.id = c.likelihood_level_id
        join public.forge_risk_severity_levels s on s.id = c.severity_level_id
        join public.forge_risk_bands b on b.id = c.risk_band_id
        where c.risk_matrix_id = v_matrix.id
          and l.level_key = v_hazard->>'residual_likelihood_key'
          and s.level_key = v_hazard->>'residual_severity_key';
        if not found then
          raise exception 'Step % hazard % residual risk needs both a valid likelihood and severity.', v_step_index, v_hazard_index
            using errcode = '22023';
        end if;
      end if;

      insert into public.forge_jsa_hazards (
        organization_id, jsa_id, step_id, hazard_description, category_key,
        likelihood_key, severity_key, risk_score, risk_band_key,
        residual_likelihood_key, residual_severity_key, residual_score, residual_band_key,
        sort_order, created_by
      ) values (
        p_organization_id, v_jsa.id, v_step_id, v_text,
        nullif(left(btrim(coalesce(v_hazard->>'category_key', '')), 64), ''),
        v_hazard->>'likelihood_key', v_hazard->>'severity_key', v_score, v_band,
        case when v_res_score is null then null else v_hazard->>'residual_likelihood_key' end,
        case when v_res_score is null then null else v_hazard->>'residual_severity_key' end,
        v_res_score, v_res_band,
        v_hazard_index * 10, p_actor_user_id
      )
      returning id into v_hazard_id;
      v_hazard_count := v_hazard_count + 1;

      if jsonb_typeof(coalesce(v_hazard->'controls', '[]'::jsonb)) <> 'array'
         or jsonb_array_length(coalesce(v_hazard->'controls', '[]'::jsonb)) > 15 then
        raise exception 'Step % hazard % allows up to 15 controls.', v_step_index, v_hazard_index using errcode = '22023';
      end if;

      v_control_index := 0;
      for v_control in select value from jsonb_array_elements(coalesce(v_hazard->'controls', '[]'::jsonb))
      loop
        v_control_index := v_control_index + 1;
        v_text := nullif(btrim(coalesce(v_control->>'title', '')), '');
        if v_text is null or length(v_text) > 500 then
          raise exception 'Step % hazard % control % needs text of 1 to 500 characters.', v_step_index, v_hazard_index, v_control_index
            using errcode = '22023';
        end if;
        if coalesce(v_control->>'control_type', '') not in ('elimination','substitution','engineering','administrative','ppe','other') then
          raise exception 'Step % hazard % control % has an unknown control type.', v_step_index, v_hazard_index, v_control_index
            using errcode = '22023';
        end if;

        insert into public.forge_jsa_controls (
          organization_id, jsa_id, hazard_id, control_type, title, description, sort_order, created_by
        ) values (
          p_organization_id, v_jsa.id, v_hazard_id, v_control->>'control_type', v_text,
          nullif(left(btrim(coalesce(v_control->>'description', '')), 2000), ''),
          v_control_index * 10, p_actor_user_id
        );
        v_control_count := v_control_count + 1;
      end loop;
    end loop;
  end loop;

  for v_item in select value from jsonb_array_elements(v_ppe)
  loop
    v_text := nullif(btrim(coalesce(v_item->>'label', '')), '');
    if v_text is null or length(v_text) > 200 then
      raise exception 'PPE items need a label of 1 to 200 characters.' using errcode = '22023';
    end if;
    v_ppe_count := v_ppe_count + 1;
    insert into public.forge_jsa_ppe_items (organization_id, jsa_id, label, required, sort_order, created_by)
    values (p_organization_id, v_jsa.id, v_text, coalesce((v_item->>'required')::boolean, true), v_ppe_count * 10, p_actor_user_id);
  end loop;

  insert into public.forge_jsa_generations (
    organization_id, jsa_id, source_kind, library_template_key, library_template_version, source_jsa_id,
    step_count, hazard_count, control_count, ai_suggestions_accepted, ai_agent_run_id, idempotency_key, created_by
  ) values (
    p_organization_id, v_jsa.id, v_source_kind,
    case when v_source_kind = 'library' then left(v_source->>'template_key', 100) end,
    case when v_source_kind = 'library' then (v_source->>'template_version')::integer end,
    case when v_source_kind = 'tenant_template' then v_source_jsa_id end,
    v_step_count, v_hazard_count, v_control_count, v_ai_accepted,
    nullif(v_source->>'ai_agent_run_id', '')::uuid,
    nullif(btrim(coalesce(p_idempotency_key, '')), ''), p_actor_user_id
  );

  insert into public.forge_jsa_activity (organization_id, jsa_id, activity_type, message, actor_user_id, metadata)
  values (
    p_organization_id, v_jsa.id, 'generated',
    'JSA ' || v_jsa_number || ' generated as a draft with ' || v_step_count || ' steps, '
      || v_hazard_count || ' hazards and ' || v_control_count || ' controls.',
    p_actor_user_id,
    jsonb_build_object(
      'source_kind', v_source_kind,
      'template_key', v_source->>'template_key',
      'template_version', v_source->>'template_version',
      'ai_suggestions_accepted', v_ai_accepted,
      'ppe_count', v_ppe_count
    )
  );

  insert into public.forge_creator_audit_log (actor_user_id, organization_id, action, entity_type, entity_id, after_value)
  values (
    p_actor_user_id, p_organization_id, 'jsa_jha.generated', 'jsa', v_jsa.id,
    jsonb_build_object('jsa_number', v_jsa_number, 'status', 'draft', 'source_kind', v_source_kind,
      'template_key', v_source->>'template_key', 'ai_suggestions_accepted', v_ai_accepted)
  );

  return jsonb_build_object(
    'ok', true,
    'jsa_id', v_jsa.id,
    'jsa_number', v_jsa_number,
    'row_version', v_jsa.row_version,
    'step_count', v_step_count,
    'hazard_count', v_hazard_count,
    'control_count', v_control_count,
    'ppe_count', v_ppe_count
  );
end;
$$;

revoke all on function public.forge_generate_jsa_draft(uuid, uuid, jsonb, text) from public, anon, authenticated;
grant execute on function public.forge_generate_jsa_draft(uuid, uuid, jsonb, text) to service_role;

-- 3. AI capability ---------------------------------------------------------------------------

insert into public.forge_ai_capabilities
(capability_key, name, description, category, required_permission_key, capability_type, platform_enabled, sensitive, requires_approval, sort_order)
values
  ('suggest_jsa_hazards', 'Suggest JSA Hazards',
   'Suggest hazards, hierarchy-ranked controls and PPE for JSA job steps in the JSA Generator. Suggestions are shown for review and are only saved when a person accepts them into a draft.',
   'Safety', 'jsa_jha.create', 'draft', true, false, false, 47)
on conflict (capability_key) do update
set
  name = excluded.name,
  description = excluded.description,
  category = excluded.category,
  required_permission_key = excluded.required_permission_key,
  capability_type = excluded.capability_type,
  platform_enabled = excluded.platform_enabled,
  sensitive = excluded.sensitive,
  requires_approval = excluded.requires_approval,
  sort_order = excluded.sort_order,
  updated_at = now();
