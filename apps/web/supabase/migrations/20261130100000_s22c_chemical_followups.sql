-- Port slice 22c: Chemical Safety follow-ups.
--
--   1. EPCRA Tier II (40 CFR 370). Each chemical gets a density (lb/gal, or a specific gravity x 8.34 lb/gal) and an
--      extremely hazardous substance (EHS) flag with its threshold planning quantity (TPQ). A chemical is also an EHS
--      when one of its ingredients has a CAS number on forge_chemical_ehs_list (a starter subset of 40 CFR 355 Appendix
--      A). forge_chemical_tier2(org, location, year) rebuilds the amount on hand at a facility for every day of the
--      reporting year from forge_chemical_inventory_log (the count and location after each change; the container's
--      current size and unit), in pounds: weights directly, volumes through the density; cubic feet of gas and volumes
--      without a density are left out and named. It returns the maximum amount on hand, the average daily amount over
--      the days on site, the Tier II range codes (01-13), the OSHA hazard categories, the storage areas and whether the
--      chemical reaches its threshold: 10,000 lb, or for an EHS 500 lb or the TPQ, whichever is lower (the EHS share of a
--      mixture counts against that one; the whole mixture still counts against 10,000 lb).
--   2. Training. A chemical may require training courses (forge_training_courses); the company may name one HazCom
--      course for everyone at a location with a chemical in use. forge_chemical_training_gaps lists the active people at
--      those locations without a current approved completion; forge_chemical_standing adds "N people at <location> lack
--      <course>." and the notice log takes a course, so the cron tells inventory keepers once per person, course and stage.
--   3. Record links. Corrective actions opened from an exposure sample are linked back to the chemical
--      (forge_record_links, resource type 'chemical', relationship generated_capa): forge_chemical_link_capa writes the
--      link and earlier ones are backfilled here.
--
-- Location QR safety data sheet views are logged in the app through forge_record_qr_event (actions view_sds and
-- open_sds); no schema change is needed for that.

-- ---------------------------------------------------------------------------
-- Columns
-- ---------------------------------------------------------------------------

alter table public.forge_chemicals
  add column if not exists density_lb_per_gal numeric check (density_lb_per_gal > 0 and density_lb_per_gal <= 30),
  add column if not exists specific_gravity numeric check (specific_gravity > 0 and specific_gravity <= 25),
  add column if not exists ehs boolean not null default false,
  add column if not exists ehs_tpq_lb numeric check (ehs_tpq_lb > 0 and ehs_tpq_lb <= 10000),
  add column if not exists required_course_ids uuid[] not null default '{}';

comment on column public.forge_chemicals.density_lb_per_gal is 'Pounds per US gallon, for Tier II amounts of containers measured by volume. When empty, specific_gravity x 8.34 is used.';
comment on column public.forge_chemicals.ehs is 'Marked an extremely hazardous substance (40 CFR 355) by hand. Ingredients on forge_chemical_ehs_list mark it too.';
comment on column public.forge_chemicals.required_course_ids is 'Training courses everyone at a location with this chemical in use must have current.';

alter table public.forge_chemical_settings
  add column if not exists hazcom_course_id uuid references public.forge_training_courses(id) on delete set null;

comment on column public.forge_chemical_settings.hazcom_course_id is 'HazCom training required for everyone at a location with any chemical in use.';

-- Training notices are per person and course.
alter table public.forge_chemical_notice_log add column if not exists course_id uuid;
alter table public.forge_chemical_notice_log drop constraint if exists forge_chemical_notice_log_subject_kind_check;
alter table public.forge_chemical_notice_log add constraint forge_chemical_notice_log_subject_kind_check
  check (subject_kind in ('chemical_sds','chemical_request','container_expiry','container_count','chemical_training'));
alter table public.forge_chemical_notice_log drop constraint if exists forge_chemical_notice_log_subject_kind_subject_id_due_on_st_key;
alter table public.forge_chemical_notice_log drop constraint if exists forge_chemical_notice_log_once;
alter table public.forge_chemical_notice_log add constraint forge_chemical_notice_log_once
  unique nulls not distinct (subject_kind, subject_id, due_on, stage, recipient_user_id, course_id);

-- ---------------------------------------------------------------------------
-- Extremely hazardous substances (40 CFR 355 Appendix A, starter subset)
-- ---------------------------------------------------------------------------

create table if not exists public.forge_chemical_ehs_list (
  cas_number text primary key check (public.forge_chemical_cas_valid(cas_number)),
  name text not null,
  tpq_lb numeric not null check (tpq_lb > 0)
);

