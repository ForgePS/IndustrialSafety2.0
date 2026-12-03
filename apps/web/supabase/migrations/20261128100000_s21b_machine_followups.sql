-- Port slice 21 follow-up: machine safety.
--
--   1. Required performance level (ISO 13849-1:2023 Annex A risk graph). An assessed hazard row may record the risk
--      graph parameters S (S1 slight / S2 serious), F (F1 seldom or short / F2 frequent or long) and P (P1 possible /
--      P2 scarcely possible to avoid); together they give the required performance level PLr a..e:
--        S1 F1 P1 = a, S1 F1 P2 = b, S1 F2 P1 = b, S1 F2 P2 = c, S2 F1 P1 = c, S2 F1 P2 = d, S2 F2 P1 = d, S2 F2 P2 = e.
--      Completing the assessment is refused while a safeguard named on such a row performs a safety function (an
--      interlock, presence-sensing device, two-hand control, emergency stop, gate, enabling device or "other") and its
--      recorded performance level is missing or below the row's PLr. Purely mechanical safeguards (fixed, adjustable and
--      self-adjusting guards, awareness barriers, pullbacks and restraints) have no control function and no PL.
--   2. Corrective Actions opened from a machine defect or an assessed hazard: the CAPA source types machine_defect and
--      machine_hazard are listed, and the CAPA is linked back to the machine (forge_record_links, resource type
--      'machine', relationship generated_capa), including those opened before this migration.

-- ---------------------------------------------------------------------------
-- Performance level helpers
-- ---------------------------------------------------------------------------

alter table public.forge_machine_assessment_hazards
  add column if not exists pl_severity text check (pl_severity in ('S1','S2')),
  add column if not exists pl_frequency text check (pl_frequency in ('F1','F2')),
  add column if not exists pl_avoidance text check (pl_avoidance in ('P1','P2')),
  -- Worked out from the three by forge_machine_assessment_save; null until all three are chosen.
  add column if not exists required_pl text check (required_pl in ('a','b','c','d','e'));

-- ISO 13849-1 Annex A risk graph.
create or replace function public.forge_machine_required_pl(p_severity text, p_frequency text, p_avoidance text)
returns text
language sql
immutable
as $$
  select case
    when p_severity is null or p_frequency is null or p_avoidance is null then null
    when p_severity = 'S1' and p_frequency = 'F1' and p_avoidance = 'P1' then 'a'
    when p_severity = 'S1' and p_frequency = 'F1' and p_avoidance = 'P2' then 'b'
    when p_severity = 'S1' and p_frequency = 'F2' and p_avoidance = 'P1' then 'b'
    when p_severity = 'S1' and p_frequency = 'F2' and p_avoidance = 'P2' then 'c'
    when p_severity = 'S2' and p_frequency = 'F1' and p_avoidance = 'P1' then 'c'
    when p_severity = 'S2' and p_frequency = 'F1' and p_avoidance = 'P2' then 'd'
    when p_severity = 'S2' and p_frequency = 'F2' and p_avoidance = 'P1' then 'd'
    when p_severity = 'S2' and p_frequency = 'F2' and p_avoidance = 'P2' then 'e'
  end;
$$;

-- a = 1 .. e = 5 (null when not recorded).
create or replace function public.forge_machine_pl_rank(p_level text)
returns integer
language sql
immutable
as $$
  select case when p_level in ('a','b','c','d','e') then strpos('abcde', p_level) end;
$$;

-- Safeguards that are a safety function of the control system (and so have a performance level).
create or replace function public.forge_machine_safeguard_has_pl(p_safeguard_type text)
returns boolean
language sql
immutable
as $$
  select p_safeguard_type not in ('fixed_guard','adjustable_guard','self_adjusting_guard','awareness_barrier','pullback','restraint');
$$;

-- Backfill (no rows had the parameters before; kept for re-runs).
do $$
begin
  perform set_config('forge.machine_workflow', 'on', true);
  update public.forge_machine_assessment_hazards
  set required_pl = public.forge_machine_required_pl(pl_severity, pl_frequency, pl_avoidance)
  where required_pl is distinct from public.forge_machine_required_pl(pl_severity, pl_frequency, pl_avoidance);
end;
$$;

-- ---------------------------------------------------------------------------
-- Assessment save (slice 21 + the risk graph parameters)
-- ---------------------------------------------------------------------------

