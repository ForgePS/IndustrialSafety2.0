-- Port slice 20 follow-up: crane load charts and tandem (two-crane) lifts.
--
-- Load charts: a crane keeps one or more charts (one per configuration: boom length, counterweight, outriggers),
-- each a list of radius -> rated capacity points. A lift plan that names a chart reads the capacity from it instead
-- of a typed number. The reading is conservative: the capacity at the next listed radius at or beyond the lift
-- radius, never interpolated upward. A radius beyond the chart, or inside its minimum radius, is a problem.
--
-- Tandem lifts: a plan may name a second crane (with its own chart or capacity, radius, deductions and operator)
-- and the share of the hook load the first crane carries. Each crane's share is checked against its own capacity
-- and against the tandem limit (default 75% of capacity, ASME B30.5 practice); a tandem lift is always a multi-crane,
-- critical lift; both cranes need a shift inspection on the day before the lift is completed.

-- ---------------------------------------------------------------------------
-- Settings
-- ---------------------------------------------------------------------------

alter table public.forge_crane_settings
  add column if not exists tandem_max_percent integer not null default 75 check (tandem_max_percent between 50 and 100);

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
  end if;
  return v;
end;
$$;

-- ---------------------------------------------------------------------------
-- Load charts
-- ---------------------------------------------------------------------------

create table if not exists public.forge_crane_load_charts (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  crane_id uuid not null references public.forge_cranes(id) on delete cascade,
  -- The configuration this chart is for, e.g. "Main boom 110 ft, full counterweight, outriggers fully extended".
  name text not null check (char_length(name) between 1 and 200),
  boom_length_ft numeric(7,1) check (boom_length_ft > 0),
  counterweight_lb numeric(12,1) check (counterweight_lb >= 0),
  outriggers text check (char_length(outriggers) <= 200),
  -- Where the numbers came from (manufacturer chart number, page) and anything else the planner should know.
  notes text check (char_length(notes) <= 2000),
  archived_at timestamptz,
  created_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_by uuid references auth.users(id) on delete set null,
  updated_at timestamptz not null default now()
);

create unique index if not exists forge_crane_load_charts_name_idx on public.forge_crane_load_charts (crane_id, lower(name)) where archived_at is null;
create index if not exists forge_crane_load_charts_crane_idx on public.forge_crane_load_charts (organization_id, crane_id);

create table if not exists public.forge_crane_load_chart_points (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  load_chart_id uuid not null references public.forge_crane_load_charts(id) on delete cascade,
  radius_ft numeric(7,1) not null check (radius_ft > 0),
  capacity_lb numeric(12,1) not null check (capacity_lb > 0),
  unique (load_chart_id, radius_ft)
);

-- The chart's rated capacity at a radius: the capacity at the first listed radius at or beyond it (never
-- interpolated upward). Null when the radius is beyond the chart or inside its minimum radius.
create or replace function public.forge_crane_chart_capacity(p_load_chart_id uuid, p_radius_ft numeric)
returns numeric
language sql
stable
security definer
set search_path = public
as $$
  select case
    when p_radius_ft is null then null
    when p_radius_ft < (select min(radius_ft) from public.forge_crane_load_chart_points where load_chart_id = p_load_chart_id) then null
    else (select capacity_lb from public.forge_crane_load_chart_points where load_chart_id = p_load_chart_id and radius_ft >= p_radius_ft order by radius_ft limit 1)
  end;
$$;

-- Lift plans name a chart (and, for a tandem lift, a second crane with its own chart).
alter table public.forge_lift_plans
  add column if not exists load_chart_id uuid references public.forge_crane_load_charts(id) on delete set null,
  add column if not exists secondary_crane_id uuid references public.forge_cranes(id) on delete set null,
  add column if not exists secondary_load_chart_id uuid references public.forge_crane_load_charts(id) on delete set null,
  add column if not exists secondary_radius_ft numeric(7,1) check (secondary_radius_ft > 0),
  add column if not exists secondary_boom_length_ft numeric(7,1) check (secondary_boom_length_ft > 0),
  add column if not exists secondary_capacity_at_radius_lb numeric(12,1) check (secondary_capacity_at_radius_lb > 0),
  add column if not exists secondary_deductions_lb numeric(12,1) check (secondary_deductions_lb >= 0),
  -- The share of the hook load (load + rigging) the first crane carries; the second crane carries the rest.
  add column if not exists primary_share_percent numeric(4,1) check (primary_share_percent between 1 and 99),
  add column if not exists secondary_operator_personnel_id uuid references public.forge_personnel(id) on delete set null,
  -- Worked out when submitted (and again when approved), like gross_load_lb / percent_capacity.
  add column if not exists primary_gross_lb numeric(12,1),
  add column if not exists secondary_gross_lb numeric(12,1),
  add column if not exists secondary_percent_capacity numeric(6,1);

create index if not exists forge_lift_plans_secondary_crane_idx on public.forge_lift_plans (secondary_crane_id, lift_date desc) where secondary_crane_id is not null;

