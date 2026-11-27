-- Port slice 20 follow-up: how load charts are read.
--
--   Interpolation: a company setting (chart_interpolation, default off) reads a chart by linear interpolation between
--   the two listed radii around the lift radius, rounded down to the pound. Off, the reading stays conservative: the
--   capacity at the next listed radius at or beyond the lift radius. Off the chart (beyond the last radius or inside
--   the first) is a problem either way.
--   Deductions: a chart may list deductions (a stowed or erected jib, an attachment, the hook block) as
--   [{label, weight_lb}]; their total is taken off every capacity read from the chart. Deductions that leave nothing
--   are a problem. The plan's own deductions (deductions_lb) are still added to the load as before.

alter table public.forge_crane_settings
  add column if not exists chart_interpolation boolean not null default false;

alter table public.forge_crane_load_charts
  add column if not exists deductions jsonb not null default '[]'::jsonb check (jsonb_typeof(deductions) = 'array');

create or replace function public.forge_crane_settings_for(p_organization_id uuid)
returns public.forge_crane_settings
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v public.forge_crane_settings;
begin
  select * into v from public.forge_crane_settings where organization_id = p_organization_id;
  if not found then
    v.organization_id := p_organization_id;
    v.periodic_months := 12;
    v.rigging_inspection_months := 12;
    v.employer_qualification_months := 36;
    v.critical_lift_percent := 75;
    v.power_line_clearance_ft := 20;
    v.require_qualified_crew := true;
    v.require_frequent_inspection := true;
    v.allow_self_approve_standard := true;
    v.critical_defect_out_of_service := true;
    v.expiry_notice_days := 30;
    v.tandem_max_percent := 75;
    v.chart_interpolation := false;
  end if;
  return v;
end;
$$;


-- The capacity listed at a radius: the next listed radius at or beyond it, or (p_interpolate) linear interpolation
-- between the listed radii either side, rounded down. Null when the radius is off the chart.
create or replace function public.forge_crane_chart_listed_capacity(p_load_chart_id uuid, p_radius_ft numeric, p_interpolate boolean)
returns numeric
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_lo record;
  v_hi record;
begin
  if p_radius_ft is null then
    return null;
  end if;
  select radius_ft, capacity_lb into v_hi from public.forge_crane_load_chart_points where load_chart_id = p_load_chart_id and radius_ft >= p_radius_ft order by radius_ft limit 1;
  select radius_ft, capacity_lb into v_lo from public.forge_crane_load_chart_points where load_chart_id = p_load_chart_id and radius_ft <= p_radius_ft order by radius_ft desc limit 1;
  if v_hi.radius_ft is null or v_lo.radius_ft is null then
    return null;
  end if;
  if not coalesce(p_interpolate, false) or v_hi.radius_ft = v_lo.radius_ft then
    return v_hi.capacity_lb;
  end if;
  return floor(v_lo.capacity_lb + (v_hi.capacity_lb - v_lo.capacity_lb) * (p_radius_ft - v_lo.radius_ft) / (v_hi.radius_ft - v_lo.radius_ft));
end;
$$;

-- The total of a chart's deductions.
create or replace function public.forge_crane_chart_deductions_lb(p_load_chart_id uuid)
returns numeric
language sql
stable
security definer
set search_path = public
as $$
  select coalesce(sum((d->>'weight_lb')::numeric), 0)
  from public.forge_crane_load_charts c, jsonb_array_elements(c.deductions) d
  where c.id = p_load_chart_id;
$$;

-- How a chart reads at a radius, by the company's method: {listed_lb, deductions_lb, capacity_lb, method}.
-- capacity_lb is the listed capacity less the deductions; null off the chart or when the deductions leave nothing.
create or replace function public.forge_crane_chart_reading(p_load_chart_id uuid, p_radius_ft numeric)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_org uuid;
  v_interpolate boolean;
  v_listed numeric;
  v_deductions numeric;
begin
  select organization_id into v_org from public.forge_crane_load_charts where id = p_load_chart_id;
  v_interpolate := (public.forge_crane_settings_for(v_org)).chart_interpolation;
  v_listed := public.forge_crane_chart_listed_capacity(p_load_chart_id, p_radius_ft, v_interpolate);
  v_deductions := public.forge_crane_chart_deductions_lb(p_load_chart_id);
  return jsonb_build_object(
    'listed_lb', v_listed,
    'deductions_lb', v_deductions,
    'capacity_lb', case when v_listed is not null and v_listed - v_deductions > 0 then v_listed - v_deductions end,
    'method', case when v_interpolate then 'interpolated' else 'next_radius' end
  );
end;
$$;