comment on table public.forge_chemical_ehs_list is 'EPA extremely hazardous substances with their threshold planning quantity (lower figure where two are listed). A starter subset; check the EPA List of Lists.';

insert into public.forge_chemical_ehs_list (cas_number, name, tpq_lb)
values
  ('7664-41-7', 'Ammonia', 500),
  ('7782-50-5', 'Chlorine', 100),
  ('7664-93-9', 'Sulfuric acid', 1000),
  ('7664-39-3', 'Hydrogen fluoride (hydrofluoric acid)', 100),
  ('7697-37-2', 'Nitric acid', 1000),
  ('7722-84-1', 'Hydrogen peroxide (over 52%)', 1000),
  ('50-00-0', 'Formaldehyde', 500),
  ('7783-06-4', 'Hydrogen sulfide', 500),
  ('7446-09-5', 'Sulfur dioxide', 500),
  ('7446-11-9', 'Sulfur trioxide', 100),
  ('7803-51-2', 'Phosphine', 500),
  ('7784-42-1', 'Arsine', 100),
  ('107-02-8', 'Acrolein', 500),
  ('75-21-8', 'Ethylene oxide', 1000),
  ('75-56-9', 'Propylene oxide', 10000),
  ('302-01-2', 'Hydrazine', 1000),
  ('624-83-9', 'Methyl isocyanate', 500),
  ('584-84-9', 'Toluene 2,4-diisocyanate', 500),
  ('75-44-5', 'Phosgene', 10),
  ('74-90-8', 'Hydrogen cyanide', 100),
  ('143-33-9', 'Sodium cyanide', 100),
  ('151-50-8', 'Potassium cyanide', 100),
  ('10102-43-9', 'Nitric oxide', 100),
  ('10102-44-0', 'Nitrogen dioxide', 100),
  ('74-83-9', 'Methyl bromide', 1000),
  ('7726-95-6', 'Bromine', 500),
  ('7782-41-4', 'Fluorine', 500),
  ('7637-07-2', 'Boron trifluoride', 500),
  ('67-66-3', 'Chloroform', 10000),
  ('106-89-8', 'Epichlorohydrin', 1000),
  ('77-78-1', 'Dimethyl sulfate', 500),
  ('107-13-1', 'Acrylonitrile', 10000),
  ('107-15-3', 'Ethylenediamine', 10000),
  ('108-95-2', 'Phenol', 500),
  ('1910-42-5', 'Paraquat dichloride', 10),
  ('116-06-3', 'Aldicarb', 100)
on conflict (cas_number) do update set name = excluded.name, tpq_lb = excluded.tpq_lb;

-- ---------------------------------------------------------------------------
-- Tier II helpers (mirrored in forgeChemicalRules.ts)
-- ---------------------------------------------------------------------------

-- Pounds; null when the unit can't be weighed (cubic feet of gas, or a volume with no density).
create or replace function public.forge_chemical_pounds(p_amount numeric, p_unit text, p_density_lb_gal numeric)
returns numeric
language sql
immutable
as $$
  select case p_unit
    when 'lb' then p_amount
    when 'kg' then p_amount * 2.20462262
    when 'oz' then p_amount / 16
    when 'g' then p_amount / 453.59237
    when 'ft3' then null
    else public.forge_chemical_gallons(p_amount, p_unit) * p_density_lb_gal end;
$$;

-- Tier II range codes (pounds).
create or replace function public.forge_chemical_tier2_range(p_lb numeric)
returns text
language sql
immutable
as $$
  select case
    when p_lb is null then null
    when p_lb < 100 then '01' when p_lb < 500 then '02' when p_lb < 1000 then '03' when p_lb < 5000 then '04'
    when p_lb < 10000 then '05' when p_lb < 25000 then '06' when p_lb < 50000 then '07' when p_lb < 75000 then '08'
    when p_lb < 100000 then '09' when p_lb < 500000 then '10' when p_lb < 1000000 then '11' when p_lb < 10000000 then '12'
    else '13' end;
$$;

-- 10,000 lb; for an EHS 500 lb or the TPQ, whichever is lower.
create or replace function public.forge_chemical_tier2_threshold(p_ehs boolean, p_tpq_lb numeric)
returns numeric
language sql
immutable
as $$
  select case when p_ehs then least(500, coalesce(p_tpq_lb, 500)) else 10000 end::numeric;
$$;