-- Create (p_assessment_id null) or change a draft assessment and replace its hazards:
-- [{task, hazard, description, severity, probability, safeguard_ids, controls, residual_severity, residual_probability,
--   recommended_action, pl_severity, pl_frequency, pl_avoidance}].
-- Hazard rows keep their id (and Corrective Action) when the same id is sent back.
create or replace function public.forge_machine_assessment_save(
  p_organization_id uuid, p_actor_user_id uuid, p_assessment_id uuid, p_machine_id uuid, p_data jsonb, p_hazards jsonb
)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_assessment public.forge_machine_assessments;
  v_machine public.forge_machines;
  v_id uuid := p_assessment_id;
  v_year text := to_char(public.forge_machine_today(p_organization_id), 'YYYY');
  v_seq integer;
  v_row jsonb;
  v_sort integer := 0;
  v_keep uuid[] := '{}';
  v_hazard_id uuid;
  v_guard uuid;
  v_assessor uuid := nullif(p_data->>'assessor_personnel_id', '')::uuid;
  v_s text;
  v_f text;
  v_p text;
begin
  perform set_config('forge.machine_workflow', 'on', true);

  if v_id is not null then
    select * into v_assessment from public.forge_machine_assessments where id = v_id and organization_id = p_organization_id for update;
    if not found then
      raise exception 'Assessment not found.' using errcode = 'P0002';
    end if;
    if v_assessment.status <> 'draft' then
      raise exception 'Only a draft assessment can be changed. Start a new assessment to review it.' using errcode = '22023';
    end if;
    p_machine_id := v_assessment.machine_id;
  end if;
  select * into v_machine from public.forge_machines where id = p_machine_id and organization_id = p_organization_id;
  if not found then
    raise exception 'Machine not found.' using errcode = 'P0002';
  end if;
  if v_assessor is not null and not exists (select 1 from public.forge_personnel where id = v_assessor and organization_id = p_organization_id) then
    raise exception 'The assessor is not in this company.' using errcode = '22023';
  end if;
  if nullif(p_data->>'assessed_on', '')::date > public.forge_machine_today(p_organization_id) then
    raise exception 'The assessment date can''t be in the future.' using errcode = '22023';
  end if;
  if p_hazards is not null and jsonb_typeof(p_hazards) <> 'array' then
    raise exception 'Hazards must be a list.' using errcode = '22023';
  end if;

  if v_id is null then
    if exists (select 1 from public.forge_machine_assessments where machine_id = v_machine.id and status = 'draft') then
      raise exception 'This machine already has a draft assessment. Finish or cancel it first.' using errcode = '23505';
    end if;
    perform pg_advisory_xact_lock(hashtext('forge_machine_assessment_number:' || p_organization_id::text));
    select coalesce(max(nullif(split_part(assessment_number, '-', 3), '')::integer), 0) + 1 into v_seq
    from public.forge_machine_assessments where organization_id = p_organization_id and assessment_number like 'MA-' || v_year || '-%';
    insert into public.forge_machine_assessments (organization_id, machine_id, assessment_number, created_by)
    values (p_organization_id, v_machine.id, 'MA-' || v_year || '-' || lpad(v_seq::text, 4, '0'), p_actor_user_id)
    returning id into v_id;
    perform public.forge_machine_log(p_organization_id, v_machine.id, v_id, 'assessment', 'Guarding risk assessment started', p_actor_user_id);
  end if;

  update public.forge_machine_assessments
  set assessed_on = nullif(p_data->>'assessed_on', '')::date,
      assessor_personnel_id = v_assessor,
      team = nullif(btrim(coalesce(p_data->>'team', '')), ''),
      scope = nullif(btrim(coalesce(p_data->>'scope', '')), ''),
      summary = nullif(btrim(coalesce(p_data->>'summary', '')), ''),
      updated_at = now()
  where id = v_id;

  if p_hazards is not null then
    for v_row in select * from jsonb_array_elements(p_hazards) loop
      v_sort := v_sort + 1;
      if nullif(btrim(coalesce(v_row->>'task', '')), '') is null then
        raise exception 'Hazard %: say which task or mode (normal operation, setup, cleaning, maintenance).', v_sort using errcode = '22023';
      end if;
      if nullif(v_row->>'severity', '') is null or nullif(v_row->>'probability', '') is null then
        raise exception 'Hazard %: rate its severity and probability.', v_sort using errcode = '22023';
      end if;
      v_s := upper(nullif(btrim(coalesce(v_row->>'pl_severity', '')), ''));
      v_f := upper(nullif(btrim(coalesce(v_row->>'pl_frequency', '')), ''));
      v_p := upper(nullif(btrim(coalesce(v_row->>'pl_avoidance', '')), ''));
      if (v_s is not null and v_s not in ('S1','S2')) or (v_f is not null and v_f not in ('F1','F2')) or (v_p is not null and v_p not in ('P1','P2')) then
        raise exception 'Hazard %: choose S1 or S2, F1 or F2, and P1 or P2 for the performance level.', v_sort using errcode = '22023';
      end if;
      foreach v_guard in array coalesce(array(select jsonb_array_elements_text(coalesce(v_row->'safeguard_ids', '[]'::jsonb))::uuid), '{}') loop
        if not exists (select 1 from public.forge_machine_safeguards where id = v_guard and machine_id = v_machine.id) then
          raise exception 'Hazard %: a safeguard is not on this machine.', v_sort using errcode = '22023';
        end if;
      end loop;
      v_hazard_id := nullif(v_row->>'id', '')::uuid;
      if v_hazard_id is not null and not exists (select 1 from public.forge_machine_assessment_hazards where id = v_hazard_id and assessment_id = v_id) then
        v_hazard_id := null;
      end if;
      if v_hazard_id is null then
        insert into public.forge_machine_assessment_hazards (organization_id, assessment_id, task, hazard, severity, probability, initial_risk)
        values (p_organization_id, v_id, 'x', coalesce(nullif(v_row->>'hazard', ''), 'other'), (v_row->>'severity')::integer, (v_row->>'probability')::integer,
          public.forge_machine_risk_level((v_row->>'severity')::integer, (v_row->>'probability')::integer))
        returning id into v_hazard_id;
      end if;
      update public.forge_machine_assessment_hazards
      set task = left(btrim(v_row->>'task'), 200),
          hazard = coalesce(nullif(v_row->>'hazard', ''), 'other'),
          description = nullif(btrim(coalesce(v_row->>'description', '')), ''),
          severity = (v_row->>'severity')::integer,
          probability = (v_row->>'probability')::integer,
          initial_risk = public.forge_machine_risk_level((v_row->>'severity')::integer, (v_row->>'probability')::integer),
          safeguard_ids = coalesce(array(select jsonb_array_elements_text(coalesce(v_row->'safeguard_ids', '[]'::jsonb))::uuid), '{}'),
          controls = nullif(btrim(coalesce(v_row->>'controls', '')), ''),
          residual_severity = nullif(v_row->>'residual_severity', '')::integer,
          residual_probability = nullif(v_row->>'residual_probability', '')::integer,
          residual_risk = public.forge_machine_risk_level(nullif(v_row->>'residual_severity', '')::integer, nullif(v_row->>'residual_probability', '')::integer),
          recommended_action = nullif(btrim(coalesce(v_row->>'recommended_action', '')), ''),
          pl_severity = v_s,
          pl_frequency = v_f,
          pl_avoidance = v_p,
          required_pl = public.forge_machine_required_pl(v_s, v_f, v_p),
          sort_order = v_sort
      where id = v_hazard_id;
      v_keep := array_append(v_keep, v_hazard_id);
    end loop;
    if exists (select 1 from public.forge_machine_assessment_hazards where assessment_id = v_id and not (id = any (v_keep)) and capa_id is not null) then
      raise exception 'A hazard with a Corrective Action can''t be removed.' using errcode = '22023';
    end if;
    delete from public.forge_machine_assessment_hazards where assessment_id = v_id and not (id = any (v_keep));
  end if;

  return v_id;