-- The lift plans (other than drafts, completed and canceled) that rely on a chart, which then can't change.
create or replace function public.forge_crane_chart_in_use(p_load_chart_id uuid)
returns text
language sql
stable
security definer
set search_path = public
as $$
  select string_agg(plan_number, ', ' order by plan_number)
  from public.forge_lift_plans
  where status in ('submitted','approved') and (load_chart_id = p_load_chart_id or secondary_load_chart_id = p_load_chart_id);
$$;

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

create or replace function public.forge_crane_load_chart_archive(p_organization_id uuid, p_actor_user_id uuid, p_load_chart_id uuid, p_archive boolean)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_chart public.forge_crane_load_charts;
  v_in_use text;
begin
  perform set_config('forge.crane_workflow', 'on', true);

  select * into v_chart from public.forge_crane_load_charts where id = p_load_chart_id and organization_id = p_organization_id for update;
  if not found then
    raise exception 'Load chart not found.' using errcode = 'P0002';
  end if;
  if p_archive then
    if v_chart.archived_at is not null then
      return;
    end if;
    v_in_use := public.forge_crane_chart_in_use(v_chart.id);
    if v_in_use is not null then
      raise exception 'This load chart is on a submitted or approved lift plan (%). Send the plan back to draft first.', v_in_use using errcode = '22023';
    end if;
    update public.forge_crane_load_charts set archived_at = now(), updated_by = p_actor_user_id, updated_at = now() where id = v_chart.id;
  else
    if v_chart.archived_at is null then
      return;
    end if;
    if exists (select 1 from public.forge_crane_load_charts where crane_id = v_chart.crane_id and archived_at is null and lower(name) = lower(v_chart.name)) then
      raise exception 'This crane already has a load chart named "%".', v_chart.name using errcode = '23505';
    end if;
    update public.forge_crane_load_charts set archived_at = null, updated_by = p_actor_user_id, updated_at = now() where id = v_chart.id;
  end if;

  perform public.forge_crane_log(
    p_organization_id, v_chart.crane_id, null, null, null, 'load_chart',
    case when p_archive then 'Load chart archived: ' else 'Load chart restored: ' end || v_chart.name,
    p_actor_user_id, null, jsonb_build_object('load_chart_id', v_chart.id)
  );
end;
$$;

-- ---------------------------------------------------------------------------
-- Lift plans: chart and second crane
-- ---------------------------------------------------------------------------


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
      v_chart_capacity := public.forge_crane_chart_capacity(v_chart.id, p_radius_ft);
      if p_radius_ft > v_max then
        v_problems := array_append(v_problems, ('The radius (' || trim_scale(p_radius_ft) || ' ft) is beyond the load chart "' || v_chart.name || '" (up to ' || trim_scale(v_max) || ' ft).')::text);
      elsif p_radius_ft < v_min then
        v_problems := array_append(v_problems, ('The radius (' || trim_scale(p_radius_ft) || ' ft) is inside the minimum radius of the load chart "' || v_chart.name || '" (' || trim_scale(v_min) || ' ft).')::text);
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
    'crane_type', v_crane.crane_type
  );
end;
$$;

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
    'legs', v_legs
  );
end;
$$;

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
      load_weight_lb = nullif(p_data->>'load_weight_lb', '')::numeric,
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

-- Whether a crane had a clean shift inspection today: the latest frequent inspection is today, took nothing out of
-- service, found no critical defect, and came after the crane's last change of service status.
create or replace function public.forge_crane_shift_ready(p_organization_id uuid, p_crane_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1
    from (
      select i.* from public.forge_crane_inspections i
      where i.crane_id = p_crane_id and i.organization_id = p_organization_id and i.kind = 'frequent'
      order by i.performed_at desc
      limit 1
    ) i
    join public.forge_cranes c on c.id = i.crane_id
    where i.inspected_on = public.forge_crane_today(p_organization_id) and not i.took_out_of_service
      and not exists (select 1 from public.forge_crane_defects d where d.inspection_id = i.id and d.critical)
      and i.performed_at > coalesce((select max(h.changed_at) from public.forge_asset_status_history h where h.asset_id = c.asset_id), '-infinity'::timestamptz)
  );
$$;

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
        approved_by = null, approved_at = null, updated_at = now()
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

-- ---------------------------------------------------------------------------
-- Guards
-- ---------------------------------------------------------------------------

-- As in slice 20, plus chart points replaced inside the workflow.
create or replace function public.forge_crane_workflow_guard()
returns trigger
language plpgsql
set search_path = public
as $$
declare
  v_name text := replace(replace(replace(tg_table_name, 'forge_crane_', ''), 'forge_', ''), '_', ' ');