-- OSHA HazCom hazard categories as Tier II reports them, from the GHS hazard classes.
create or replace function public.forge_chemical_tier2_hazards(p_hazard_classes text[], p_physical_state text)
returns text[]
language sql
immutable
as $$
  select coalesce(array_agg(label order by ord), '{}') from (
    select distinct on (label) label, ord from (values
      ('explosive', 'Explosive', 1),
      ('flammable_gas', 'Flammable (gases, aerosols, liquids, or solids)', 2),
      ('flammable_aerosol', 'Flammable (gases, aerosols, liquids, or solids)', 2),
      ('flammable_liquid', 'Flammable (gases, aerosols, liquids, or solids)', 2),
      ('flammable_solid', 'Flammable (gases, aerosols, liquids, or solids)', 2),
      ('oxidizer', 'Oxidizer (liquid, solid or gas)', 3),
      ('self_reactive', 'Self-reactive', 4),
      ('pyrophoric', case when p_physical_state = 'gas' then 'Pyrophoric gas' else 'Pyrophoric (liquid or solid)' end, 5),
      ('self_heating', 'Self-heating', 6),
      ('organic_peroxide', 'Organic peroxide', 7),
      ('corrosive_to_metal', 'Corrosive to metal', 8),
      ('gas_under_pressure', 'Gas under pressure (compressed gas)', 9),
      ('water_reactive', 'In contact with water emits flammable gas', 10),
      ('acute_toxicity', 'Acute toxicity (any route of exposure)', 20),
      ('skin_corrosion', 'Skin corrosion or irritation', 21),
      ('eye_damage', 'Serious eye damage or eye irritation', 22),
      ('respiratory_sensitizer', 'Respiratory or skin sensitization', 23),
      ('skin_sensitizer', 'Respiratory or skin sensitization', 23),
      ('germ_cell_mutagen', 'Germ cell mutagenicity', 24),
      ('carcinogen', 'Carcinogenicity', 25),
      ('reproductive_toxin', 'Reproductive toxicity', 26),
      ('stot', 'Specific target organ toxicity (single or repeated exposure)', 27),
      ('aspiration', 'Aspiration hazard', 28)
    ) as m(hazard_class, label, ord)
    where m.hazard_class = any(coalesce(p_hazard_classes, '{}'))
    order by label, ord
  ) s;
$$;

-- A chemical's EHS standing: flagged by hand or through a listed ingredient; the lowest TPQ; the EHS share of the product.
create or replace function public.forge_chemical_ehs_of(p_chemical_id uuid)
returns table (ehs boolean, tpq_lb numeric, ehs_cas text[], ehs_fraction numeric)
language sql
stable
security definer
set search_path = public
as $$
  select ch.ehs or count(l.cas_number) > 0,
         least(ch.ehs_tpq_lb, min(l.tpq_lb)),
         coalesce(array_agg(distinct l.cas_number) filter (where l.cas_number is not null), '{}'),
         case when count(l.cas_number) = 0 then 1
              else least(1, coalesce(sum(coalesce(c.percent_max, c.percent_min, 100)) filter (where l.cas_number is not null), 100) / 100) end
  from public.forge_chemicals ch
  left join public.forge_chemical_components c on c.chemical_id = ch.id
  left join public.forge_chemical_ehs_list l on l.cas_number = c.cas_number
  where ch.id = p_chemical_id
  group by ch.id, ch.ehs, ch.ehs_tpq_lb;
$$;

-- ---------------------------------------------------------------------------
-- Tier II: maximum and average daily amounts at a facility for a reporting year
-- ---------------------------------------------------------------------------