end;
$$;

-- ---------------------------------------------------------------------------
-- What stops a draft assessment being completed (slice 21 + performance levels)
-- ---------------------------------------------------------------------------

create or replace function public.forge_machine_assessment_problems(p_organization_id uuid, p_assessment_id uuid)
returns text[]
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_assessment public.forge_machine_assessments;
  v_machine public.forge_machines;
  v_settings public.forge_machine_settings := public.forge_machine_settings_for(p_organization_id);
  v_problems text[] := '{}';
  v_row record;
  v_hazard text;
  v_guard record;
  v_parts integer;
begin
  select * into v_assessment from public.forge_machine_assessments where id = p_assessment_id and organization_id = p_organization_id;
  if not found then
    raise exception 'Assessment not found.' using errcode = 'P0002';
  end if;
  select * into v_machine from public.forge_machines where id = v_assessment.machine_id;
  if v_assessment.assessed_on is null then
    v_problems := array_append(v_problems, 'Enter the date of the assessment.'::text);
  end if;
  if v_assessment.assessor_personnel_id is null then
    v_problems := array_append(v_problems, 'Name who led the assessment.'::text);
  end if;
  if not exists (select 1 from public.forge_machine_assessment_hazards where assessment_id = v_assessment.id) then
    v_problems := array_append(v_problems, 'List at least one task and hazard.'::text);
  end if;
  -- Every mechanical hazard the machine is marked with is assessed.
  foreach v_hazard in array v_machine.hazards loop
    if not exists (select 1 from public.forge_machine_assessment_hazards where assessment_id = v_assessment.id and hazard = v_hazard) then
      v_problems := array_append(v_problems, ('The machine is marked with ' || replace(v_hazard, '_', ' ') || ' hazards; assess them.')::text);
    end if;
  end loop;
  for v_row in select * from public.forge_machine_assessment_hazards where assessment_id = v_assessment.id order by sort_order loop
    if v_row.residual_risk is null then
      v_problems := array_append(v_problems, (v_row.task || ': rate the risk that remains with the safeguards in place.')::text);
    elsif v_row.residual_risk = 'high' then
      v_problems := array_append(v_problems, (v_row.task || ': the risk that remains is high. Add safeguards until it is medium or lower.')::text);
    elsif v_row.residual_risk = 'medium' and v_settings.medium_residual_needs_action and v_row.capa_id is null then
      v_problems := array_append(v_problems, (v_row.task || ': the risk that remains is medium. Open a corrective action for it.')::text);
    end if;
    if v_row.residual_risk is not null and v_row.initial_risk in ('high','medium') and cardinality(v_row.safeguard_ids) = 0 and nullif(btrim(coalesce(v_row.controls, '')), '') is null then
      v_problems := array_append(v_problems, (v_row.task || ': name the safeguards or other controls that bring the risk down.')::text);
    end if;
    -- ISO 13849-1: the risk graph is answered fully or not at all, and each safety function meets the PLr.
    v_parts := (v_row.pl_severity is not null)::integer + (v_row.pl_frequency is not null)::integer + (v_row.pl_avoidance is not null)::integer;
    if v_parts between 1 and 2 then
      v_problems := array_append(v_problems, (v_row.task || ': choose S, F and P to work out the required performance level, or clear them.')::text);
    end if;
    if v_row.required_pl is not null then
      for v_guard in
        select g.description, g.safeguard_type, g.performance_level
        from public.forge_machine_safeguards g
        where g.id = any (v_row.safeguard_ids) and public.forge_machine_safeguard_has_pl(g.safeguard_type)
        order by g.sort_order, g.description
      loop
        if v_guard.performance_level is null then
          v_problems := array_append(v_problems, (v_row.task || ': ' || v_guard.description || ' has no performance level recorded; this hazard needs PL ' || v_row.required_pl || ' or higher.')::text);
        elsif public.forge_machine_pl_rank(v_guard.performance_level) < public.forge_machine_pl_rank(v_row.required_pl) then
          v_problems := array_append(v_problems, (v_row.task || ': ' || v_guard.description || ' is PL ' || v_guard.performance_level || ', below the required PL ' || v_row.required_pl || '.')::text);
        end if;
      end loop;
    end if;
  end loop;
  return v_problems;