begin
  if tg_op = 'DELETE' then
    if pg_trigger_depth() > 1 then
      return old;
    end if;
    if tg_table_name in ('forge_lift_plan_rigging','forge_crane_load_chart_points') and coalesce(current_setting('forge.crane_workflow', true), '') = 'on' then
      return old;
    end if;
    raise exception '% records can''t be deleted.', initcap(v_name) using errcode = '42501';
  end if;
  -- ON DELETE SET NULL from personnel, incidents, cranes and maintenance arrives from a foreign-key trigger.
  if tg_op = 'UPDATE' and pg_trigger_depth() > 1 then
    return new;
  end if;
  if coalesce(current_setting('forge.crane_workflow', true), '') <> 'on' then
    raise exception 'Use the cranes & rigging workflow to change %.', v_name using errcode = '42501';
  end if;
  if tg_op = 'UPDATE' and new.organization_id is distinct from old.organization_id then
    raise exception 'A record can''t move to another company.' using errcode = '42501';
  end if;
  return new;
end;
$$;

-- Company checks for the new tables and lift plan columns (the slice 20 checks still run in forge_crane_company_guard).
create or replace function public.forge_crane_chart_company_guard()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if tg_table_name = 'forge_crane_load_charts' then
    if not exists (select 1 from public.forge_cranes where id = new.crane_id and organization_id = new.organization_id) then
      raise exception 'The crane belongs to another company.' using errcode = '42501';
    end if;
    if tg_op = 'UPDATE' and new.crane_id <> old.crane_id then
      raise exception 'A load chart can''t move to another crane.' using errcode = '42501';
    end if;
  elsif tg_table_name = 'forge_crane_load_chart_points' then
    if not exists (select 1 from public.forge_crane_load_charts where id = new.load_chart_id and organization_id = new.organization_id) then
      raise exception 'Links stay inside one company.' using errcode = '42501';
    end if;
  elsif tg_table_name = 'forge_lift_plans' then
    if (new.secondary_crane_id is not null and not exists (select 1 from public.forge_cranes where id = new.secondary_crane_id and organization_id = new.organization_id))
       or (new.load_chart_id is not null and not exists (select 1 from public.forge_crane_load_charts where id = new.load_chart_id and organization_id = new.organization_id))
       or (new.secondary_load_chart_id is not null and not exists (select 1 from public.forge_crane_load_charts where id = new.secondary_load_chart_id and organization_id = new.organization_id))
       or (new.secondary_operator_personnel_id is not null and not exists (select 1 from public.forge_personnel where id = new.secondary_operator_personnel_id and organization_id = new.organization_id)) then
      raise exception 'Links stay inside one company.' using errcode = '42501';
    end if;
  end if;
  return new;
end;
$$;

drop trigger if exists forge_crane_load_charts_guard on public.forge_crane_load_charts;
create trigger forge_crane_load_charts_guard before insert or update or delete on public.forge_crane_load_charts
for each row execute function public.forge_crane_workflow_guard();

drop trigger if exists forge_crane_load_charts_company on public.forge_crane_load_charts;
create trigger forge_crane_load_charts_company before insert or update on public.forge_crane_load_charts
for each row execute function public.forge_crane_chart_company_guard();

drop trigger if exists forge_crane_load_chart_points_guard on public.forge_crane_load_chart_points;
create trigger forge_crane_load_chart_points_guard before insert or update or delete on public.forge_crane_load_chart_points
for each row execute function public.forge_crane_workflow_guard();

drop trigger if exists forge_crane_load_chart_points_company on public.forge_crane_load_chart_points;
create trigger forge_crane_load_chart_points_company before insert or update on public.forge_crane_load_chart_points
for each row execute function public.forge_crane_chart_company_guard();

drop trigger if exists forge_lift_plans_chart_company on public.forge_lift_plans;
create trigger forge_lift_plans_chart_company before insert or update on public.forge_lift_plans
for each row execute function public.forge_crane_chart_company_guard();

-- ---------------------------------------------------------------------------
-- Access: server only
-- ---------------------------------------------------------------------------

alter table public.forge_crane_load_charts enable row level security;
alter table public.forge_crane_load_chart_points enable row level security;
revoke all on public.forge_crane_load_charts, public.forge_crane_load_chart_points from anon, authenticated;
grant all on public.forge_crane_load_charts, public.forge_crane_load_chart_points to service_role;

do $$
declare
  v_fn text;
begin
  foreach v_fn in array array[
    'forge_crane_settings_for(uuid)',
    'forge_crane_chart_capacity(uuid, numeric)',
    'forge_crane_chart_in_use(uuid)',
    'forge_crane_load_chart_save(uuid, uuid, uuid, uuid, jsonb, jsonb)',
    'forge_crane_load_chart_archive(uuid, uuid, uuid, boolean)',
    'forge_lift_plan_crane_check(uuid, uuid, uuid, numeric, numeric, date, text)',
    'forge_lift_plan_evaluate(uuid, uuid)',
    'forge_lift_plan_save(uuid, uuid, uuid, jsonb, jsonb)',
    'forge_crane_shift_ready(uuid, uuid)',
    'forge_lift_plan_transition(uuid, uuid, uuid, text, text)'
  ]
  loop
    execute format('revoke all on function public.%s from public, anon, authenticated', v_fn);
    execute format('grant execute on function public.%s to service_role', v_fn);
  end loop;
end;
$$;
revoke all on function public.forge_crane_workflow_guard() from public, anon, authenticated;
revoke all on function public.forge_crane_chart_company_guard() from public, anon, authenticated;