-- The chart's rated capacity at a radius (slice 20b's function, now by the company's method and less the deductions).
create or replace function public.forge_crane_chart_capacity(p_load_chart_id uuid, p_radius_ft numeric)
returns numeric
language sql
stable
security definer
set search_path = public
as $$
  select (public.forge_crane_chart_reading(p_load_chart_id, p_radius_ft)->>'capacity_lb')::numeric;
$$;

-- Slice 20b, plus the chart's deductions.
-- Create (p_load_chart_id null) or change a chart and replace its points: [{radius_ft, capacity_lb}].
create or replace function public.forge_crane_load_chart_save(
  p_organization_id uuid, p_actor_user_id uuid, p_load_chart_id uuid, p_crane_id uuid, p_data jsonb, p_points jsonb
)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_crane public.forge_cranes;
  v_chart public.forge_crane_load_charts;
  v_id uuid := p_load_chart_id;
  v_name text := nullif(btrim(coalesce(p_data->>'name', '')), '');
  v_point record;
  v_prev record;
  v_count integer := 0;
  v_in_use text;
  v_deductions jsonb := coalesce(p_data->'deductions', '[]'::jsonb);
  v_deduction jsonb;
  v_clean jsonb := '[]'::jsonb;
  v_label text;
  v_weight numeric;
begin
  perform set_config('forge.crane_workflow', 'on', true);

  if v_id is not null then
    select * into v_chart from public.forge_crane_load_charts where id = v_id and organization_id = p_organization_id for update;
    if not found then
      raise exception 'Load chart not found.' using errcode = 'P0002';
    end if;
    if v_chart.archived_at is not null then
      raise exception 'This load chart is archived. Restore it before changing it.' using errcode = '22023';
    end if;
    v_in_use := public.forge_crane_chart_in_use(v_id);
    if v_in_use is not null then
      raise exception 'This load chart is on a submitted or approved lift plan (%). Send the plan back to draft first.', v_in_use using errcode = '22023';
    end if;
    p_crane_id := v_chart.crane_id;
  end if;

  select * into v_crane from public.forge_cranes where id = p_crane_id and organization_id = p_organization_id;
  if not found then
    raise exception 'Crane not found.' using errcode = 'P0002';
  end if;
  if v_name is null then
    raise exception 'Name the configuration this chart is for.' using errcode = '22023';
  end if;
  if exists (
    select 1 from public.forge_crane_load_charts
    where crane_id = v_crane.id and archived_at is null and lower(name) = lower(v_name) and id is distinct from v_id
  ) then
    raise exception 'This crane already has a load chart named "%".', v_name using errcode = '23505';
  end if;
  if p_points is null or jsonb_typeof(p_points) <> 'array' then
    raise exception 'List the chart''s radius and capacity points.' using errcode = '22023';
  end if;
  if jsonb_array_length(p_points) < 2 then
    raise exception 'A load chart needs at least two radius points.' using errcode = '22023';
  end if;
  if jsonb_array_length(p_points) > 200 then
    raise exception 'A load chart can have at most 200 points.' using errcode = '22023';
  end if;

  for v_point in
    select nullif(p->>'radius_ft', '')::numeric as radius_ft, nullif(p->>'capacity_lb', '')::numeric as capacity_lb
    from jsonb_array_elements(p_points) p
    order by 1 nulls first, 2
  loop
    if v_point.radius_ft is null or v_point.radius_ft <= 0 or v_point.capacity_lb is null or v_point.capacity_lb <= 0 then
      raise exception 'Every point needs a radius and a capacity above zero.' using errcode = '22023';
    end if;
    if v_point.radius_ft > 1000 then
      raise exception 'A radius can''t be more than 1,000 ft.' using errcode = '22023';
    end if;
    if v_point.capacity_lb > v_crane.rated_capacity_lb then
      raise exception 'The capacity at % ft (% lb) is more than the crane''s rated capacity (% lb).',
        trim_scale(v_point.radius_ft), to_char(v_point.capacity_lb, 'FM999,999,990'), to_char(v_crane.rated_capacity_lb, 'FM999,999,990') using errcode = '22023';
    end if;
    if v_crane.max_radius_ft is not null and v_point.radius_ft > v_crane.max_radius_ft then
      raise exception 'The radius % ft is beyond the crane''s maximum (% ft).', trim_scale(v_point.radius_ft), trim_scale(v_crane.max_radius_ft) using errcode = '22023';
    end if;
    if v_count > 0 then
      if v_point.radius_ft = v_prev.radius_ft then
        raise exception 'The radius % ft is listed twice.', trim_scale(v_point.radius_ft) using errcode = '22023';
      end if;
      if v_point.capacity_lb > v_prev.capacity_lb then
        raise exception 'Capacity can''t go up as the radius gets longer (% ft: % lb after % lb at % ft). Check the chart.',
          trim_scale(v_point.radius_ft), to_char(v_point.capacity_lb, 'FM999,999,990'), to_char(v_prev.capacity_lb, 'FM999,999,990'), trim_scale(v_prev.radius_ft) using errcode = '22023';
      end if;
    end if;
    v_prev := v_point;
    v_count := v_count + 1;
  end loop;

  -- Deductions: [{label, weight_lb}] taken off every capacity read from the chart (jib, attachments, hook block).
  if jsonb_typeof(v_deductions) <> 'array' then
    raise exception 'Deductions must be a list.' using errcode = '22023';
  end if;
  if jsonb_array_length(v_deductions) > 20 then
    raise exception 'A load chart can have at most 20 deductions.' using errcode = '22023';
  end if;
  for v_deduction in select * from jsonb_array_elements(v_deductions) loop
    v_label := nullif(btrim(coalesce(v_deduction->>'label', '')), '');
    v_weight := nullif(v_deduction->>'weight_lb', '')::numeric;
    if v_label is null then
      raise exception 'Say what each deduction is for (for example "Stowed jib").' using errcode = '22023';
    end if;
    if v_weight is null or v_weight <= 0 or v_weight > 1000000 then
      raise exception 'The deduction "%" needs a weight above zero.', left(v_label, 100) using errcode = '22023';
    end if;
    v_clean := v_clean || jsonb_build_array(jsonb_build_object('label', left(v_label, 100), 'weight_lb', v_weight));
  end loop;

  if v_id is null then
    insert into public.forge_crane_load_charts (organization_id, crane_id, name, created_by, updated_by)
    values (p_organization_id, v_crane.id, left(v_name, 200), p_actor_user_id, p_actor_user_id)
    returning id into v_id;
  end if;

  update public.forge_crane_load_charts
  set name = left(v_name, 200),
      boom_length_ft = nullif(p_data->>'boom_length_ft', '')::numeric,
      counterweight_lb = nullif(p_data->>'counterweight_lb', '')::numeric,
      outriggers = nullif(btrim(coalesce(p_data->>'outriggers', '')), ''),
      notes = nullif(btrim(coalesce(p_data->>'notes', '')), ''),
      deductions = v_clean,
      updated_by = p_actor_user_id,
      updated_at = now()
  where id = v_id;

  delete from public.forge_crane_load_chart_points where load_chart_id = v_id;
  insert into public.forge_crane_load_chart_points (organization_id, load_chart_id, radius_ft, capacity_lb)
  select p_organization_id, v_id, (p->>'radius_ft')::numeric, (p->>'capacity_lb')::numeric
  from jsonb_array_elements(p_points) p;

  perform public.forge_crane_log(
    p_organization_id, v_crane.id, null, null, null, 'load_chart',
    case when p_load_chart_id is null then 'Load chart added: ' else 'Load chart updated: ' end || v_name || ' (' || v_count || ' points)',
    p_actor_user_id, null, jsonb_build_object('load_chart_id', v_id)
  );

  return v_id;