end;
$$;

-- ---------------------------------------------------------------------------
-- Corrective Action source types and the link back to the machine
-- ---------------------------------------------------------------------------

insert into public.forge_lookup_options (lookup_id, option_key, label, description, sort_order, is_active, is_core)
select d.id, v.option_key, v.label, v.description, v.sort_order, true, true
from (
  values
    ('machine_defect', 'Machine defect', 'Originated from a defect on a machine (Machine Safety).', 120),
    ('machine_hazard', 'Machine guarding assessment', 'Originated from a hazard in a guarding risk assessment (Machine Safety).', 121)
) as v(option_key, label, description, sort_order)
join public.forge_lookup_definitions d on d.lookup_key = 'corrective_actions.source_type'
on conflict (lookup_id, option_key) do update
set label = excluded.label, description = excluded.description, sort_order = excluded.sort_order, is_active = true;

-- Corrective Actions opened before this migration get the same machine link the app now writes.
insert into public.forge_record_links (organization_id, source_resource_type, source_resource_id, target_resource_type, target_resource_id, relationship_type, created_by)
select d.organization_id, 'machine', d.machine_id, 'corrective_action', d.capa_id, 'generated_capa', null::uuid
from public.forge_machine_defects d
where d.capa_id is not null
union
select h.organization_id, 'machine', a.machine_id, 'corrective_action', h.capa_id, 'generated_capa', null::uuid
from public.forge_machine_assessment_hazards h
join public.forge_machine_assessments a on a.id = h.assessment_id
where h.capa_id is not null
on conflict do nothing;

-- ---------------------------------------------------------------------------
-- Access
-- ---------------------------------------------------------------------------

do $$
declare
  v_fn text;
begin
  foreach v_fn in array array[
    'forge_machine_assessment_save(uuid, uuid, uuid, uuid, jsonb, jsonb)',
    'forge_machine_assessment_problems(uuid, uuid)'
  ]
  loop
    execute format('revoke all on function public.%s from public, anon, authenticated', v_fn);
    execute format('grant execute on function public.%s to service_role', v_fn);
  end loop;
end;
$$;
