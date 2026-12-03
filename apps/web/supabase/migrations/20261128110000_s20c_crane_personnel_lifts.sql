-- Port slice 20 follow-up: lifting personnel with a crane-suspended platform (OSHA 1926.1431).
--
-- A lift plan that lifts personnel (personnel_lift) is always a critical lift (slice 20). It now also needs:
--   (a)        a justification that conventional means of reaching the work area (ladder, scaffold, aerial lift) would
--              be more hazardous or are not possible;
--   (e)        the platform's details: rated capacity, empty weight and the most people it is rated for, and the people
--              (how many, their weight) and gear on this lift, within the platform's rating;
--   (j)        a proof test of the platform at 125% of its rated capacity, done before the lift (date and load);
--   (f)(1)(ii) the loaded platform and rigging at most 50% of the crane's rated capacity at the radius and
--              configuration (each crane's share in a tandem lift); the lift's load is the loaded platform;
--   (s)        a pre-lift meeting, and (h) a trial lift with the unoccupied platform on the day of the lift, recorded
--              on the approved plan (forge_lift_plan_record_personnel_step) before the lift is completed.
-- Sending the plan back to draft or changing it clears the day's meeting and trial lift.

alter table public.forge_lift_plans
  add column if not exists personnel_justification text check (char_length(personnel_justification) <= 2000),
  add column if not exists platform_description text check (char_length(platform_description) <= 500),
  add column if not exists platform_rated_capacity_lb numeric(10,1) check (platform_rated_capacity_lb > 0),
  add column if not exists platform_weight_lb numeric(10,1) check (platform_weight_lb > 0),
  add column if not exists platform_max_occupants integer check (platform_max_occupants between 1 and 20),
  add column if not exists platform_occupants integer check (platform_occupants between 1 and 20),
  add column if not exists occupant_weight_lb numeric(10,1) check (occupant_weight_lb > 0),
  add column if not exists platform_gear_weight_lb numeric(10,1) check (platform_gear_weight_lb >= 0),
  add column if not exists proof_test_on date,
  add column if not exists proof_test_load_lb numeric(10,1) check (proof_test_load_lb > 0),
  add column if not exists prelift_meeting_on date,
  add column if not exists prelift_meeting_notes text check (char_length(prelift_meeting_notes) <= 2000),
  add column if not exists prelift_meeting_by uuid references auth.users(id) on delete set null,
  add column if not exists trial_lift_on date,
  add column if not exists trial_lift_notes text check (char_length(trial_lift_notes) <= 2000),
  add column if not exists trial_lift_by uuid references auth.users(id) on delete set null;

-- Slice 20b, plus personnel lifting (1926.1431). day_problems: what must be recorded on the day before the lift is completed.
create or replace function public.forge_lift_plan_evaluate(p_organization_id uuid, p_lift_plan_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_plan public.forge_lift_plans;
  v_settings public.forge_crane_settings := public.forge_crane_settings_for(p_organization_id);
  v_tandem boolean;
  v_primary jsonb;
  v_secondary jsonb;
  v_crane_type text;
  v_capacity numeric;
  v_secondary_capacity numeric;
  v_problems text[] := '{}';
  v_reasons text[] := '{}';
  v_hook numeric;
  v_share numeric;
  v_gross numeric;
  v_primary_gross numeric;
  v_secondary_gross numeric;
  v_percent numeric;
  v_secondary_percent numeric;
  v_top_percent numeric;
  v_category text;
  v_rload numeric;
  v_legs integer;
  v_per_leg numeric;
  v_row record;
  v_eff numeric;
  v_req numeric;
  v_rigging jsonb := '[]'::jsonb;
  v_problem text;
  v_on date;
  v_platform_load numeric;
  v_personnel_total numeric;
  v_proof_needed numeric;
  v_day text[] := '{}';
begin
  select * into v_plan from public.forge_lift_plans where id = p_lift_plan_id and organization_id = p_organization_id;
  if not found then
    raise exception 'Lift plan not found.' using errcode = 'P0002';
  end if;
  v_on := coalesce(v_plan.lift_date, public.forge_crane_today(p_organization_id));
  v_tandem := v_plan.secondary_crane_id is not null;

  -- The lift
  if v_plan.lift_date is null then
    v_problems := array_append(v_problems, ('Enter the lift date.')::text);
  end if;
  if nullif(btrim(coalesce(v_plan.load_description, '')), '') is null then
    v_problems := array_append(v_problems, ('Describe the load.')::text);
  end if;
  if v_plan.load_weight_lb is null then
    v_problems := array_append(v_problems, ('Enter the load weight.')::text);
  end if;
  if v_plan.weight_source is null then
    v_problems := array_append(v_problems, ('Say how the load weight is known.')::text);
  end if;

  -- The crane(s)
  if v_plan.crane_id is null then
    v_problems := array_append(v_problems, ('Choose the crane.')::text);
  else
    v_primary := public.forge_lift_plan_crane_check(p_organization_id, v_plan.crane_id, v_plan.load_chart_id, v_plan.radius_ft, v_plan.capacity_at_radius_lb, v_on, 'crane');
    v_problems := v_problems || array(select jsonb_array_elements_text(v_primary->'problems'));
    v_capacity := (v_primary->>'capacity_lb')::numeric;
    v_crane_type := v_primary->>'crane_type';
  end if;
  if v_tandem then
    if v_plan.secondary_crane_id = v_plan.crane_id then
      v_problems := array_append(v_problems, ('The second crane must be a different crane.')::text);
    else
      v_secondary := public.forge_lift_plan_crane_check(p_organization_id, v_plan.secondary_crane_id, v_plan.secondary_load_chart_id, v_plan.secondary_radius_ft,
        v_plan.secondary_capacity_at_radius_lb, v_on, 'second crane');
      v_problems := v_problems || array(select jsonb_array_elements_text(v_secondary->'problems'));
      v_secondary_capacity := (v_secondary->>'capacity_lb')::numeric;
    end if;
  elsif v_plan.multi_crane then
    v_problems := array_append(v_problems, ('Choose the second crane for a multi-crane lift.')::text);
  end if;

  -- Load and capacity. In a tandem lift each crane carries its share of the hook load plus its own deductions.
  if v_plan.load_weight_lb is not null then
    v_hook := v_plan.load_weight_lb + coalesce(v_plan.rigging_weight_lb, 0);
    if v_tandem then
      v_share := coalesce(v_plan.primary_share_percent, 50);
      v_primary_gross := round(v_hook * v_share / 100 + coalesce(v_plan.deductions_lb, 0), 1);
      v_secondary_gross := round(v_hook * (100 - v_share) / 100 + coalesce(v_plan.secondary_deductions_lb, 0), 1);
      v_gross := v_primary_gross + v_secondary_gross;
    else
      v_primary_gross := v_hook + coalesce(v_plan.deductions_lb, 0);
      v_gross := v_primary_gross;
    end if;
    if v_capacity is not null then
      v_percent := trim_scale(round(v_primary_gross / v_capacity * 100, 1));
      if v_percent > 100 then
        v_problems := array_append(v_problems, (case when v_tandem then 'The crane''s share' else 'The lift' end
          || ' is ' || v_percent || '% of the crane''s capacity at that radius. More than 100% is never allowed.')::text);
      elsif v_tandem and v_percent > v_settings.tandem_max_percent then
        v_problems := array_append(v_problems, ('In a tandem lift each crane may carry at most ' || v_settings.tandem_max_percent
          || '% of its capacity. The crane''s share is ' || v_percent || '%.')::text);
      end if;
    end if;
    if v_tandem and v_secondary_capacity is not null then
      v_secondary_percent := trim_scale(round(v_secondary_gross / v_secondary_capacity * 100, 1));
      if v_secondary_percent > 100 then
        v_problems := array_append(v_problems, ('The second crane''s share is ' || v_secondary_percent || '% of its capacity at that radius. More than 100% is never allowed.')::text);
      elsif v_secondary_percent > v_settings.tandem_max_percent then
        v_problems := array_append(v_problems, ('In a tandem lift each crane may carry at most ' || v_settings.tandem_max_percent
          || '% of its capacity. The second crane''s share is ' || v_secondary_percent || '%.')::text);
      end if;
    end if;
  end if;
  v_top_percent := greatest(v_percent, v_secondary_percent);

  -- Critical?
  if v_top_percent is not null and v_top_percent >= v_settings.critical_lift_percent then
    v_reasons := array_append(v_reasons, (v_top_percent || '% of capacity (critical from ' || v_settings.critical_lift_percent || '%)')::text);
  end if;
  if v_plan.multi_crane or v_tandem then v_reasons := array_append(v_reasons, ('More than one crane')::text); end if;
  if v_plan.personnel_lift then v_reasons := array_append(v_reasons, ('Lifts personnel')::text); end if;
  if v_plan.over_occupied then v_reasons := array_append(v_reasons, ('Over occupied areas')::text); end if;
  if v_plan.blind_lift then v_reasons := array_append(v_reasons, ('Blind lift')::text); end if;
  if v_plan.power_line_distance_ft is not null and v_plan.power_line_distance_ft < v_settings.power_line_clearance_ft then
    v_reasons := array_append(v_reasons, ('Within ' || v_settings.power_line_clearance_ft || ' ft of power lines')::text);
    if nullif(btrim(coalesce(v_plan.power_line_measures, '')), '') is null then
      v_problems := array_append(v_problems, ('Describe the power line precautions: de-energized, a spotter, a proximity alarm or a range limiter (OSHA 1926.1408).')::text);
    end if;
  end if;
  if nullif(btrim(coalesce(v_plan.other_critical_reason, '')), '') is not null then
    v_reasons := array_append(v_reasons, (btrim(v_plan.other_critical_reason))::text);
  end if;
  v_category := case when cardinality(v_reasons) > 0 then 'critical' else 'standard' end;

  if v_category = 'critical' then
    if v_plan.weight_source = 'estimate' then
      v_problems := array_append(v_problems, ('A critical lift needs a verified load weight, not an estimate.')::text);
    end if;
    if v_plan.director_personnel_id is null then
      v_problems := array_append(v_problems, ('Name the lift director for a critical lift.')::text);
    end if;
    if nullif(btrim(coalesce(v_plan.steps, '')), '') is null then
      v_problems := array_append(v_problems, ('Write out the lift steps for a critical lift.')::text);
    end if;
  end if;

  -- Crew
  if v_plan.operator_personnel_id is null then
    v_problems := array_append(v_problems, ('Name the crane operator.')::text);
  elsif v_settings.require_qualified_crew then
    v_problem := public.forge_crane_qualification_problem(p_organization_id, v_plan.operator_personnel_id, 'operator', v_crane_type, v_on);
    if v_problem is not null then v_problems := array_append(v_problems, (v_problem)::text); end if;
  end if;
  if v_tandem then
    if v_plan.secondary_operator_personnel_id is null then
      v_problems := array_append(v_problems, ('Name the second crane''s operator.')::text);
    elsif v_plan.secondary_operator_personnel_id = v_plan.operator_personnel_id then
      v_problems := array_append(v_problems, ('Each crane needs its own operator.')::text);
    elsif v_settings.require_qualified_crew and v_secondary is not null then
      v_problem := public.forge_crane_qualification_problem(p_organization_id, v_plan.secondary_operator_personnel_id, 'operator', v_secondary->>'crane_type', v_on);
      if v_problem is not null then v_problems := array_append(v_problems, ('Second crane: ' || v_problem)::text); end if;
    end if;
  end if;
  if v_plan.rigger_personnel_id is null then
    v_problems := array_append(v_problems, ('Name the rigger.')::text);
  elsif v_settings.require_qualified_crew then
    v_problem := public.forge_crane_qualification_problem(p_organization_id, v_plan.rigger_personnel_id, 'rigger', null, v_on);
    if v_problem is not null then v_problems := array_append(v_problems, (v_problem)::text); end if;
  end if;
  if v_plan.blind_lift and v_plan.signal_personnel_id is null then
    v_problems := array_append(v_problems, ('A blind lift needs a signal person.')::text);
  end if;
  if v_plan.signal_personnel_id is not null then
    if v_plan.signal_personnel_id = v_plan.operator_personnel_id or v_plan.signal_personnel_id = v_plan.secondary_operator_personnel_id then
      v_problems := array_append(v_problems, ('The operator can''t also be the signal person.')::text);
    elsif v_settings.require_qualified_crew then
      v_problem := public.forge_crane_qualification_problem(p_organization_id, v_plan.signal_personnel_id, 'signal_person', null, v_on);
      if v_problem is not null then v_problems := array_append(v_problems, (v_problem)::text); end if;
    end if;
  end if;

  -- Personnel lifting with a platform (OSHA 1926.1431).
  if v_plan.personnel_lift then
    if nullif(btrim(coalesce(v_plan.personnel_justification, '')), '') is null then
      v_problems := array_append(v_problems, ('Explain why reaching the work area by conventional means (ladder, scaffold, aerial lift) would be more hazardous or is not possible (OSHA 1926.1431(a)).')::text);
    end if;
    if v_plan.platform_rated_capacity_lb is null then
      v_problems := array_append(v_problems, ('Enter the personnel platform''s rated capacity.')::text);
    end if;
    if v_plan.platform_weight_lb is null then
      v_problems := array_append(v_problems, ('Enter the weight of the empty personnel platform.')::text);
    end if;
    if v_plan.platform_max_occupants is null then
      v_problems := array_append(v_problems, ('Enter the most people the platform is rated for.')::text);
    end if;
    if v_plan.platform_occupants is null then
      v_problems := array_append(v_problems, ('Enter how many people ride the platform.')::text);
    elsif v_plan.platform_max_occupants is not null and v_plan.platform_occupants > v_plan.platform_max_occupants then
      v_problems := array_append(v_problems, ('The platform is rated for at most ' || v_plan.platform_max_occupants || ' people; this lift has ' || v_plan.platform_occupants || '.')::text);
    end if;
    if v_plan.occupant_weight_lb is null then
      v_problems := array_append(v_problems, ('Enter the weight of the people riding the platform.')::text);
    end if;
    v_platform_load := coalesce(v_plan.occupant_weight_lb, 0) + coalesce(v_plan.platform_gear_weight_lb, 0);
    if v_plan.platform_rated_capacity_lb is not null and v_plan.occupant_weight_lb is not null and v_platform_load > v_plan.platform_rated_capacity_lb then
      v_problems := array_append(v_problems, ('The people and gear (' || to_char(v_platform_load, 'FM999,999,990') || ' lb) are more than the platform''s rated capacity ('
        || to_char(v_plan.platform_rated_capacity_lb, 'FM999,999,990') || ' lb).')::text);
    end if;
    if v_plan.platform_weight_lb is not null and v_plan.occupant_weight_lb is not null then
      v_personnel_total := v_plan.platform_weight_lb + v_platform_load + coalesce(v_plan.rigging_weight_lb, 0);
    end if;
    if v_plan.platform_rated_capacity_lb is not null then
      v_proof_needed := ceil(v_plan.platform_rated_capacity_lb * 1.25);
    end if;
    if v_plan.proof_test_on is null or v_plan.proof_test_load_lb is null then
      v_problems := array_append(v_problems, ('Record the platform''s proof test (date and load): 125% of its rated capacity, held 5 minutes (OSHA 1926.1431(j)).')::text);
    else
      if v_proof_needed is not null and v_plan.proof_test_load_lb < v_proof_needed then
        v_problems := array_append(v_problems, ('The proof test load (' || to_char(v_plan.proof_test_load_lb, 'FM999,999,990') || ' lb) is less than 125% of the platform''s rated capacity ('
          || to_char(v_proof_needed, 'FM999,999,990') || ' lb).')::text);
      end if;
      if v_plan.proof_test_on > v_on then
        v_problems := array_append(v_problems, ('The platform''s proof test must be done before the lift.')::text);
      end if;
    end if;
    if v_percent is not null and v_percent > 50 then
      v_problems := array_append(v_problems, ('A personnel lift may use at most 50% of the crane''s capacity at the radius (OSHA 1926.1431(f)(1)(ii)). The loaded platform and rigging are ' || v_percent || '%.')::text);
    end if;
    if v_secondary_percent is not null and v_secondary_percent > 50 then
      v_problems := array_append(v_problems, ('A personnel lift may use at most 50% of each crane''s capacity at the radius (OSHA 1926.1431(f)(1)(ii)). The second crane''s share is ' || v_secondary_percent || '%.')::text);
    end if;
    -- On the day, before the lift is completed.
    if v_plan.prelift_meeting_on is null then
      v_day := array_append(v_day, ('Hold and record the pre-lift meeting with the operator, signal person, the people on the platform and the lift director (OSHA 1926.1431(s)).')::text);
    end if;
    if v_plan.trial_lift_on is null then
      v_day := array_append(v_day, ('Do and record the trial lift with the unoccupied platform, loaded at least to the planned weight (OSHA 1926.1431(h)).')::text);
    elsif v_plan.lift_date is not null and v_plan.trial_lift_on <> v_plan.lift_date then
      v_day := array_append(v_day, ('The trial lift must be on the day of the lift (' || to_char(v_plan.lift_date, 'FMMonth FMDD, YYYY') || '). Record it again.')::text);
    elsif v_plan.prelift_meeting_on is not null and v_plan.prelift_meeting_on > v_plan.trial_lift_on then
      v_day := array_append(v_day, ('The pre-lift meeting must come before the trial lift.')::text);
    end if;
  end if;

  -- Rigging (checked against the whole hook load, which covers either crane's share).
  select count(*) filter (where i.category = 'sling' and r.share = 'leg') into v_legs
  from public.forge_lift_plan_rigging r join public.forge_rigging_items i on i.id = r.rigging_item_id
  where r.lift_plan_id = v_plan.id;
  v_rload := coalesce(v_plan.load_weight_lb, 0) + coalesce(v_plan.rigging_weight_lb, 0);
  -- With 3 or more legs, assume only 2 carry the load (ASME B30.9 for non-equalized hitches).
  v_per_leg := v_rload / greatest(least(v_legs, 2), 1);

  if not exists (select 1 from public.forge_lift_plan_rigging where lift_plan_id = v_plan.id) then
    v_problems := array_append(v_problems, ('List the rigging gear for the lift.')::text);
  end if;

  for v_row in
    select r.*, i.tag_number, i.item_type, i.category, i.wll_lb, i.status as item_status, i.last_inspected_on
    from public.forge_lift_plan_rigging r join public.forge_rigging_items i on i.id = r.rigging_item_id
    where r.lift_plan_id = v_plan.id
    order by r.sort_order, i.tag_number
  loop
    if v_row.item_status <> 'in_service' then
      v_problems := array_append(v_problems, (v_row.tag_number || ' is ' || case when v_row.item_status = 'destroyed' then 'destroyed' else 'removed from service' end || '.')::text);
    end if;
    if v_row.last_inspected_on is null then
      v_problems := array_append(v_problems, (v_row.tag_number || ' has no inspection on record.')::text);
    elsif (v_row.last_inspected_on + make_interval(months => v_settings.rigging_inspection_months))::date < v_on then
      v_problems := array_append(v_problems, (v_row.tag_number || '''s inspection is overdue (last done ' || to_char(v_row.last_inspected_on, 'FMMonth FMDD, YYYY') || ').')::text);
    end if;
    if v_row.category = 'sling' and v_row.hitch = 'none' then
      v_problems := array_append(v_problems, ('Choose the hitch for ' || v_row.tag_number || '.')::text);
    end if;
    if v_row.category = 'sling' and coalesce(v_row.sling_angle_deg, 90) < 30 then
      v_problems := array_append(v_problems, (v_row.tag_number || ': sling angles under 30° are not allowed.')::text);
    end if;

    v_eff := public.forge_rigging_effective_wll(v_row.category, v_row.item_type, v_row.wll_lb, v_row.hitch, v_row.sling_angle_deg);
    v_req := ceil(case when v_row.share = 'full' or v_row.category = 'below_hook' then v_rload else v_per_leg end);
    if v_plan.load_weight_lb is not null and v_eff < v_req then
      v_problems := array_append(v_problems, (v_row.tag_number || ': rated ' || to_char(v_eff, 'FM999,999,990') || ' lb' ||
        case when v_row.category = 'sling' then ' in a ' || v_row.hitch || ' hitch at ' || coalesce(v_row.sling_angle_deg, 90) || '°' else '' end ||
        ', less than its share of the load (' || to_char(v_req, 'FM999,999,990') || ' lb).')::text);
    end if;
    v_rigging := v_rigging || jsonb_build_array(jsonb_build_object('rigging_item_id', v_row.rigging_item_id, 'tag_number', v_row.tag_number, 'effective_wll_lb', v_eff, 'required_lb', v_req));
  end loop;

  return jsonb_build_object(
    'gross_load_lb', v_gross,
    'percent_capacity', v_percent,
    'capacity_lb', v_capacity,
    'chart_capacity_lb', v_primary->'chart_capacity_lb',
    'chart_listed_lb', v_primary->'chart_listed_lb',
    'chart_deductions_lb', v_primary->'chart_deductions_lb',
    'chart_method', v_primary->'chart_method',
    'tandem', v_tandem,
    'primary_share_percent', case when v_tandem then v_share end,
    'primary_gross_lb', v_primary_gross,
    'secondary_gross_lb', v_secondary_gross,
    'secondary_capacity_lb', v_secondary_capacity,
    'secondary_chart_capacity_lb', v_secondary->'chart_capacity_lb',
    'secondary_percent_capacity', v_secondary_percent,
    'tandem_max_percent', v_settings.tandem_max_percent,
    'category', v_category,
    'critical_reasons', to_jsonb(v_reasons),
    'problems', to_jsonb(v_problems),
    'rigging', v_rigging,
    'legs', v_legs,
    'personnel_lift', v_plan.personnel_lift,
    'personnel_total_lb', v_personnel_total,
    'platform_load_lb', case when v_plan.personnel_lift then v_platform_load end,
    'proof_test_required_lb', v_proof_needed,
    'personnel_max_percent', 50,
    'day_problems', to_jsonb(v_day)
  );
end;
$$;


-- Slice 20b, plus the personnel platform (1926.1431). For a personnel lift the load is the loaded platform.
-- Create (p_lift_plan_id null) or change a draft lift plan, with its rigging: [{rigging_item_id, hitch, sling_angle_deg, share}].
-- A draft saves with details missing; submitting checks everything. When a load chart and radius are given, the
-- capacity is read from the chart (whatever was typed). Naming a second crane makes it a multi-crane lift.
create or replace function public.forge_lift_plan_save(p_organization_id uuid, p_actor_user_id uuid, p_lift_plan_id uuid, p_data jsonb, p_rigging jsonb)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_plan public.forge_lift_plans;
  v_id uuid := p_lift_plan_id;
  v_crane uuid := nullif(p_data->>'crane_id', '')::uuid;
  v_secondary uuid := nullif(p_data->>'secondary_crane_id', '')::uuid;
  v_chart uuid := nullif(p_data->>'load_chart_id', '')::uuid;
  v_secondary_chart uuid := nullif(p_data->>'secondary_load_chart_id', '')::uuid;
  v_radius numeric := nullif(p_data->>'radius_ft', '')::numeric;
  v_secondary_radius numeric := nullif(p_data->>'secondary_radius_ft', '')::numeric;
  v_capacity numeric := nullif(p_data->>'capacity_at_radius_lb', '')::numeric;
  v_secondary_capacity numeric := nullif(p_data->>'secondary_capacity_at_radius_lb', '')::numeric;
  v_share numeric := nullif(p_data->>'primary_share_percent', '')::numeric;
  v_location uuid;
  v_title text := nullif(btrim(coalesce(p_data->>'title', '')), '');
  v_year text := to_char(public.forge_crane_today(p_organization_id), 'YYYY');
  v_seq integer;
  v_number text;
  v_row jsonb;
  v_item public.forge_rigging_items;
  v_sort integer := 0;
  v_person uuid;
  v_key text;
  v_personnel boolean := coalesce((p_data->>'personnel_lift')::boolean, false);
  v_platform numeric := nullif(p_data->>'platform_weight_lb', '')::numeric;
  v_occupant_weight numeric := nullif(p_data->>'occupant_weight_lb', '')::numeric;
  v_gear numeric := nullif(p_data->>'platform_gear_weight_lb', '')::numeric;
  v_load numeric := nullif(p_data->>'load_weight_lb', '')::numeric;
begin
  perform set_config('forge.crane_workflow', 'on', true);

  if v_title is null then
    raise exception 'Give the lift a title.' using errcode = '22023';
  end if;
  if v_crane is not null then
    select a.location_id into v_location
    from public.forge_cranes c join public.forge_assets a on a.id = c.asset_id
    where c.id = v_crane and c.organization_id = p_organization_id;
    if not found then
      raise exception 'That crane is not in this company.' using errcode = '22023';
    end if;
  end if;
  if v_secondary is not null then
    if v_crane is null then
      raise exception 'Choose the first crane before the second.' using errcode = '22023';
    end if;
    if v_secondary = v_crane then
      raise exception 'The second crane must be a different crane.' using errcode = '22023';
    end if;
    if not exists (select 1 from public.forge_cranes where id = v_secondary and organization_id = p_organization_id) then
      raise exception 'That crane is not in this company.' using errcode = '22023';
    end if;
    if v_share is not null and (v_share < 1 or v_share > 99) then
      raise exception 'The first crane''s share of the load must be between 1%% and 99%%.' using errcode = '22023';
    end if;
  end if;
  if v_chart is not null and (v_crane is null or not exists (select 1 from public.forge_crane_load_charts where id = v_chart and crane_id = v_crane)) then
    raise exception 'That load chart is not for the crane chosen.' using errcode = '22023';
  end if;
  if v_secondary_chart is not null and (v_secondary is null or not exists (select 1 from public.forge_crane_load_charts where id = v_secondary_chart and crane_id = v_secondary)) then
    raise exception 'That load chart is not for the second crane.' using errcode = '22023';
  end if;
  foreach v_key in array array['operator_personnel_id','rigger_personnel_id','signal_personnel_id','director_personnel_id','secondary_operator_personnel_id'] loop
    v_person := nullif(p_data->>v_key, '')::uuid;
    if v_person is not null and not exists (select 1 from public.forge_personnel where id = v_person and organization_id = p_organization_id) then
      raise exception 'A crew member is not in this company.' using errcode = '22023';
    end if;
  end loop;
  if nullif(p_data->>'lift_date', '')::date < public.forge_crane_today(p_organization_id) then
    raise exception 'The lift date can''t be in the past.' using errcode = '22023';
  end if;

  if v_personnel and nullif(p_data->>'proof_test_on', '')::date > public.forge_crane_today(p_organization_id) then
    raise exception 'The proof test date can''t be in the future. Record the proof test once it is done.' using errcode = '22023';
  end if;
  -- A personnel lift's load is the loaded platform: the platform, the people and their gear.
  if v_personnel and v_platform is not null and v_occupant_weight is not null then
    v_load := v_platform + v_occupant_weight + coalesce(v_gear, 0);
  end if;

  -- The chart decides the capacity (null when the radius is off the chart; evaluate says why).
  if v_chart is not null then
    v_capacity := public.forge_crane_chart_capacity(v_chart, v_radius);
  end if;
  if v_secondary_chart is not null then
    v_secondary_capacity := public.forge_crane_chart_capacity(v_secondary_chart, v_secondary_radius);
  end if;

  if v_id is null then
    perform pg_advisory_xact_lock(hashtext('forge_lift_plan_number:' || p_organization_id::text));
    select coalesce(max(nullif(split_part(plan_number, '-', 3), '')::integer), 0) + 1 into v_seq
    from public.forge_lift_plans where organization_id = p_organization_id and plan_number like 'LP-' || v_year || '-%';
    v_number := 'LP-' || v_year || '-' || lpad(v_seq::text, 4, '0');
    insert into public.forge_lift_plans (organization_id, plan_number, title, planned_by)
    values (p_organization_id, v_number, v_title, p_actor_user_id)
    returning id into v_id;
    perform public.forge_crane_log(p_organization_id, null, null, null, v_id, 'created', 'Lift plan ' || v_number || ' started', p_actor_user_id);
  else
    select * into v_plan from public.forge_lift_plans where id = v_id and organization_id = p_organization_id for update;
    if not found then
      raise exception 'Lift plan not found.' using errcode = 'P0002';
    end if;
    if v_plan.status <> 'draft' then
      raise exception 'Only a draft lift plan can be changed. Send it back to draft first.' using errcode = '22023';
    end if;
  end if;

  update public.forge_lift_plans
  set crane_id = v_crane,
      location_id = v_location,
      title = left(v_title, 300),
      lift_date = nullif(p_data->>'lift_date', '')::date,
      load_description = nullif(btrim(coalesce(p_data->>'load_description', '')), ''),
      load_weight_lb = v_load,
      weight_source = nullif(p_data->>'weight_source', ''),
      rigging_weight_lb = nullif(p_data->>'rigging_weight_lb', '')::numeric,
      deductions_lb = nullif(p_data->>'deductions_lb', '')::numeric,
      radius_ft = v_radius,
      boom_length_ft = nullif(p_data->>'boom_length_ft', '')::numeric,
      load_chart_id = v_chart,
      capacity_at_radius_lb = v_capacity,
      secondary_crane_id = v_secondary,
      secondary_load_chart_id = case when v_secondary is not null then v_secondary_chart end,
      secondary_radius_ft = case when v_secondary is not null then v_secondary_radius end,
      secondary_boom_length_ft = case when v_secondary is not null then nullif(p_data->>'secondary_boom_length_ft', '')::numeric end,
      secondary_capacity_at_radius_lb = case when v_secondary is not null then v_secondary_capacity end,
      secondary_deductions_lb = case when v_secondary is not null then nullif(p_data->>'secondary_deductions_lb', '')::numeric end,
      primary_share_percent = case when v_secondary is not null then coalesce(v_share, 50) end,
      secondary_operator_personnel_id = case when v_secondary is not null then nullif(p_data->>'secondary_operator_personnel_id', '')::uuid end,
      crane_configuration = nullif(btrim(coalesce(p_data->>'crane_configuration', '')), ''),
      ground_conditions = nullif(btrim(coalesce(p_data->>'ground_conditions', '')), ''),
      wind_limit_mph = nullif(p_data->>'wind_limit_mph', '')::integer,
      exclusion_zone = nullif(btrim(coalesce(p_data->>'exclusion_zone', '')), ''),
      communication = nullif(p_data->>'communication', ''),
      steps = nullif(btrim(coalesce(p_data->>'steps', '')), ''),
      hazards = nullif(btrim(coalesce(p_data->>'hazards', '')), ''),
      multi_crane = coalesce((p_data->>'multi_crane')::boolean, false) or v_secondary is not null,
      personnel_lift = coalesce((p_data->>'personnel_lift')::boolean, false),
      over_occupied = coalesce((p_data->>'over_occupied')::boolean, false),
      blind_lift = coalesce((p_data->>'blind_lift')::boolean, false),
      power_line_distance_ft = nullif(p_data->>'power_line_distance_ft', '')::numeric,
      power_line_measures = nullif(btrim(coalesce(p_data->>'power_line_measures', '')), ''),
      other_critical_reason = nullif(btrim(coalesce(p_data->>'other_critical_reason', '')), ''),
      operator_personnel_id = nullif(p_data->>'operator_personnel_id', '')::uuid,
      rigger_personnel_id = nullif(p_data->>'rigger_personnel_id', '')::uuid,
      signal_personnel_id = nullif(p_data->>'signal_personnel_id', '')::uuid,
      director_personnel_id = nullif(p_data->>'director_personnel_id', '')::uuid,
      personnel_justification = case when v_personnel then nullif(btrim(coalesce(p_data->>'personnel_justification', '')), '') end,
      platform_description = case when v_personnel then nullif(btrim(coalesce(p_data->>'platform_description', '')), '') end,
      platform_rated_capacity_lb = case when v_personnel then nullif(p_data->>'platform_rated_capacity_lb', '')::numeric end,
      platform_weight_lb = case when v_personnel then v_platform end,
      platform_max_occupants = case when v_personnel then nullif(p_data->>'platform_max_occupants', '')::integer end,
      platform_occupants = case when v_personnel then nullif(p_data->>'platform_occupants', '')::integer end,
      occupant_weight_lb = case when v_personnel then v_occupant_weight end,
      platform_gear_weight_lb = case when v_personnel then v_gear end,
      proof_test_on = case when v_personnel then nullif(p_data->>'proof_test_on', '')::date end,
      proof_test_load_lb = case when v_personnel then nullif(p_data->>'proof_test_load_lb', '')::numeric end,
      -- The day's meeting and trial lift are recorded on the approved plan; changing the plan means doing them again.
      prelift_meeting_on = null, prelift_meeting_notes = null, prelift_meeting_by = null,
      trial_lift_on = null, trial_lift_notes = null, trial_lift_by = null,
      updated_at = now()
  where id = v_id;

  if p_rigging is not null then
    if jsonb_typeof(p_rigging) <> 'array' then
      raise exception 'Rigging must be a list.' using errcode = '22023';
    end if;
    delete from public.forge_lift_plan_rigging where lift_plan_id = v_id;
    for v_row in select * from jsonb_array_elements(p_rigging) loop
      select * into v_item from public.forge_rigging_items where id = nullif(v_row->>'rigging_item_id', '')::uuid and organization_id = p_organization_id;
      if not found then
        raise exception 'A rigging item is not in this company.' using errcode = '22023';
      end if;
      if exists (select 1 from public.forge_lift_plan_rigging where lift_plan_id = v_id and rigging_item_id = v_item.id) then
        raise exception '% is listed more than once.', v_item.tag_number using errcode = '22023';
      end if;
      v_sort := v_sort + 1;
      insert into public.forge_lift_plan_rigging (organization_id, lift_plan_id, rigging_item_id, hitch, sling_angle_deg, share, sort_order)
      values (
        p_organization_id, v_id, v_item.id,
        case when v_item.category = 'sling' then coalesce(nullif(v_row->>'hitch', ''), 'vertical') else 'none' end,
        case when v_item.category = 'sling' then coalesce(nullif(v_row->>'sling_angle_deg', '')::integer, 90) else null end,
        case when v_item.category = 'below_hook' then 'full' else coalesce(nullif(v_row->>'share', ''), 'leg') end,
        v_sort
      );
    end loop;
  end if;

  return v_id;
end;
$$;


-- Slice 20b, plus personnel lifts: completing needs the day's pre-lift meeting and trial lift.
-- submit / approve / return (to draft, with a reason) / complete / cancel (with a reason).
create or replace function public.forge_lift_plan_transition(p_organization_id uuid, p_lift_plan_id uuid, p_actor_user_id uuid, p_action text, p_note text default null)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_plan public.forge_lift_plans;
  v_settings public.forge_crane_settings := public.forge_crane_settings_for(p_organization_id);
  v_eval jsonb;
  v_problems text[];
  v_day text[];
  v_note text := nullif(btrim(coalesce(p_note, '')), '');
begin
  perform set_config('forge.crane_workflow', 'on', true);

  select * into v_plan from public.forge_lift_plans where id = p_lift_plan_id and organization_id = p_organization_id for update;
  if not found then
    raise exception 'Lift plan not found.' using errcode = 'P0002';
  end if;

  if p_action in ('submit','approve','complete') then
    v_eval := public.forge_lift_plan_evaluate(p_organization_id, v_plan.id);
    select coalesce(array_agg(value), '{}') into v_problems from jsonb_array_elements_text(v_eval->'problems');
    select coalesce(array_agg(value), '{}') into v_day from jsonb_array_elements_text(coalesce(v_eval->'day_problems', '[]'::jsonb));
  end if;

  if p_action = 'submit' then
    if v_plan.status <> 'draft' then
      raise exception 'Only a draft can be submitted.' using errcode = '22023';
    end if;
    if v_plan.lift_date < public.forge_crane_today(p_organization_id) then
      raise exception 'The lift date is in the past. Change it before submitting.' using errcode = '22023';
    end if;
    if cardinality(v_problems) > 0 then
      raise exception '%', v_problems[1] using errcode = '22023', detail = array_to_string(v_problems, E'\n');
    end if;
    update public.forge_lift_plans
    set status = 'submitted', submitted_by = p_actor_user_id, submitted_at = now(),
        gross_load_lb = (v_eval->>'gross_load_lb')::numeric, percent_capacity = (v_eval->>'percent_capacity')::numeric,
        capacity_at_radius_lb = coalesce((v_eval->>'capacity_lb')::numeric, capacity_at_radius_lb),
        primary_gross_lb = (v_eval->>'primary_gross_lb')::numeric, secondary_gross_lb = (v_eval->>'secondary_gross_lb')::numeric,
        secondary_capacity_at_radius_lb = case when secondary_crane_id is not null then coalesce((v_eval->>'secondary_capacity_lb')::numeric, secondary_capacity_at_radius_lb) end,
        secondary_percent_capacity = (v_eval->>'secondary_percent_capacity')::numeric,
        category = v_eval->>'category', critical_reasons = array(select jsonb_array_elements_text(v_eval->'critical_reasons')),
        return_reason = null, updated_at = now()
    where id = v_plan.id;
    perform public.forge_crane_log(p_organization_id, null, null, null, v_plan.id, 'submitted',
      'Submitted for approval (' || (v_eval->>'category') || ' lift, ' || coalesce(v_eval->>'percent_capacity', '?') || '% of capacity'
      || case when v_plan.secondary_crane_id is not null then '; second crane ' || coalesce(v_eval->>'secondary_percent_capacity', '?') || '%' else '' end || ')', p_actor_user_id);

  elsif p_action = 'approve' then
    if v_plan.status <> 'submitted' then
      raise exception 'Only a submitted plan can be approved.' using errcode = '22023';
    end if;
    if cardinality(v_problems) > 0 then
      raise exception '%', v_problems[1] using errcode = '22023', detail = array_to_string(v_problems, E'\n');
    end if;
    if p_actor_user_id is not null and p_actor_user_id in (v_plan.planned_by, v_plan.submitted_by) then
      if v_eval->>'category' = 'critical' then
        raise exception 'A critical lift must be approved by someone other than its planner.' using errcode = '42501';
      elsif not v_settings.allow_self_approve_standard then
        raise exception 'Lift plans must be approved by someone other than their planner.' using errcode = '42501';
      end if;
    end if;
    update public.forge_lift_plans
    set status = 'approved', approved_by = p_actor_user_id, approved_at = now(),
        gross_load_lb = (v_eval->>'gross_load_lb')::numeric, percent_capacity = (v_eval->>'percent_capacity')::numeric,
        capacity_at_radius_lb = coalesce((v_eval->>'capacity_lb')::numeric, capacity_at_radius_lb),
        primary_gross_lb = (v_eval->>'primary_gross_lb')::numeric, secondary_gross_lb = (v_eval->>'secondary_gross_lb')::numeric,
        secondary_capacity_at_radius_lb = case when secondary_crane_id is not null then coalesce((v_eval->>'secondary_capacity_lb')::numeric, secondary_capacity_at_radius_lb) end,
        secondary_percent_capacity = (v_eval->>'secondary_percent_capacity')::numeric,
        category = v_eval->>'category', critical_reasons = array(select jsonb_array_elements_text(v_eval->'critical_reasons')),
        updated_at = now()
    where id = v_plan.id;
    perform public.forge_crane_log(p_organization_id, null, null, null, v_plan.id, 'approved', 'Approved' || coalesce(': ' || v_note, ''), p_actor_user_id);

  elsif p_action = 'return' then
    if v_plan.status not in ('submitted','approved') then
      raise exception 'Only a submitted or approved plan can be sent back.' using errcode = '22023';
    end if;
    if v_note is null then
      raise exception 'Say why the plan is sent back.' using errcode = '22023';
    end if;
    update public.forge_lift_plans
    set status = 'draft', returned_by = p_actor_user_id, returned_at = now(), return_reason = left(v_note, 1000),
        approved_by = null, approved_at = null,
        prelift_meeting_on = null, prelift_meeting_notes = null, prelift_meeting_by = null,
        trial_lift_on = null, trial_lift_notes = null, trial_lift_by = null,
        updated_at = now()
    where id = v_plan.id;
    perform public.forge_crane_log(p_organization_id, null, null, null, v_plan.id, 'returned', 'Sent back to draft: ' || v_note, p_actor_user_id);

  elsif p_action = 'complete' then
    if v_plan.status <> 'approved' then
      raise exception 'Only an approved plan can be completed.' using errcode = '22023';
    end if;
    if v_plan.lift_date > public.forge_crane_today(p_organization_id) then
      raise exception 'The lift is planned for %. Complete it on the day.', to_char(v_plan.lift_date, 'FMMonth FMDD, YYYY') using errcode = '22023';
    end if;
    if cardinality(v_problems) > 0 then
      raise exception '%', v_problems[1] using errcode = '22023', detail = array_to_string(v_problems, E'\n');
    end if;
    if cardinality(v_day) > 0 then
      raise exception '%', v_day[1] using errcode = '22023', detail = array_to_string(v_day, E'\n');
    end if;
    if v_settings.require_frequent_inspection then
      if not public.forge_crane_shift_ready(p_organization_id, v_plan.crane_id) then
        raise exception 'Do a shift inspection of the crane today before completing the lift.' using errcode = '22023';
      end if;
      if v_plan.secondary_crane_id is not null and not public.forge_crane_shift_ready(p_organization_id, v_plan.secondary_crane_id) then
        raise exception 'Do a shift inspection of the second crane today before completing the lift.' using errcode = '22023';
      end if;
    end if;
    update public.forge_lift_plans
    set status = 'completed', completed_by = p_actor_user_id, completed_at = now(), completion_notes = left(v_note, 4000), updated_at = now()
    where id = v_plan.id;
    perform public.forge_crane_log(p_organization_id, null, null, null, v_plan.id, 'completed', 'Lift completed' || coalesce(': ' || v_note, ''), p_actor_user_id);
    perform public.forge_crane_log(p_organization_id, v_plan.crane_id, null, null, null, 'lift', 'Lift ' || v_plan.plan_number || ' completed: ' || v_plan.title, p_actor_user_id,
      null, jsonb_build_object('lift_plan_id', v_plan.id));
    if v_plan.secondary_crane_id is not null then
      perform public.forge_crane_log(p_organization_id, v_plan.secondary_crane_id, null, null, null, 'lift',
        'Tandem lift ' || v_plan.plan_number || ' completed (second crane): ' || v_plan.title, p_actor_user_id, null, jsonb_build_object('lift_plan_id', v_plan.id));
    end if;

  elsif p_action = 'cancel' then
    if v_plan.status in ('completed','canceled') then
      raise exception 'This plan is already %.', v_plan.status using errcode = '22023';
    end if;
    if v_note is null then
      raise exception 'Say why the lift is canceled.' using errcode = '22023';
    end if;
    update public.forge_lift_plans
    set status = 'canceled', canceled_by = p_actor_user_id, canceled_at = now(), cancel_reason = left(v_note, 1000), updated_at = now()
    where id = v_plan.id;
    perform public.forge_crane_log(p_organization_id, null, null, null, v_plan.id, 'canceled', 'Canceled: ' || v_note, p_actor_user_id);

  else
    raise exception 'Unknown action.' using errcode = '22023';
  end if;

  select * into v_plan from public.forge_lift_plans where id = p_lift_plan_id;
  return jsonb_build_object('status', v_plan.status, 'category', v_plan.category, 'percent_capacity', v_plan.percent_capacity,
    'secondary_percent_capacity', v_plan.secondary_percent_capacity);
end;
$$;


-- Record the day's pre-lift meeting (notes required: who took part and what was covered) or the trial lift (after the
-- meeting) on an approved personnel lift. p_on defaults to the company's today and can't be in the future.
create or replace function public.forge_lift_plan_record_personnel_step(
  p_organization_id uuid, p_lift_plan_id uuid, p_actor_user_id uuid, p_step text, p_on date default null, p_note text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_plan public.forge_lift_plans;
  v_today date := public.forge_crane_today(p_organization_id);
  v_on date := coalesce(p_on, public.forge_crane_today(p_organization_id));
  v_note text := nullif(btrim(coalesce(p_note, '')), '');
begin
  perform set_config('forge.crane_workflow', 'on', true);

  select * into v_plan from public.forge_lift_plans where id = p_lift_plan_id and organization_id = p_organization_id for update;
  if not found then
    raise exception 'Lift plan not found.' using errcode = 'P0002';
  end if;
  if not v_plan.personnel_lift then
    raise exception 'This lift does not lift personnel.' using errcode = '22023';
  end if;
  if v_plan.status <> 'approved' then
    raise exception 'Record the pre-lift meeting and trial lift once the plan is approved.' using errcode = '22023';
  end if;
  if v_on > v_today then
    raise exception 'The date can''t be in the future.' using errcode = '22023';
  end if;

  if p_step = 'meeting' then
    if v_note is null then
      raise exception 'Say who took part in the pre-lift meeting and what was covered.' using errcode = '22023';
    end if;
    update public.forge_lift_plans
    set prelift_meeting_on = v_on, prelift_meeting_notes = left(v_note, 2000), prelift_meeting_by = p_actor_user_id,
        trial_lift_on = case when trial_lift_on < v_on then null else trial_lift_on end,
        trial_lift_notes = case when trial_lift_on < v_on then null else trial_lift_notes end,
        trial_lift_by = case when trial_lift_on < v_on then null else trial_lift_by end,
        updated_at = now()
    where id = v_plan.id;
    perform public.forge_crane_log(p_organization_id, null, null, null, v_plan.id, 'personnel', 'Pre-lift meeting held ' || to_char(v_on, 'FMMonth FMDD, YYYY') || ': ' || v_note, p_actor_user_id);
  elsif p_step = 'trial_lift' then
    if v_plan.prelift_meeting_on is null then
      raise exception 'Record the pre-lift meeting first: it comes before the trial lift.' using errcode = '22023';
    end if;
    if v_on < v_plan.prelift_meeting_on then
      raise exception 'The trial lift can''t be before the pre-lift meeting.' using errcode = '22023';
    end if;
    update public.forge_lift_plans
    set trial_lift_on = v_on, trial_lift_notes = left(v_note, 2000), trial_lift_by = p_actor_user_id, updated_at = now()
    where id = v_plan.id;
    perform public.forge_crane_log(p_organization_id, null, null, null, v_plan.id, 'personnel', 'Trial lift done ' || to_char(v_on, 'FMMonth FMDD, YYYY') || coalesce(': ' || v_note, ''), p_actor_user_id);
  else
    raise exception 'Record the meeting or the trial lift.' using errcode = '22023';
  end if;

  select * into v_plan from public.forge_lift_plans where id = v_plan.id;
  return jsonb_build_object('prelift_meeting_on', v_plan.prelift_meeting_on, 'trial_lift_on', v_plan.trial_lift_on);
end;
$$;

do $$
declare
  v_fn text;
begin
  foreach v_fn in array array[
    'forge_lift_plan_evaluate(uuid, uuid)',
    'forge_lift_plan_save(uuid, uuid, uuid, jsonb, jsonb)',
    'forge_lift_plan_transition(uuid, uuid, uuid, text, text)',
    'forge_lift_plan_record_personnel_step(uuid, uuid, uuid, text, date, text)'
  ]
  loop
    execute format('revoke all on function public.%s from public, anon, authenticated', v_fn);
    execute format('grant execute on function public.%s to service_role', v_fn);
  end loop;
end;
$$;