end;
$$;


-- Slice 20b, with the chart read by the company's method (next listed radius or interpolated) less the chart's deductions.
-- One crane's side of a lift: is it usable on p_on, and what is its capacity at the radius (from the chart when one
-- is named)? p_label is 'crane' or 'second crane'; the messages read "The crane ..." / "The second crane ...".
create or replace function public.forge_lift_plan_crane_check(
  p_organization_id uuid, p_crane_id uuid, p_load_chart_id uuid, p_radius_ft numeric, p_entered_capacity_lb numeric, p_on date, p_label text
)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_settings public.forge_crane_settings := public.forge_crane_settings_for(p_organization_id);
  v_crane public.forge_cranes;
  v_asset public.forge_assets;
  v_chart public.forge_crane_load_charts;
  v_group text;
  v_the text := 'The ' || p_label;
  v_problems text[] := '{}';
  v_capacity numeric := p_entered_capacity_lb;
  v_chart_capacity numeric;
  v_min numeric;
  v_max numeric;
  v_reading jsonb;
begin
  select * into v_crane from public.forge_cranes where id = p_crane_id and organization_id = p_organization_id;
  if not found then
    return jsonb_build_object('problems', jsonb_build_array('Choose the ' || p_label || '.'), 'capacity_lb', null, 'crane_type', null);
  end if;
  select * into v_asset from public.forge_assets where id = v_crane.asset_id;
  v_group := public.forge_crane_group(v_crane.crane_type);

  if v_asset.retired_at is not null or v_asset.status = 'retired' then
    v_problems := array_append(v_problems, (v_the || ' is retired.')::text);
  elsif v_asset.status = 'out_of_service' then
    v_problems := array_append(v_problems, (v_the || ' is out of service.')::text);
  elsif v_asset.status <> 'active' then
    v_problems := array_append(v_problems, (v_the || ' is not in service.')::text);
  end if;
  if v_crane.periodic_inspected_on is null then
    v_problems := array_append(v_problems, (v_the || ' has no periodic (annual) inspection on record.')::text);
  elsif (v_crane.periodic_inspected_on + make_interval(months => v_settings.periodic_months))::date < p_on then
    v_problems := array_append(v_problems, (v_the || '''s periodic inspection is overdue (last done ' || to_char(v_crane.periodic_inspected_on, 'FMMonth FMDD, YYYY') || ').')::text);
  end if;
  if v_group in ('mobile','tower') and p_radius_ft is null then
    v_problems := array_append(v_problems, (case when p_label = 'crane' then 'Enter the lift radius.' else 'Enter the ' || p_label || '''s radius.' end)::text);
  end if;
  if v_crane.max_radius_ft is not null and p_radius_ft > v_crane.max_radius_ft then
    v_problems := array_append(v_problems, (case when p_label = 'crane' then 'The radius' else 'The ' || p_label || '''s radius' end
      || ' is beyond the ' || p_label || '''s maximum (' || trim_scale(v_crane.max_radius_ft) || ' ft).')::text);
  end if;

  if p_load_chart_id is not null then
    select * into v_chart from public.forge_crane_load_charts where id = p_load_chart_id and organization_id = p_organization_id;
    if not found or v_chart.crane_id <> v_crane.id then
      v_problems := array_append(v_problems, ('The load chart chosen is not for the ' || p_label || '.')::text);
      v_capacity := null;
    elsif v_chart.archived_at is not null then
      v_problems := array_append(v_problems, ('The load chart "' || v_chart.name || '" is archived. Choose a current chart for the ' || p_label || '.')::text);
      v_capacity := null;
    elsif p_radius_ft is null then
      v_problems := array_append(v_problems, ('Enter the ' || case when p_label = 'crane' then 'lift' else p_label || '''s' end || ' radius to read the load chart.')::text);
      v_capacity := null;
    else
      select min(radius_ft), max(radius_ft) into v_min, v_max from public.forge_crane_load_chart_points where load_chart_id = v_chart.id;
      v_reading := public.forge_crane_chart_reading(v_chart.id, p_radius_ft);
      v_chart_capacity := (v_reading->>'capacity_lb')::numeric;
      if p_radius_ft > v_max then
        v_problems := array_append(v_problems, ('The radius (' || trim_scale(p_radius_ft) || ' ft) is beyond the load chart "' || v_chart.name || '" (up to ' || trim_scale(v_max) || ' ft).')::text);
      elsif p_radius_ft < v_min then
        v_problems := array_append(v_problems, ('The radius (' || trim_scale(p_radius_ft) || ' ft) is inside the minimum radius of the load chart "' || v_chart.name || '" (' || trim_scale(v_min) || ' ft).')::text);
      elsif v_chart_capacity is null then
        v_problems := array_append(v_problems, ('The deductions on the load chart "' || v_chart.name || '" (' || to_char((v_reading->>'deductions_lb')::numeric, 'FM999,999,990')
          || ' lb) leave no capacity at ' || trim_scale(p_radius_ft) || ' ft.')::text);
      end if;
      v_capacity := v_chart_capacity;
    end if;
  elsif v_capacity is null then
    v_problems := array_append(v_problems, ('Choose a load chart, or enter the ' || p_label || '''s rated capacity for this configuration and radius.')::text);
  elsif v_capacity > v_crane.rated_capacity_lb then
    v_problems := array_append(v_problems, ('The capacity at the radius can''t be more than the ' || p_label || '''s rated capacity (' || to_char(v_crane.rated_capacity_lb, 'FM999,999,990') || ' lb).')::text);
  end if;

  return jsonb_build_object(
    'problems', to_jsonb(v_problems),
    'capacity_lb', v_capacity,
    'chart_capacity_lb', v_chart_capacity,
    'chart_listed_lb', v_reading->'listed_lb',
    'chart_deductions_lb', v_reading->'deductions_lb',
    'chart_method', v_reading->'method',
    'crane_type', v_crane.crane_type
  );
end;
$$;


do $$
declare
  v_fn text;
begin
  foreach v_fn in array array[
    'forge_crane_settings_for(uuid)',
    'forge_crane_chart_listed_capacity(uuid, numeric, boolean)',
    'forge_crane_chart_deductions_lb(uuid)',
    'forge_crane_chart_reading(uuid, numeric)',
    'forge_crane_chart_capacity(uuid, numeric)',
    'forge_crane_load_chart_save(uuid, uuid, uuid, uuid, jsonb, jsonb)',
    'forge_lift_plan_crane_check(uuid, uuid, uuid, numeric, numeric, date, text)'
  ]
  loop
    execute format('revoke all on function public.%s from public, anon, authenticated', v_fn);
    execute format('grant execute on function public.%s to service_role', v_fn);
  end loop;
end;
$$;