create or replace function public.forge_chemical_tier2(p_organization_id uuid, p_location_id uuid, p_year integer)
returns table (
  chemical_id uuid, chemical_number text, product_name text, manufacturer text, physical_state text, cas_numbers text[],
  ehs boolean, ehs_cas text[], tpq_lb numeric, threshold_lb numeric, max_lb numeric, avg_lb numeric, ehs_max_lb numeric,
  days_on_site integer, max_code text, avg_code text, over_threshold boolean, hazard_categories text[], storage jsonb, skipped text[]
)
language sql
stable
security definer
set search_path = public
as $$
  with tz as (
    select coalesce((select nullif(timezone, '') from public.organizations where id = p_organization_id), 'America/Chicago') as zone
  ),
  bounds as (
    select make_date(p_year, 1, 1) as y0, least(make_date(p_year, 12, 31), public.forge_chemical_today(p_organization_id)) as y1
  ),
  days as (
    select g::date as day from bounds b, generate_series(b.y0, b.y1, interval '1 day') g where b.y1 >= b.y0
  ),
  -- The state of each container at the end of each day it changed: count and location after the last change that day.
  logged as (
    select distinct on (l.container_id, (l.created_at at time zone tz.zone)::date)
           l.container_id, (l.created_at at time zone tz.zone)::date as d, coalesce(l.count_after, 0) as cnt,
           coalesce(l.location_after, c.location_id) as loc, coalesce(l.area_after, c.area) as area
    from public.forge_chemical_inventory_log l
    join public.forge_chemical_containers c on c.id = l.container_id
    cross join tz
    where l.organization_id = p_organization_id and c.organization_id = p_organization_id
    order by l.container_id, (l.created_at at time zone tz.zone)::date, l.created_at desc, l.id desc
  ),
  -- A container with no history (not made through the workflow): as it is now, from when it was created.
  unlogged as (
    select c.id as container_id, (c.created_at at time zone tz.zone)::date as d, case when c.status = 'in_use' then c.container_count else 0 end as cnt,
           c.location_id as loc, c.area
    from public.forge_chemical_containers c
    cross join tz
    where c.organization_id = p_organization_id
      and not exists (select 1 from public.forge_chemical_inventory_log l where l.container_id = c.id)
  ),
  states as (
    select s.*, coalesce(lead(s.d) over (partition by s.container_id order by s.d) - 1, date '9999-12-31') as d_to
    from (select * from logged union all select * from unlogged) s
  ),
  daily as (
    select dy.day, c.chemical_id, s.cnt * c.size as amount, c.unit, s.area, c.storage_type, c.container_type
    from days dy
    join states s on dy.day between s.d and s.d_to
    join public.forge_chemical_containers c on c.id = s.container_id
    where s.loc = p_location_id and s.cnt > 0
  ),
  weighed as (
    select d.*, public.forge_chemical_pounds(d.amount, d.unit, coalesce(ch.density_lb_per_gal, ch.specific_gravity * 8.34)) as lb
    from daily d
    join public.forge_chemicals ch on ch.id = d.chemical_id and ch.organization_id = p_organization_id
  ),
  per_day as (
    select w.chemical_id, w.day, coalesce(sum(w.lb), 0) as lb from weighed w group by w.chemical_id, w.day
  ),
  totals as (
    select p.chemical_id, max(p.lb) as max_lb, avg(p.lb) as avg_lb, count(*)::integer as days_on_site from per_day p group by p.chemical_id
  ),
  storage as (
    select w.chemical_id,
           jsonb_agg(distinct jsonb_build_object('area', w.area, 'storage_type', w.storage_type, 'container_type', w.container_type)) as storage,
           array_remove(array[
             case when bool_or(w.lb is null and w.unit = 'ft3') then 'Gas measured in cubic feet is not counted; record the cylinders by weight.' end,
             case when bool_or(w.lb is null and w.unit <> 'ft3') then 'Containers measured by volume are not counted: enter the density or specific gravity.' end
           ], null) as skipped
    from weighed w
    group by w.chemical_id
  )
  select ch.id, ch.chemical_number, ch.product_name, ch.manufacturer, ch.physical_state,
         coalesce((select array_agg(distinct c.cas_number) from public.forge_chemical_components c where c.chemical_id = ch.id and c.cas_number is not null), '{}'),
         e.ehs, e.ehs_cas, e.tpq_lb, public.forge_chemical_tier2_threshold(e.ehs, e.tpq_lb),
         round(t.max_lb, 2), round(t.avg_lb, 2), case when e.ehs then round(t.max_lb * e.ehs_fraction, 2) end,
         t.days_on_site, public.forge_chemical_tier2_range(t.max_lb), public.forge_chemical_tier2_range(t.avg_lb),
         t.max_lb >= 10000 or (e.ehs and t.max_lb * e.ehs_fraction >= public.forge_chemical_tier2_threshold(true, e.tpq_lb)),
         public.forge_chemical_tier2_hazards(ch.hazard_classes, ch.physical_state),
         s.storage, s.skipped
  from totals t
  join public.forge_chemicals ch on ch.id = t.chemical_id
  join storage s on s.chemical_id = t.chemical_id
  cross join lateral public.forge_chemical_ehs_of(ch.id) e
  order by ch.product_name, ch.id;
$$;

-- ---------------------------------------------------------------------------
-- Training gaps
-- ---------------------------------------------------------------------------

-- Active people at a location where a chemical needing a course is in use (or any chemical, for the HazCom course)
-- without a current approved completion. Stage 'expired' when their last approved completion has lapsed.
create or replace function public.forge_chemical_training_gaps(p_organization_id uuid, p_chemical_id uuid default null, p_location_id uuid default null)
returns table (
  location_id uuid, location_name text, course_id uuid, course_title text, personnel_id uuid, person_name text,
  stage text, hazcom boolean, chemical_ids uuid[], chemical_names text[]
)
language sql
stable
security definer
set search_path = public
as $$
  with today as (select public.forge_chemical_today(p_organization_id) as d),
  in_use as (
    select distinct c.location_id, c.chemical_id
    from public.forge_chemical_containers c
    where c.organization_id = p_organization_id and c.status = 'in_use' and c.container_count > 0
      and (p_location_id is null or c.location_id = p_location_id)
  ),
  needs as (
    select iu.location_id, unnest(ch.required_course_ids) as course_id, iu.chemical_id, false as hazcom
    from in_use iu
    join public.forge_chemicals ch on ch.id = iu.chemical_id
    where p_chemical_id is null or iu.chemical_id = p_chemical_id
    union all
    select iu.location_id, s.hazcom_course_id, iu.chemical_id, true
    from in_use iu
    cross join lateral public.forge_chemical_settings_for(p_organization_id) s
    where s.hazcom_course_id is not null and p_chemical_id is null
  ),
  need_by as (
    select n.location_id, n.course_id, array_agg(distinct n.chemical_id) as chemical_ids, bool_or(n.hazcom) as hazcom
    from needs n
    group by n.location_id, n.course_id
  )
  select nb.location_id, loc.name, nb.course_id, co.title, p.id,
         btrim(coalesce(p.first_name, '') || ' ' || coalesce(p.last_name, '')),
         case when exists (
           select 1 from public.forge_training_completions tc
           where tc.organization_id = p_organization_id and tc.personnel_id = p.id and tc.course_id = nb.course_id
             and tc.result in ('passed','completed') and tc.approval_status = 'approved' and tc.archived_at is null
         ) then 'expired' else 'missing' end,
         nb.hazcom, nb.chemical_ids,
         (select array_agg(ch.product_name order by ch.product_name) from public.forge_chemicals ch where ch.id = any(nb.chemical_ids))
  from need_by nb
  join public.forge_training_courses co on co.id = nb.course_id and co.organization_id = p_organization_id and co.is_active
  join public.locations loc on loc.id = nb.location_id
  join public.forge_personnel p on p.organization_id = p_organization_id and p.location_id = nb.location_id
    and p.employment_status = 'active' and p.archived_at is null
  cross join today
  where not exists (
    select 1 from public.forge_training_completions tc
    where tc.organization_id = p_organization_id and tc.personnel_id = p.id and tc.course_id = nb.course_id
      and tc.result in ('passed','completed') and tc.approval_status = 'approved' and tc.archived_at is null
      and (tc.expires_at is null or tc.expires_at >= today.d)
  )
  order by loc.name, co.title, 6;
$$;

-- Standing: the slice 22 checks, then training gaps for the chemical's required courses.
create or replace function public.forge_chemical_standing(p_organization_id uuid, p_chemical_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_settings public.forge_chemical_settings := public.forge_chemical_settings_for(p_organization_id);
  v_chem public.forge_chemicals;
  v_today date := public.forge_chemical_today(p_organization_id);
  v_problems text[] := '{}';
  v_in_use integer;
  v_n integer;
  v_gap record;
begin
  select * into v_chem from public.forge_chemicals where id = p_chemical_id and organization_id = p_organization_id;
  if not found then
    raise exception 'Chemical not found.' using errcode = 'P0002';
  end if;
  select count(*) into v_in_use from public.forge_chemical_containers where chemical_id = v_chem.id and status = 'in_use';

  if v_chem.status in ('requested','rejected','discontinued') and v_in_use > 0 then
    v_problems := array_append(v_problems, ('Not approved, but ' || v_in_use || ' container' || case when v_in_use = 1 then ' is' else 's are' end || ' in use.')::text);
  end if;
  if v_chem.status in ('approved','restricted') or v_in_use > 0 then
    if not exists (select 1 from public.forge_chemical_sds where chemical_id = v_chem.id and is_current) then
      v_problems := array_append(v_problems, 'No safety data sheet on file.'::text);
    elsif v_chem.sds_review_due_on is not null and v_chem.sds_review_due_on < v_today then
      v_problems := array_append(v_problems, ('SDS review overdue (due ' || to_char(v_chem.sds_review_due_on, 'FMMonth FMDD, YYYY') || ').')::text);
    end if;
  end if;
  if v_chem.status = 'restricted' and cardinality(v_chem.allowed_location_ids) > 0 then
    select count(*) into v_n from public.forge_chemical_containers
    where chemical_id = v_chem.id and status = 'in_use' and not (location_id = any(v_chem.allowed_location_ids));
    if v_n > 0 then
      v_problems := array_append(v_problems, (v_n || ' container' || case when v_n = 1 then ' is' else 's are' end || ' at a location it isn''t approved for.')::text);
    end if;
  end if;
  select count(*) into v_n from public.forge_chemical_containers where chemical_id = v_chem.id and status = 'in_use' and expires_on < v_today;
  if v_n > 0 then
    v_problems := array_append(v_problems, (v_n || ' expired container' || case when v_n = 1 then '' else 's' end || '.')::text);
  end if;
  select count(*) into v_n from public.forge_chemical_containers where chemical_id = v_chem.id and status = 'in_use' and secondary_container and not labeled;
  if v_n > 0 then
    v_problems := array_append(v_problems, (v_n || ' unlabeled secondary container' || case when v_n = 1 then '' else 's' end || '.')::text);
  end if;
  select count(*) into v_n from public.forge_chemical_containers
  where chemical_id = v_chem.id and status = 'in_use' and coalesce(last_counted_on, created_at::date) + v_settings.inventory_count_days < v_today;
  if v_n > 0 then
    v_problems := array_append(v_problems, (v_n || ' container' || case when v_n = 1 then '' else 's' end || ' not counted in ' || v_settings.inventory_count_days || ' days.')::text);
  end if;

  for v_gap in
    select g.location_name, g.course_title, count(*) as n
    from public.forge_chemical_training_gaps(p_organization_id, v_chem.id, null) g
    group by g.location_name, g.course_title
    order by g.location_name, g.course_title
  loop
    v_problems := array_append(v_problems, (v_gap.n || case when v_gap.n = 1 then ' person' else ' people' end || ' at ' || v_gap.location_name
      || case when v_gap.n = 1 then ' lacks ' else ' lack ' end || v_gap.course_title || '.')::text);
  end loop;

  return jsonb_build_object('problems', to_jsonb(v_problems), 'containers_in_use', v_in_use, 'sds_review_due_on', v_chem.sds_review_due_on);
end;
$$;

-- ---------------------------------------------------------------------------
-- Saving: Tier II and training fields
-- ---------------------------------------------------------------------------

create or replace function public.forge_chemical_reporting_problems(p_organization_id uuid, p_data jsonb)
returns text[]
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_problems text[] := '{}';
  v_density numeric := nullif(p_data->>'density_lb_per_gal', '')::numeric;
  v_sg numeric := nullif(p_data->>'specific_gravity', '')::numeric;
  v_tpq numeric := nullif(p_data->>'ehs_tpq_lb', '')::numeric;
  v_courses uuid[] := coalesce(array(select distinct jsonb_array_elements_text(coalesce(p_data->'required_course_ids', '[]'::jsonb))::uuid), '{}');
begin
  if v_density is not null and (v_density <= 0 or v_density > 30) then
    v_problems := array_append(v_problems, 'The density must be more than 0 and at most 30 lb/gal.'::text);
  end if;
  if v_sg is not null and (v_sg <= 0 or v_sg > 25) then
    v_problems := array_append(v_problems, 'The specific gravity must be more than 0 and at most 25.'::text);
  end if;
  if v_tpq is not null and (v_tpq <= 0 or v_tpq > 10000) then
    v_problems := array_append(v_problems, 'The threshold planning quantity must be 1 to 10,000 lb.'::text);
  end if;
  if v_tpq is not null and not coalesce((p_data->>'ehs')::boolean, false) then
    v_problems := array_append(v_problems, 'Mark it an extremely hazardous substance before giving its threshold planning quantity.'::text);
  end if;
  if cardinality(v_courses) > 0 and (select count(*) from public.forge_training_courses where organization_id = p_organization_id and id = any(v_courses)) < cardinality(v_courses) then
    v_problems := array_append(v_problems, 'Choose training courses from this company.'::text);
  end if;
  return v_problems;
end;
$$;

create or replace function public.forge_chemical_save(
  p_organization_id uuid, p_actor_user_id uuid, p_chemical_id uuid, p_data jsonb, p_components jsonb
)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_settings public.forge_chemical_settings := public.forge_chemical_settings_for(p_organization_id);
  v_problems text[] := public.forge_chemical_data_problems(p_data, p_components) || public.forge_chemical_reporting_problems(p_organization_id, p_data);
  v_chem public.forge_chemicals;
  v_id uuid := p_chemical_id;
  v_number text;
begin
  perform set_config('forge.chemical_workflow', 'on', true);
  if cardinality(v_problems) > 0 then
    raise exception '%', v_problems[1] using errcode = '22023';
  end if;

  if v_id is null then
    perform pg_advisory_xact_lock(hashtext('forge_chemical_number:' || p_organization_id::text));
    select 'CH-' || lpad((coalesce(max(substring(chemical_number from 4)::integer), 0) + 1)::text, 4, '0') into v_number
    from public.forge_chemicals where organization_id = p_organization_id and chemical_number ~ '^CH-[0-9]+$';
    insert into public.forge_chemicals (organization_id, chemical_number, product_name, status, request_reason, requested_by, requested_at,
      reviewed_by, reviewed_at, created_by, updated_by)
    values (p_organization_id, v_number, btrim(p_data->>'product_name'),
      case when v_settings.require_approval then 'requested' else 'approved' end,
      nullif(btrim(coalesce(p_data->>'request_reason', '')), ''), p_actor_user_id, now(),
      case when v_settings.require_approval then null else p_actor_user_id end,
      case when v_settings.require_approval then null else now() end,
      p_actor_user_id, p_actor_user_id)
    returning id into v_id;
    perform public.forge_chemical_log(p_organization_id, v_id, 'created',
      case when v_settings.require_approval then 'Requested ' else 'Added ' end || v_number, p_actor_user_id);
  else
    select * into v_chem from public.forge_chemicals where id = v_id and organization_id = p_organization_id for update;
    if not found then
      raise exception 'Chemical not found.' using errcode = 'P0002';
    end if;
    if v_chem.status = 'discontinued' then
      raise exception 'A discontinued chemical can''t be changed.' using errcode = '22023';
    end if;
    perform public.forge_chemical_log(p_organization_id, v_id, 'updated', 'Details updated', p_actor_user_id);
  end if;

  update public.forge_chemicals set
    product_name = btrim(p_data->>'product_name'),
    manufacturer = nullif(btrim(coalesce(p_data->>'manufacturer', '')), ''),
    manufacturer_phone = nullif(btrim(coalesce(p_data->>'manufacturer_phone', '')), ''),
    emergency_phone = nullif(btrim(coalesce(p_data->>'emergency_phone', '')), ''),
    product_code = nullif(btrim(coalesce(p_data->>'product_code', '')), ''),
    synonyms = nullif(btrim(coalesce(p_data->>'synonyms', '')), ''),
    intended_use = nullif(btrim(coalesce(p_data->>'intended_use', '')), ''),
    physical_state = coalesce(nullif(p_data->>'physical_state', ''), 'liquid'),
    signal_word = coalesce(nullif(p_data->>'signal_word', ''), 'none'),
    pictograms = coalesce(array(select jsonb_array_elements_text(coalesce(p_data->'pictograms', '[]'::jsonb))), '{}'),
    hazard_classes = coalesce(array(select jsonb_array_elements_text(coalesce(p_data->'hazard_classes', '[]'::jsonb))), '{}'),
    flammable_category = nullif(p_data->>'flammable_category', '')::smallint,
    flash_point_f = nullif(p_data->>'flash_point_f', '')::numeric,
    corrosive_kind = nullif(p_data->>'corrosive_kind', ''),
    hazard_statements = nullif(btrim(coalesce(p_data->>'hazard_statements', '')), ''),
    precautionary_statements = nullif(btrim(coalesce(p_data->>'precautionary_statements', '')), ''),
    first_aid = nullif(btrim(coalesce(p_data->>'first_aid', '')), ''),
    ppe_required = coalesce(array(select jsonb_array_elements_text(coalesce(p_data->'ppe_required', '[]'::jsonb))), '{}'),
    glove_type = nullif(btrim(coalesce(p_data->>'glove_type', '')), ''),
    respirator_type = nullif(btrim(coalesce(p_data->>'respirator_type', '')), ''),
    nfpa_health = nullif(p_data->>'nfpa_health', '')::smallint,
    nfpa_flammability = nullif(p_data->>'nfpa_flammability', '')::smallint,
    nfpa_instability = nullif(p_data->>'nfpa_instability', '')::smallint,
    nfpa_special = nullif(p_data->>'nfpa_special', ''),
    density_lb_per_gal = nullif(p_data->>'density_lb_per_gal', '')::numeric,
    specific_gravity = nullif(p_data->>'specific_gravity', '')::numeric,
    ehs = coalesce((p_data->>'ehs')::boolean, false),
    ehs_tpq_lb = nullif(p_data->>'ehs_tpq_lb', '')::numeric,
    required_course_ids = coalesce(array(select distinct jsonb_array_elements_text(coalesce(p_data->'required_course_ids', '[]'::jsonb))::uuid), '{}'),
    updated_by = p_actor_user_id,
    updated_at = now()
  where id = v_id;

  delete from public.forge_chemical_components where chemical_id = v_id;
  insert into public.forge_chemical_components (organization_id, chemical_id, name, cas_number, percent_min, percent_max, osha_pel, acgih_tlv, carcinogen, sort_order)
  select p_organization_id, v_id, btrim(c->>'name'), nullif(btrim(coalesce(c->>'cas_number', '')), ''),
         nullif(c->>'percent_min', '')::numeric, nullif(c->>'percent_max', '')::numeric,
         nullif(btrim(coalesce(c->>'osha_pel', '')), ''), nullif(btrim(coalesce(c->>'acgih_tlv', '')), ''),
         coalesce((c->>'carcinogen')::boolean, false), n
  from jsonb_array_elements(coalesce(p_components, '[]'::jsonb)) with ordinality as t(c, n);

  return v_id;
end;
$$;

-- ---------------------------------------------------------------------------
-- Corrective action link back to the chemical
-- ---------------------------------------------------------------------------

create or replace function public.forge_chemical_link_capa(p_organization_id uuid, p_actor_user_id uuid, p_exposure_id uuid, p_capa_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_exp public.forge_chemical_exposures;
begin
  perform set_config('forge.chemical_workflow', 'on', true);
  select * into v_exp from public.forge_chemical_exposures where id = p_exposure_id and organization_id = p_organization_id for update;
  if not found then
    raise exception 'Exposure sample not found.' using errcode = 'P0002';
  end if;
  if v_exp.capa_id is not null then
    raise exception 'This sample already has a corrective action.' using errcode = '23505';
  end if;
  update public.forge_chemical_exposures set capa_id = p_capa_id where id = v_exp.id;
  insert into public.forge_record_links (organization_id, source_resource_type, source_resource_id, target_resource_type, target_resource_id, relationship_type, created_by)
  select p_organization_id, 'chemical', v_exp.chemical_id, 'corrective_action', p_capa_id, 'generated_capa', p_actor_user_id
  where exists (select 1 from public.forge_corrective_actions where id = p_capa_id and organization_id = p_organization_id)
  on conflict do nothing;
  perform public.forge_chemical_log(p_organization_id, v_exp.chemical_id, 'capa', 'Corrective action opened for an exposure sample', p_actor_user_id,
    jsonb_build_object('exposure_id', v_exp.id, 'capa_id', p_capa_id));
end;
$$;

-- Corrective actions opened before this migration get the same link.
insert into public.forge_record_links (organization_id, source_resource_type, source_resource_id, target_resource_type, target_resource_id, relationship_type, created_by)
select e.organization_id, 'chemical', e.chemical_id, 'corrective_action', e.capa_id, 'generated_capa', null::uuid
from public.forge_chemical_exposures e
join public.forge_corrective_actions ca on ca.id = e.capa_id and ca.organization_id = e.organization_id
where e.capa_id is not null
on conflict do nothing;

-- ---------------------------------------------------------------------------
-- Access: server only
-- ---------------------------------------------------------------------------

alter table public.forge_chemical_ehs_list enable row level security;
revoke all on public.forge_chemical_ehs_list from anon, authenticated;
grant all on public.forge_chemical_ehs_list to service_role;

do $$
declare
  v_fn text;
begin
  foreach v_fn in array array[
    'forge_chemical_pounds(numeric, text, numeric)',
    'forge_chemical_tier2_range(numeric)',
    'forge_chemical_tier2_threshold(boolean, numeric)',
    'forge_chemical_tier2_hazards(text[], text)',
    'forge_chemical_ehs_of(uuid)',
    'forge_chemical_tier2(uuid, uuid, integer)',
    'forge_chemical_training_gaps(uuid, uuid, uuid)',
    'forge_chemical_standing(uuid, uuid)',
    'forge_chemical_reporting_problems(uuid, jsonb)',
    'forge_chemical_save(uuid, uuid, uuid, jsonb, jsonb)',
    'forge_chemical_link_capa(uuid, uuid, uuid, uuid)'
  ]
  loop
    execute format('revoke all on function public.%s from public, anon, authenticated', v_fn);
    execute format('grant execute on function public.%s to service_role', v_fn);
  end loop;
end;
$$;
