-- Port slice 22: Chemical Safety.
--
-- Industrial 1.0's Chemical Safety module (industrial_chemical_safety_records, high-risk code CHEMICAL_SAFETY) was a table
-- of titled rows with a free-text status, plus a sanitation chemical list (industrial_sanitation_chemicals: name,
-- manufacturer, SDS document, approved/restricted areas, PPE, storage location, expiry, lot) and an "SDS / chemical safety"
-- QR scan action. This slice builds the parity-matrix scope ("Chemical inventory, SDS, HazCom, storage/location, approvals,
-- quantities, labeling, exposure/PPE links and reporting") on these rules:
--   OSHA 1910.1200 (HazCom)   a list of hazardous chemicals per work area (b)(1)/(e)(1)(i); an SDS for each, readily
--                             accessible in the work area (g)(8); GHS label elements: product identifier, signal word,
--                             pictograms, hazard and precautionary statements, supplier (f)(1); secondary (workplace)
--                             containers labeled (f)(6)
--   OSHA 1910.106             flammable liquids: at most 60 gal of Category 1-3 (120 gal of Category 4) in one storage
--                             cabinet (d)(3)(i); outside cabinets and rooms, at most 25 gal of Category 1 and 120 gal of
--                             Category 2-4 in one area (e)(2)(ii)(b)
--   OSHA 1910.1000 / .1020    exposure limits (PEL/TLV); exposure monitoring records kept and available
--   NFPA 704, segregation     health / flammability / instability ratings; incompatible storage groups kept apart
--                             (flammables and oxidizers, acids and bases, water-reactives and aqueous acids or bases)
--
-- The catalog is company-wide. A chemical is requested, then approved (optionally restricted to locations) or rejected.
-- Containers are recorded per location and storage area; their history is append-only. SDS revisions are kept forever:
-- a new one becomes current, and the review date comes from the company's review interval. Exposure samples are
-- append-only, except for a corrective action link.
--
-- Chemicals, SDS, containers, their log and exposure samples change only inside the functions below (they set
-- forge.chemical_workflow).

-- ---------------------------------------------------------------------------
-- Feature and menu
-- ---------------------------------------------------------------------------

insert into public.forge_feature_registry
  (feature_key, name, description, category, feature_type, platform_state, tenant_configurable, location_configurable, user_configurable, requires_entitlement, is_sensitive, sort_order)
values
  ('chemical_safety', 'Chemical Safety', 'Chemical catalog and approvals, safety data sheets, container inventory by location, storage compatibility and flammable limits, GHS labels, exposure monitoring and HazCom reporting.', 'Compliance', 'module', 'enabled', true, true, true, true, false, 182)
on conflict (feature_key) do update
set name = excluded.name, description = excluded.description, platform_state = excluded.platform_state, updated_at = now();

insert into public.forge_plan_entitlements (plan_id, feature_id, enabled)
select p.id, f.id, true
from public.forge_plans p
cross join public.forge_feature_registry f
where p.plan_key in ('internal-demo', 'enterprise') and f.feature_key = 'chemical_safety'
on conflict (plan_id, feature_id) do update set enabled = excluded.enabled;

insert into public.forge_experience_elements
  (element_key, feature_id, element_type, name, default_label, default_description, route, component_key, category, sort_order, platform_enabled, protection_level, tenant_edit_mode, location_edit_mode, user_edit_mode, can_hide, can_rename, can_reorder, can_duplicate, can_delete, settings)
select 'nav.chemicals', f.id, 'menu', 'Chemical Safety', 'Chemical Safety', 'Chemicals, safety data sheets, inventory, storage and exposure monitoring.', '/chemicals', 'chemicals', 'Compliance Programs', 182, true,
  'configurable', 'presentation', 'presentation', 'preference', true, true, true, false, false,
  '{"route_live": true, "required_permission": "chemicals.view"}'::jsonb
from public.forge_feature_registry f
where f.feature_key = 'chemical_safety'
on conflict (element_key) do update
set feature_id = excluded.feature_id, route = excluded.route, category = excluded.category,
    default_description = excluded.default_description, sort_order = excluded.sort_order,
    settings = coalesce(public.forge_experience_elements.settings, '{}'::jsonb) || excluded.settings,
    updated_at = now();

-- ---------------------------------------------------------------------------
-- Settings and helpers
-- ---------------------------------------------------------------------------

create table if not exists public.forge_chemical_settings (
  organization_id uuid primary key references public.organizations(id) on delete cascade,
  -- New chemicals must be approved before containers can be recorded.
  require_approval boolean not null default true,
  -- Approval needs a current SDS on file.
  require_sds_for_approval boolean not null default true,
  -- How often the current SDS is checked against the manufacturer's latest revision.
  sds_review_months integer not null default 36 check (sds_review_months between 6 and 60),
  -- How often each container must be counted.
  inventory_count_days integer not null default 365 check (inventory_count_days between 30 and 730),
  -- Refuse a container that would put an area over a flammable liquid limit or next to an incompatible group.
  block_storage_problems boolean not null default false,
  -- Reminder window for SDS reviews, container expiry and counts.
  expiry_notice_days integer not null default 30 check (expiry_notice_days between 1 and 120),
  updated_by uuid references auth.users(id) on delete set null,
  updated_at timestamptz not null default now()
);

create or replace function public.forge_chemical_settings_for(p_organization_id uuid)
returns public.forge_chemical_settings
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v public.forge_chemical_settings;
begin
  select * into v from public.forge_chemical_settings where organization_id = p_organization_id;
  if not found then
    v.organization_id := p_organization_id;
    v.require_approval := true;
    v.require_sds_for_approval := true;
    v.sds_review_months := 36;
    v.inventory_count_days := 365;
    v.block_storage_problems := false;
    v.expiry_notice_days := 30;
  end if;
  return v;
end;
$$;

create or replace function public.forge_chemical_today(p_organization_id uuid)
returns date
language sql
stable
security definer
set search_path = public
as $$
  select (now() at time zone coalesce((select nullif(timezone, '') from public.organizations where id = p_organization_id), 'America/Chicago'))::date;
$$;

-- CAS Registry Number: 2-7 digits, 2 digits, check digit; check = sum(digit x position from the right) mod 10.
create or replace function public.forge_chemical_cas_valid(p_cas text)
returns boolean
language plpgsql
immutable
as $$
declare
  v_digits text;
  v_sum integer := 0;
  i integer;
begin
  if p_cas is null or p_cas !~ '^[0-9]{2,7}-[0-9]{2}-[0-9]$' then
    return false;
  end if;
  v_digits := replace(substr(p_cas, 1, length(p_cas) - 2), '-', '');
  for i in 1..length(v_digits) loop
    v_sum := v_sum + substr(v_digits, length(v_digits) - i + 1, 1)::integer * i;
  end loop;
  return v_sum % 10 = right(p_cas, 1)::integer;
end;
$$;

-- Storage segregation groups from the hazard classes.
create or replace function public.forge_chemical_storage_groups(p_hazard_classes text[], p_corrosive_kind text)
returns text[]
language sql
immutable
as $$
  select coalesce(array_agg(g order by g), '{}') from (
    select 'flammable' as g where p_hazard_classes && array['flammable_liquid','flammable_gas','flammable_solid','pyrophoric','flammable_aerosol']
    union select 'oxidizer' where p_hazard_classes && array['oxidizer','organic_peroxide']
    union select 'acid' where p_corrosive_kind = 'acid'
    union select 'base' where p_corrosive_kind = 'base'
    union select 'water_reactive' where p_hazard_classes && array['water_reactive']
    union select 'toxic' where p_hazard_classes && array['acute_toxicity']
    union select 'compressed_gas' where p_hazard_classes && array['gas_under_pressure']
  ) s;
$$;

create or replace function public.forge_chemical_group_label(p_group text)
returns text
language sql
immutable
as $$
  select case p_group
    when 'flammable' then 'flammables' when 'oxidizer' then 'oxidizers' when 'acid' then 'acids' when 'base' then 'bases'
    when 'water_reactive' then 'water-reactives' when 'toxic' then 'toxics' when 'compressed_gas' then 'compressed gases'
    else p_group end;
$$;

-- Volume in US gallons; null for units that aren't liquid volume.
create or replace function public.forge_chemical_gallons(p_amount numeric, p_unit text)
returns numeric
language sql
immutable
as $$
  select case p_unit
    when 'gal' then p_amount
    when 'qt' then p_amount / 4
    when 'L' then p_amount / 3.785411784
    when 'mL' then p_amount / 3785.411784
    when 'fl_oz' then p_amount / 128
    else null end;
$$;

-- ---------------------------------------------------------------------------
-- Catalog
-- ---------------------------------------------------------------------------

create table if not exists public.forge_chemicals (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  chemical_number text not null,
  product_name text not null check (char_length(product_name) between 1 and 300),
  manufacturer text,
  manufacturer_phone text,
  emergency_phone text,
  product_code text,
  synonyms text,
  intended_use text,
  physical_state text not null default 'liquid' check (physical_state in ('solid','liquid','gas','aerosol')),
  signal_word text not null default 'none' check (signal_word in ('danger','warning','none')),
  pictograms text[] not null default '{}',
  hazard_classes text[] not null default '{}',
  flammable_category smallint check (flammable_category between 1 and 4),
  flash_point_f numeric,
  corrosive_kind text check (corrosive_kind in ('acid','base')),
  hazard_statements text,
  precautionary_statements text,
  first_aid text,
  ppe_required text[] not null default '{}',
  glove_type text,
  respirator_type text,
  nfpa_health smallint check (nfpa_health between 0 and 4),
  nfpa_flammability smallint check (nfpa_flammability between 0 and 4),
  nfpa_instability smallint check (nfpa_instability between 0 and 4),
  nfpa_special text check (nfpa_special in ('W','OX','SA')),
  storage_groups text[] generated always as (public.forge_chemical_storage_groups(hazard_classes, corrosive_kind)) stored,
  status text not null default 'requested' check (status in ('requested','approved','restricted','rejected','discontinued')),
  request_reason text,
  requested_by uuid references auth.users(id) on delete set null,
  requested_at timestamptz,
  reviewed_by uuid references auth.users(id) on delete set null,
  reviewed_at timestamptz,
  review_note text,
  conditions text,
  allowed_location_ids uuid[] not null default '{}',
  sds_reviewed_on date,
  sds_review_due_on date,
  discontinued_at timestamptz,
  created_by uuid references auth.users(id) on delete set null,
  updated_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (organization_id, chemical_number)
);

create index if not exists forge_chemicals_org_idx on public.forge_chemicals (organization_id, status, product_name);

create table if not exists public.forge_chemical_components (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  chemical_id uuid not null references public.forge_chemicals(id) on delete cascade,
  name text not null check (char_length(name) between 1 and 300),
  cas_number text check (cas_number is null or public.forge_chemical_cas_valid(cas_number)),
  percent_min numeric check (percent_min between 0 and 100),
  percent_max numeric check (percent_max between 0 and 100),
  osha_pel text,
  acgih_tlv text,
  carcinogen boolean not null default false,
  sort_order integer not null default 0,
  check (percent_min is null or percent_max is null or percent_min <= percent_max)
);

create index if not exists forge_chemical_components_idx on public.forge_chemical_components (chemical_id, sort_order);

create table if not exists public.forge_chemical_sds (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  chemical_id uuid not null references public.forge_chemicals(id) on delete cascade,
  revision_date date not null,
  language text not null default 'en' check (char_length(language) between 2 and 10),
  storage_path text,
  file_name text,
  document_id uuid references public.forge_documents(id) on delete set null,
  url text check (url is null or url ~* '^https?://'),
  notes text,
  is_current boolean not null default true,
  superseded_at timestamptz,
  uploaded_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  check (num_nonnulls(storage_path, document_id, url) = 1)
);

create index if not exists forge_chemical_sds_idx on public.forge_chemical_sds (chemical_id, created_at desc);
create unique index if not exists forge_chemical_sds_current_idx on public.forge_chemical_sds (chemical_id, language) where is_current;

-- ---------------------------------------------------------------------------
-- Containers (inventory)
-- ---------------------------------------------------------------------------

create table if not exists public.forge_chemical_containers (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  chemical_id uuid not null references public.forge_chemicals(id) on delete restrict,
  location_id uuid not null references public.locations(id) on delete restrict,
  area text not null check (char_length(area) between 1 and 200),
  storage_type text not null default 'shelf'
    check (storage_type in ('flammable_cabinet','corrosive_cabinet','general_cabinet','shelf','inside_storage_room','outdoor','gas_cage','other')),
  container_type text not null default 'bottle'
    check (container_type in ('bottle','can','safety_can','drum','tote','cylinder','bag','box','aerosol','other')),
  container_count integer not null default 1 check (container_count >= 0),
  size numeric not null check (size > 0),
  unit text not null check (unit in ('mL','L','fl_oz','qt','gal','g','kg','oz','lb','ft3')),
  lot_number text,
  received_on date,
  expires_on date,
  secondary_container boolean not null default false,
  labeled boolean not null default true,
  status text not null default 'in_use' check (status in ('in_use','empty','disposed')),
  last_counted_on date,
  disposed_on date,
  notes text,
  created_by uuid references auth.users(id) on delete set null,
  updated_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists forge_chemical_containers_loc_idx on public.forge_chemical_containers (organization_id, location_id, area) where status = 'in_use';
create index if not exists forge_chemical_containers_chem_idx on public.forge_chemical_containers (chemical_id) where status = 'in_use';

create table if not exists public.forge_chemical_inventory_log (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  container_id uuid not null references public.forge_chemical_containers(id) on delete cascade,
  chemical_id uuid not null references public.forge_chemicals(id) on delete cascade,
  action text not null check (action in ('added','updated','moved','counted','emptied','disposed')),
  count_before integer,
  count_after integer,
  location_before uuid,
  location_after uuid,
  area_before text,
  area_after text,
  note text,
  actor_user_id uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default clock_timestamp()
);

create index if not exists forge_chemical_inventory_log_idx on public.forge_chemical_inventory_log (container_id, created_at desc);

-- ---------------------------------------------------------------------------
-- Exposure monitoring (1910.1020 records)
-- ---------------------------------------------------------------------------

create table if not exists public.forge_chemical_exposures (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  chemical_id uuid not null references public.forge_chemicals(id) on delete restrict,
  component_name text,
  personnel_id uuid references public.forge_personnel(id) on delete restrict,
  location_id uuid references public.locations(id) on delete set null,
  task text,
  sample_type text not null check (sample_type in ('personal','area')),
  sampled_on date not null,
  duration_minutes integer check (duration_minutes between 1 and 1440),
  limit_type text not null check (limit_type in ('twa','stel','ceiling')),
  result numeric not null check (result >= 0),
  limit_value numeric not null check (limit_value > 0),
  unit text not null check (unit in ('ppm','mg_m3','f_cc','ug_m3')),
  over_limit boolean generated always as (result > limit_value) stored,
  action_level boolean generated always as (result >= limit_value / 2) stored,
  method text,
  lab_name text,
  notes text,
  capa_id uuid,
  recorded_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  check (sample_type = 'area' or personnel_id is not null)
);

create index if not exists forge_chemical_exposures_idx on public.forge_chemical_exposures (organization_id, sampled_on desc);
create unique index if not exists forge_chemical_exposures_capa_idx on public.forge_chemical_exposures (capa_id) where capa_id is not null;

-- ---------------------------------------------------------------------------
-- Activity and notice log
-- ---------------------------------------------------------------------------

create table if not exists public.forge_chemical_activity (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  chemical_id uuid references public.forge_chemicals(id) on delete cascade,
  action text not null,
  message text not null,
  actor_user_id uuid references auth.users(id) on delete set null,
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default clock_timestamp()
);

create index if not exists forge_chemical_activity_idx on public.forge_chemical_activity (chemical_id, created_at desc);

create table if not exists public.forge_chemical_notice_log (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  subject_kind text not null check (subject_kind in ('chemical_sds','chemical_request','container_expiry','container_count')),
  subject_id uuid not null,
  due_on date,
  stage text not null check (stage in ('expiring','expired','missing','pending')),
  recipient_user_id uuid references auth.users(id) on delete cascade,
  sent_at timestamptz not null default now(),
  unique nulls not distinct (subject_kind, subject_id, due_on, stage, recipient_user_id)
);

create or replace function public.forge_chemical_log(
  p_organization_id uuid, p_chemical_id uuid, p_action text, p_message text, p_actor_user_id uuid, p_metadata jsonb default '{}'::jsonb
)
returns void
language sql
security definer
set search_path = public
as $$
  insert into public.forge_chemical_activity (organization_id, chemical_id, action, message, actor_user_id, metadata)
  values (p_organization_id, p_chemical_id, p_action, p_message, p_actor_user_id, coalesce(p_metadata, '{}'::jsonb));
$$;

-- ---------------------------------------------------------------------------
-- Problems: storage areas, chemicals, containers (mirrors forgeChemicalRules)
-- ---------------------------------------------------------------------------

-- Storage problems for in-use containers, by location and area. Optionally includes a container that isn't saved yet
-- (p_extra: chemical_id, location_id, area, storage_type, container_count, size, unit; p_skip_container: the row it replaces).
create or replace function public.forge_chemical_storage_problems(
  p_organization_id uuid, p_location_id uuid default null, p_extra jsonb default null, p_skip_container uuid default null
)
returns table (location_id uuid, area text, kind text, message text)
language sql
stable
security definer
set search_path = public
as $$
  with rows as (
    select c.location_id, lower(btrim(c.area)) as area, c.storage_type, ch.id as chemical_id, ch.product_name, ch.storage_groups as groups,
           case when 'flammable_liquid' = any(ch.hazard_classes) then ch.flammable_category end as flam_cat,
           public.forge_chemical_gallons(c.container_count * c.size, c.unit) as gallons
    from public.forge_chemical_containers c
    join public.forge_chemicals ch on ch.id = c.chemical_id
    where c.organization_id = p_organization_id and c.status = 'in_use' and c.container_count > 0
      and (p_location_id is null or c.location_id = p_location_id)
      and (p_skip_container is null or c.id <> p_skip_container)
    union all
    select (p_extra->>'location_id')::uuid, lower(btrim(p_extra->>'area')), coalesce(p_extra->>'storage_type', 'shelf'), ch.id, ch.product_name, ch.storage_groups,
           case when 'flammable_liquid' = any(ch.hazard_classes) then ch.flammable_category end,
           public.forge_chemical_gallons(coalesce((p_extra->>'container_count')::integer, 1) * (p_extra->>'size')::numeric, p_extra->>'unit')
    from public.forge_chemicals ch
    where p_extra is not null and ch.id = (p_extra->>'chemical_id')::uuid and ch.organization_id = p_organization_id
  ),
  pairs as (
    select r.location_id, r.area, p.a, p.b, p.ord,
           string_agg(distinct r.product_name, ', ') filter (where p.a = any(r.groups)) as a_names,
           string_agg(distinct r.product_name, ', ') filter (where p.b = any(r.groups)) as b_names
    from rows r
    cross join (values ('flammable','oxidizer',1), ('acid','base',2), ('acid','water_reactive',3), ('base','water_reactive',4)) as p(a, b, ord)
    group by r.location_id, r.area, p.a, p.b, p.ord
    having bool_or(p.a = any(r.groups)) and bool_or(p.b = any(r.groups))
       and count(distinct r.chemical_id) filter (where p.a = any(r.groups) or p.b = any(r.groups)) > 1
  ),
  flam as (
    select r.location_id, r.area,
           coalesce(sum(r.gallons) filter (where r.storage_type = 'flammable_cabinet' and r.flam_cat <= 3), 0) as cab_13,
           coalesce(sum(r.gallons) filter (where r.storage_type = 'flammable_cabinet' and r.flam_cat = 4), 0) as cab_4,
           coalesce(sum(r.gallons) filter (where r.storage_type not in ('flammable_cabinet','inside_storage_room','outdoor') and r.flam_cat = 1), 0) as out_1,
           coalesce(sum(r.gallons) filter (where r.storage_type not in ('flammable_cabinet','inside_storage_room','outdoor') and r.flam_cat between 2 and 4), 0) as out_24
    from rows r
    where r.flam_cat is not null and r.gallons is not null
    group by r.location_id, r.area
  )
  select location_id, area, kind, message from (
    select location_id, area, 'incompatible'::text as kind,
           initcap(public.forge_chemical_group_label(a)) || ' (' || a_names || ') stored with ' || public.forge_chemical_group_label(b) || ' (' || b_names || '). Keep them apart.' as message,
           ord as o
    from pairs
    union all
    select location_id, area, 'flammable_limit', 'Flammable cabinet holds ' || round(cab_13, 1) || ' gal of Category 1-3 flammable liquids; the limit is 60 gal.', 10 from flam where cab_13 > 60
    union all
    select location_id, area, 'flammable_limit', 'Flammable cabinet holds ' || round(cab_4, 1) || ' gal of Category 4 flammable liquids; the limit is 120 gal.', 11 from flam where cab_4 > 120
    union all
    select location_id, area, 'flammable_limit', round(out_1, 1) || ' gal of Category 1 flammable liquids outside a flammable cabinet or storage room; the limit is 25 gal.', 12 from flam where out_1 > 25
    union all
    select location_id, area, 'flammable_limit', round(out_24, 1) || ' gal of Category 2-4 flammable liquids outside a flammable cabinet or storage room; the limit is 120 gal.', 13 from flam where out_24 > 120
  ) x
  order by location_id, area, o;
$$;

-- What's wrong with a chemical right now.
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

  return jsonb_build_object('problems', to_jsonb(v_problems), 'containers_in_use', v_in_use, 'sds_review_due_on', v_chem.sds_review_due_on);
end;
$$;

-- ---------------------------------------------------------------------------
-- Workflow functions
-- ---------------------------------------------------------------------------

-- Validate the chemical's own fields. Returns the problems in order.
create or replace function public.forge_chemical_data_problems(p_data jsonb, p_components jsonb)
returns text[]
language plpgsql
immutable
as $$
declare
  v_problems text[] := '{}';
  v_classes text[] := coalesce(array(select jsonb_array_elements_text(coalesce(p_data->'hazard_classes', '[]'::jsonb))), '{}');
  v_pictos text[] := coalesce(array(select jsonb_array_elements_text(coalesce(p_data->'pictograms', '[]'::jsonb))), '{}');
  v_ppe text[] := coalesce(array(select jsonb_array_elements_text(coalesce(p_data->'ppe_required', '[]'::jsonb))), '{}');
  v_c jsonb;
  v_i integer := 0;
  v_sum numeric := 0;
begin
  if nullif(btrim(coalesce(p_data->>'product_name', '')), '') is null then
    v_problems := array_append(v_problems, 'Enter the product name as it appears on the label and SDS.'::text);
  end if;
  if coalesce(p_data->>'physical_state', 'liquid') not in ('solid','liquid','gas','aerosol') then
    v_problems := array_append(v_problems, 'Choose the physical state.'::text);
  end if;
  if coalesce(p_data->>'signal_word', 'none') not in ('danger','warning','none') then
    v_problems := array_append(v_problems, 'Choose the signal word.'::text);
  end if;
  if not v_pictos <@ array['explosive','flammable','oxidizer','compressed_gas','corrosive','toxic','irritant','health_hazard','environment'] then
    v_problems := array_append(v_problems, 'Choose pictograms from the list.'::text);
  end if;
  if not v_classes <@ array['explosive','flammable_gas','flammable_aerosol','oxidizer','gas_under_pressure','flammable_liquid','flammable_solid',
      'self_reactive','pyrophoric','self_heating','water_reactive','organic_peroxide','corrosive_to_metal','acute_toxicity','skin_corrosion',
      'eye_damage','respiratory_sensitizer','skin_sensitizer','germ_cell_mutagen','carcinogen','reproductive_toxin','stot','aspiration','environmental'] then
    v_problems := array_append(v_problems, 'Choose hazard classes from the list.'::text);
  end if;
  if not v_ppe <@ array['safety_glasses','goggles','face_shield','gloves','chemical_gloves','apron','coveralls','boots','respirator','scba','hearing'] then
    v_problems := array_append(v_problems, 'Choose PPE from the list.'::text);
  end if;
  if 'flammable_liquid' = any(v_classes) and nullif(p_data->>'flammable_category', '') is null then
    v_problems := array_append(v_problems, 'A flammable liquid needs its category (1-4, from section 2 of the SDS).'::text);
  end if;
  if nullif(p_data->>'flammable_category', '') is not null and not ('flammable_liquid' = any(v_classes)) then
    v_problems := array_append(v_problems, 'Only flammable liquids have a flammable category.'::text);
  end if;
  if nullif(p_data->>'corrosive_kind', '') is not null and not (v_classes && array['skin_corrosion','corrosive_to_metal','eye_damage']) then
    v_problems := array_append(v_problems, 'Mark it corrosive before saying whether it is an acid or a base.'::text);
  end if;
  if coalesce(p_data->>'signal_word', 'none') = 'none' and cardinality(v_pictos) > 0 then
    v_problems := array_append(v_problems, 'A product with pictograms has a signal word (Danger or Warning).'::text);
  end if;

  for v_c in select * from jsonb_array_elements(coalesce(p_components, '[]'::jsonb)) loop
    v_i := v_i + 1;
    if nullif(btrim(coalesce(v_c->>'name', '')), '') is null then
      v_problems := array_append(v_problems, ('Ingredient ' || v_i || ': enter its name.')::text);
    end if;
    if nullif(btrim(coalesce(v_c->>'cas_number', '')), '') is not null and not public.forge_chemical_cas_valid(btrim(v_c->>'cas_number')) then
      v_problems := array_append(v_problems, ('Ingredient ' || v_i || ': ' || btrim(v_c->>'cas_number') || ' is not a valid CAS number.')::text);
    end if;
    if (nullif(v_c->>'percent_min', '')::numeric not between 0 and 100) or (nullif(v_c->>'percent_max', '')::numeric not between 0 and 100)
       or nullif(v_c->>'percent_min', '')::numeric > nullif(v_c->>'percent_max', '')::numeric then
      v_problems := array_append(v_problems, ('Ingredient ' || v_i || ': the percentage range must be 0 to 100, low to high.')::text);
    end if;
    v_sum := v_sum + coalesce(nullif(v_c->>'percent_min', '')::numeric, 0);
  end loop;
  if v_sum > 100 then
    v_problems := array_append(v_problems, 'The ingredients'' lowest percentages add up to more than 100%.'::text);
  end if;
  return v_problems;
end;
$$;

-- Add or edit a chemical. A new one is requested (or approved at once when the company doesn't require approval).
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
  v_problems text[] := public.forge_chemical_data_problems(p_data, p_components);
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

-- Approve, restrict or reject a requested chemical; restrict or re-approve an approved one.
create or replace function public.forge_chemical_review(
  p_organization_id uuid, p_actor_user_id uuid, p_chemical_id uuid, p_decision text, p_note text,
  p_conditions text default null, p_allowed_location_ids uuid[] default '{}'
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_settings public.forge_chemical_settings := public.forge_chemical_settings_for(p_organization_id);
  v_chem public.forge_chemicals;
  v_note text := nullif(btrim(coalesce(p_note, '')), '');
  v_conditions text := nullif(btrim(coalesce(p_conditions, '')), '');
  v_locs uuid[] := coalesce(p_allowed_location_ids, '{}');
begin
  perform set_config('forge.chemical_workflow', 'on', true);
  select * into v_chem from public.forge_chemicals where id = p_chemical_id and organization_id = p_organization_id for update;
  if not found then
    raise exception 'Chemical not found.' using errcode = 'P0002';
  end if;
  if p_decision not in ('approve','restrict','reject') then
    raise exception 'Choose approve, restrict or reject.' using errcode = '22023';
  end if;
  if v_chem.status in ('rejected','discontinued') then
    raise exception 'This chemical is %. Request it again as a new chemical.', v_chem.status using errcode = '22023';
  end if;
  if p_decision = 'reject' and v_chem.status <> 'requested' then
    raise exception 'Only a requested chemical can be rejected. Discontinue it instead.' using errcode = '22023';
  end if;
  if p_decision = 'reject' and v_note is null then
    raise exception 'Say why the chemical is rejected.' using errcode = '22023';
  end if;
  if p_decision = 'restrict' and v_conditions is null and cardinality(v_locs) = 0 then
    raise exception 'A restricted approval needs conditions of use or the locations it is approved for.' using errcode = '22023';
  end if;
  if exists (select 1 from unnest(v_locs) l where not exists (select 1 from public.locations where id = l and organization_id = p_organization_id)) then
    raise exception 'Choose locations in this company.' using errcode = '22023';
  end if;
  if p_decision in ('approve','restrict') and v_settings.require_sds_for_approval
     and not exists (select 1 from public.forge_chemical_sds where chemical_id = v_chem.id and is_current) then
    raise exception 'Add the safety data sheet before approving the chemical.' using errcode = '22023';
  end if;

  update public.forge_chemicals set
    status = case p_decision when 'approve' then 'approved' when 'restrict' then 'restricted' else 'rejected' end,
    reviewed_by = p_actor_user_id, reviewed_at = now(), review_note = v_note,
    conditions = case when p_decision = 'restrict' then v_conditions else null end,
    allowed_location_ids = case when p_decision = 'restrict' then v_locs else '{}' end,
    updated_by = p_actor_user_id, updated_at = now()
  where id = v_chem.id;

  perform public.forge_chemical_log(p_organization_id, v_chem.id, p_decision,
    case p_decision when 'approve' then 'Approved' when 'restrict' then 'Approved with restrictions' else 'Rejected' end
      || coalesce(': ' || v_note, ''), p_actor_user_id);
end;
$$;

create or replace function public.forge_chemical_discontinue(p_organization_id uuid, p_actor_user_id uuid, p_chemical_id uuid, p_note text)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_chem public.forge_chemicals;
begin
  perform set_config('forge.chemical_workflow', 'on', true);
  select * into v_chem from public.forge_chemicals where id = p_chemical_id and organization_id = p_organization_id for update;
  if not found then
    raise exception 'Chemical not found.' using errcode = 'P0002';
  end if;
  if v_chem.status in ('discontinued','rejected') then
    raise exception 'This chemical is already %.', v_chem.status using errcode = '22023';
  end if;
  if exists (select 1 from public.forge_chemical_containers where chemical_id = v_chem.id and status = 'in_use') then
    raise exception 'Dispose of or empty its containers first.' using errcode = '22023';
  end if;
  update public.forge_chemicals set status = 'discontinued', discontinued_at = now(), review_note = nullif(btrim(coalesce(p_note, '')), ''),
    updated_by = p_actor_user_id, updated_at = now()
  where id = v_chem.id;
  perform public.forge_chemical_log(p_organization_id, v_chem.id, 'discontinued', 'Discontinued' || coalesce(': ' || nullif(btrim(coalesce(p_note, '')), ''), ''), p_actor_user_id);
end;
$$;

-- Add an SDS revision: an uploaded file (storage_path), a Document Control document, or a link. It becomes current.
create or replace function public.forge_chemical_add_sds(p_organization_id uuid, p_actor_user_id uuid, p_chemical_id uuid, p_data jsonb)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_settings public.forge_chemical_settings := public.forge_chemical_settings_for(p_organization_id);
  v_today date := public.forge_chemical_today(p_organization_id);
  v_chem public.forge_chemicals;
  v_rev date := nullif(p_data->>'revision_date', '')::date;
  v_lang text := coalesce(nullif(btrim(coalesce(p_data->>'language', '')), ''), 'en');
  v_doc uuid := nullif(p_data->>'document_id', '')::uuid;
  v_path text := nullif(btrim(coalesce(p_data->>'storage_path', '')), '');
  v_url text := nullif(btrim(coalesce(p_data->>'url', '')), '');
  v_current public.forge_chemical_sds;
  v_id uuid;
begin
  perform set_config('forge.chemical_workflow', 'on', true);
  select * into v_chem from public.forge_chemicals where id = p_chemical_id and organization_id = p_organization_id for update;
  if not found then
    raise exception 'Chemical not found.' using errcode = 'P0002';
  end if;
  if v_chem.status in ('rejected','discontinued') then
    raise exception 'This chemical is %.', v_chem.status using errcode = '22023';
  end if;
  if v_rev is null then
    raise exception 'Enter the SDS revision date (section 16, or the date on the sheet).' using errcode = '22023';
  end if;
  if v_rev > v_today then
    raise exception 'The revision date can''t be in the future.' using errcode = '22023';
  end if;
  if num_nonnulls(v_doc, v_path, v_url) <> 1 then
    raise exception 'Upload the SDS file, choose a document, or give a link.' using errcode = '22023';
  end if;
  if v_url is not null and v_url !~* '^https?://' then
    raise exception 'The link must start with http:// or https://.' using errcode = '22023';
  end if;
  if v_doc is not null and not exists (select 1 from public.forge_documents where id = v_doc and organization_id = p_organization_id) then
    raise exception 'That document was not found.' using errcode = 'P0002';
  end if;
  if v_path is not null and v_path not like p_organization_id::text || '/%' then
    raise exception 'That file doesn''t belong to this company.' using errcode = '22023';
  end if;
  select * into v_current from public.forge_chemical_sds where chemical_id = v_chem.id and language = v_lang and is_current;
  if found and v_rev < v_current.revision_date then
    raise exception 'That SDS (revised %) is older than the current one (revised %).', to_char(v_rev, 'FMMonth FMDD, YYYY'), to_char(v_current.revision_date, 'FMMonth FMDD, YYYY') using errcode = '22023';
  end if;

  update public.forge_chemical_sds set is_current = false, superseded_at = now() where chemical_id = v_chem.id and language = v_lang and is_current;
  insert into public.forge_chemical_sds (organization_id, chemical_id, revision_date, language, storage_path, file_name, document_id, url, notes, uploaded_by)
  values (p_organization_id, v_chem.id, v_rev, v_lang, v_path, nullif(btrim(coalesce(p_data->>'file_name', '')), ''), v_doc, v_url,
          nullif(btrim(coalesce(p_data->>'notes', '')), ''), p_actor_user_id)
  returning id into v_id;

  update public.forge_chemicals set sds_reviewed_on = v_today, sds_review_due_on = (v_today + make_interval(months => v_settings.sds_review_months))::date,
    updated_by = p_actor_user_id, updated_at = now()
  where id = v_chem.id;
  perform public.forge_chemical_log(p_organization_id, v_chem.id, 'sds_added', 'SDS added (revised ' || to_char(v_rev, 'FMMonth FMDD, YYYY') || ')', p_actor_user_id);
  return v_id;
end;
$$;

-- Confirm the current SDS is still the manufacturer's latest; moves the review date.
create or replace function public.forge_chemical_confirm_sds(p_organization_id uuid, p_actor_user_id uuid, p_chemical_id uuid, p_note text)
returns date
language plpgsql
security definer
set search_path = public
as $$
declare
  v_settings public.forge_chemical_settings := public.forge_chemical_settings_for(p_organization_id);
  v_today date := public.forge_chemical_today(p_organization_id);
  v_due date := (v_today + make_interval(months => v_settings.sds_review_months))::date;
begin
  perform set_config('forge.chemical_workflow', 'on', true);
  if not exists (select 1 from public.forge_chemicals where id = p_chemical_id and organization_id = p_organization_id) then
    raise exception 'Chemical not found.' using errcode = 'P0002';
  end if;
  if not exists (select 1 from public.forge_chemical_sds where chemical_id = p_chemical_id and is_current) then
    raise exception 'There is no SDS to confirm. Add one first.' using errcode = '22023';
  end if;
  update public.forge_chemicals set sds_reviewed_on = v_today, sds_review_due_on = v_due, updated_by = p_actor_user_id, updated_at = now()
  where id = p_chemical_id;
  perform public.forge_chemical_log(p_organization_id, p_chemical_id, 'sds_confirmed', 'SDS confirmed current' || coalesce(': ' || nullif(btrim(coalesce(p_note, '')), ''), ''), p_actor_user_id);
  return v_due;
end;
$$;

-- Add or edit a container.
create or replace function public.forge_chemical_container_save(p_organization_id uuid, p_actor_user_id uuid, p_container_id uuid, p_data jsonb)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_settings public.forge_chemical_settings := public.forge_chemical_settings_for(p_organization_id);
  v_today date := public.forge_chemical_today(p_organization_id);
  v_chem public.forge_chemicals;
  v_old public.forge_chemical_containers;
  v_chem_id uuid := nullif(p_data->>'chemical_id', '')::uuid;
  v_loc uuid := nullif(p_data->>'location_id', '')::uuid;
  v_area text := nullif(btrim(coalesce(p_data->>'area', '')), '');
  v_count integer := coalesce(nullif(p_data->>'container_count', '')::integer, 1);
  v_size numeric := nullif(p_data->>'size', '')::numeric;
  v_unit text := nullif(p_data->>'unit', '');
  v_secondary boolean := coalesce((p_data->>'secondary_container')::boolean, false);
  v_labeled boolean := coalesce((p_data->>'labeled')::boolean, true);
  v_problem record;
  v_id uuid := p_container_id;
begin
  perform set_config('forge.chemical_workflow', 'on', true);
  if v_id is not null then
    select * into v_old from public.forge_chemical_containers where id = v_id and organization_id = p_organization_id for update;
    if not found then
      raise exception 'Container not found.' using errcode = 'P0002';
    end if;
    if v_old.status <> 'in_use' then
      raise exception 'This container is %. Add a new one instead.', v_old.status using errcode = '22023';
    end if;
    v_chem_id := v_old.chemical_id;
  end if;

  select * into v_chem from public.forge_chemicals where id = v_chem_id and organization_id = p_organization_id;
  if not found then
    raise exception 'Choose the chemical.' using errcode = '22023';
  end if;
  if v_chem.status in ('rejected','discontinued') then
    raise exception '% is %; it can''t be stocked.', v_chem.product_name, v_chem.status using errcode = '22023';
  end if;
  if v_chem.status = 'requested' and v_settings.require_approval then
    raise exception '% is waiting for approval. Containers can be recorded once it is approved.', v_chem.product_name using errcode = '22023';
  end if;
  if v_loc is null or not exists (select 1 from public.locations where id = v_loc and organization_id = p_organization_id) then
    raise exception 'Choose the location.' using errcode = '22023';
  end if;
  if v_chem.status = 'restricted' and cardinality(v_chem.allowed_location_ids) > 0 and not (v_loc = any(v_chem.allowed_location_ids)) then
    raise exception '% is not approved for that location.', v_chem.product_name using errcode = '22023';
  end if;
  if v_area is null then
    raise exception 'Name the room or storage area (for example "Paint room, cabinet 2").' using errcode = '22023';
  end if;
  if v_count < 1 or v_count > 10000 then
    raise exception 'The number of containers must be 1 to 10,000.' using errcode = '22023';
  end if;
  if v_size is null or v_size <= 0 then
    raise exception 'Enter the container size.' using errcode = '22023';
  end if;
  if v_unit is null or v_unit not in ('mL','L','fl_oz','qt','gal','g','kg','oz','lb','ft3') then
    raise exception 'Choose the unit.' using errcode = '22023';
  end if;
  if nullif(p_data->>'received_on', '')::date > v_today then
    raise exception 'The received date can''t be in the future.' using errcode = '22023';
  end if;
  if nullif(p_data->>'expires_on', '')::date < nullif(p_data->>'received_on', '')::date then
    raise exception 'The expiry date is before the received date.' using errcode = '22023';
  end if;
  if not v_secondary then
    v_labeled := true;
  end if;

  if v_settings.block_storage_problems then
    select * into v_problem from public.forge_chemical_storage_problems(
      p_organization_id, v_loc,
      jsonb_build_object('chemical_id', v_chem_id, 'location_id', v_loc, 'area', v_area, 'storage_type', coalesce(nullif(p_data->>'storage_type', ''), 'shelf'),
                         'container_count', v_count, 'size', v_size, 'unit', v_unit),
      v_id) sp
    where sp.area = lower(v_area)
      and sp.message not in (select message from public.forge_chemical_storage_problems(p_organization_id, v_loc, null, v_id) where area = lower(v_area))
    limit 1;
    if found then
      raise exception '%', v_problem.message using errcode = '22023';
    end if;
  end if;

  if v_id is null then
    insert into public.forge_chemical_containers (organization_id, chemical_id, location_id, area, storage_type, container_type, container_count, size, unit,
      lot_number, received_on, expires_on, secondary_container, labeled, last_counted_on, notes, created_by, updated_by)
    values (p_organization_id, v_chem_id, v_loc, v_area, coalesce(nullif(p_data->>'storage_type', ''), 'shelf'), coalesce(nullif(p_data->>'container_type', ''), 'bottle'),
      v_count, v_size, v_unit, nullif(btrim(coalesce(p_data->>'lot_number', '')), ''), nullif(p_data->>'received_on', '')::date, nullif(p_data->>'expires_on', '')::date,
      v_secondary, v_labeled, v_today, nullif(btrim(coalesce(p_data->>'notes', '')), ''), p_actor_user_id, p_actor_user_id)
    returning id into v_id;
    insert into public.forge_chemical_inventory_log (organization_id, container_id, chemical_id, action, count_after, location_after, area_after, actor_user_id)
    values (p_organization_id, v_id, v_chem_id, 'added', v_count, v_loc, v_area, p_actor_user_id);
  else
    update public.forge_chemical_containers set location_id = v_loc, area = v_area, storage_type = coalesce(nullif(p_data->>'storage_type', ''), 'shelf'),
      container_type = coalesce(nullif(p_data->>'container_type', ''), 'bottle'), container_count = v_count, size = v_size, unit = v_unit,
      lot_number = nullif(btrim(coalesce(p_data->>'lot_number', '')), ''), received_on = nullif(p_data->>'received_on', '')::date,
      expires_on = nullif(p_data->>'expires_on', '')::date, secondary_container = v_secondary, labeled = v_labeled,
      notes = nullif(btrim(coalesce(p_data->>'notes', '')), ''), updated_by = p_actor_user_id, updated_at = now()
    where id = v_id;
    insert into public.forge_chemical_inventory_log (organization_id, container_id, chemical_id, action, count_before, count_after,
      location_before, location_after, area_before, area_after, actor_user_id)
    values (p_organization_id, v_id, v_chem_id,
      case when v_old.location_id <> v_loc or lower(v_old.area) <> lower(v_area) then 'moved' else 'updated' end,
      v_old.container_count, v_count, v_old.location_id, v_loc, v_old.area, v_area, p_actor_user_id);
  end if;
  return v_id;
end;
$$;

-- Count a container: the number on hand today. Zero empties it.
create or replace function public.forge_chemical_container_count(p_organization_id uuid, p_actor_user_id uuid, p_container_id uuid, p_count integer, p_note text)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_old public.forge_chemical_containers;
  v_today date := public.forge_chemical_today(p_organization_id);
begin
  perform set_config('forge.chemical_workflow', 'on', true);
  select * into v_old from public.forge_chemical_containers where id = p_container_id and organization_id = p_organization_id for update;
  if not found then
    raise exception 'Container not found.' using errcode = 'P0002';
  end if;
  if v_old.status <> 'in_use' then
    raise exception 'This container is %.', v_old.status using errcode = '22023';
  end if;
  if p_count is null or p_count < 0 or p_count > 10000 then
    raise exception 'Enter the number on hand (0 to 10,000).' using errcode = '22023';
  end if;
  update public.forge_chemical_containers set container_count = p_count, last_counted_on = v_today,
    status = case when p_count = 0 then 'empty' else 'in_use' end, updated_by = p_actor_user_id, updated_at = now()
  where id = v_old.id;
  insert into public.forge_chemical_inventory_log (organization_id, container_id, chemical_id, action, count_before, count_after, location_after, area_after, note, actor_user_id)
  values (p_organization_id, v_old.id, v_old.chemical_id, case when p_count = 0 then 'emptied' else 'counted' end, v_old.container_count, p_count,
          v_old.location_id, v_old.area, nullif(btrim(coalesce(p_note, '')), ''), p_actor_user_id);
end;
$$;

create or replace function public.forge_chemical_container_dispose(p_organization_id uuid, p_actor_user_id uuid, p_container_id uuid, p_note text)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_old public.forge_chemical_containers;
begin
  perform set_config('forge.chemical_workflow', 'on', true);
  select * into v_old from public.forge_chemical_containers where id = p_container_id and organization_id = p_organization_id for update;
  if not found then
    raise exception 'Container not found.' using errcode = 'P0002';
  end if;
  if v_old.status = 'disposed' then
    raise exception 'This container is already disposed of.' using errcode = '22023';
  end if;
  if nullif(btrim(coalesce(p_note, '')), '') is null then
    raise exception 'Say how it was disposed of (for example a waste manifest number).' using errcode = '22023';
  end if;
  update public.forge_chemical_containers set status = 'disposed', disposed_on = public.forge_chemical_today(p_organization_id),
    updated_by = p_actor_user_id, updated_at = now()
  where id = v_old.id;
  insert into public.forge_chemical_inventory_log (organization_id, container_id, chemical_id, action, count_before, count_after, location_after, area_after, note, actor_user_id)
  values (p_organization_id, v_old.id, v_old.chemical_id, 'disposed', v_old.container_count, 0, v_old.location_id, v_old.area, btrim(p_note), p_actor_user_id);
end;
$$;

-- Record an exposure monitoring sample.
create or replace function public.forge_chemical_record_exposure(p_organization_id uuid, p_actor_user_id uuid, p_data jsonb)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_today date := public.forge_chemical_today(p_organization_id);
  v_chem uuid := nullif(p_data->>'chemical_id', '')::uuid;
  v_person uuid := nullif(p_data->>'personnel_id', '')::uuid;
  v_loc uuid := nullif(p_data->>'location_id', '')::uuid;
  v_type text := coalesce(nullif(p_data->>'sample_type', ''), 'personal');
  v_on date := nullif(p_data->>'sampled_on', '')::date;
  v_id uuid;
  v_over boolean;
begin
  perform set_config('forge.chemical_workflow', 'on', true);
  if v_chem is null or not exists (select 1 from public.forge_chemicals where id = v_chem and organization_id = p_organization_id) then
    raise exception 'Choose the chemical.' using errcode = '22023';
  end if;
  if v_type not in ('personal','area') then
    raise exception 'Choose personal or area sample.' using errcode = '22023';
  end if;
  if v_type = 'personal' and v_person is null then
    raise exception 'A personal sample needs the person sampled.' using errcode = '22023';
  end if;
  if v_person is not null and not exists (select 1 from public.forge_personnel where id = v_person and organization_id = p_organization_id) then
    raise exception 'That person was not found.' using errcode = 'P0002';
  end if;
  if v_loc is not null and not exists (select 1 from public.locations where id = v_loc and organization_id = p_organization_id) then
    raise exception 'Choose a location in this company.' using errcode = '22023';
  end if;
  if v_on is null or v_on > v_today then
    raise exception 'Enter the sample date (not in the future).' using errcode = '22023';
  end if;
  if coalesce(p_data->>'limit_type', '') not in ('twa','stel','ceiling') then
    raise exception 'Choose the limit type (8-hour TWA, STEL or ceiling).' using errcode = '22023';
  end if;
  if coalesce(p_data->>'unit', '') not in ('ppm','mg_m3','f_cc','ug_m3') then
    raise exception 'Choose the unit.' using errcode = '22023';
  end if;
  if nullif(p_data->>'result', '')::numeric is null or (p_data->>'result')::numeric < 0 then
    raise exception 'Enter the result (0 or more).' using errcode = '22023';
  end if;
  if nullif(p_data->>'limit_value', '')::numeric is null or (p_data->>'limit_value')::numeric <= 0 then
    raise exception 'Enter the exposure limit it is compared with (PEL or TLV).' using errcode = '22023';
  end if;
  if nullif(p_data->>'duration_minutes', '')::integer not between 1 and 1440 then
    raise exception 'The sample duration must be 1 to 1,440 minutes.' using errcode = '22023';
  end if;

  insert into public.forge_chemical_exposures (organization_id, chemical_id, component_name, personnel_id, location_id, task, sample_type, sampled_on,
    duration_minutes, limit_type, result, limit_value, unit, method, lab_name, notes, recorded_by)
  values (p_organization_id, v_chem, nullif(btrim(coalesce(p_data->>'component_name', '')), ''), v_person, v_loc, nullif(btrim(coalesce(p_data->>'task', '')), ''),
    v_type, v_on, nullif(p_data->>'duration_minutes', '')::integer, p_data->>'limit_type', (p_data->>'result')::numeric, (p_data->>'limit_value')::numeric,
    p_data->>'unit', nullif(btrim(coalesce(p_data->>'method', '')), ''), nullif(btrim(coalesce(p_data->>'lab_name', '')), ''),
    nullif(btrim(coalesce(p_data->>'notes', '')), ''), p_actor_user_id)
  returning id, over_limit into v_id, v_over;
  perform public.forge_chemical_log(p_organization_id, v_chem, 'exposure', 'Exposure sample recorded' || case when v_over then ' (over the limit)' else '' end, p_actor_user_id,
    jsonb_build_object('exposure_id', v_id));
  return v_id;
end;
$$;

-- Link a corrective action to an exposure sample (at most one each).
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
  perform public.forge_chemical_log(p_organization_id, v_exp.chemical_id, 'capa', 'Corrective action opened for an exposure sample', p_actor_user_id,
    jsonb_build_object('exposure_id', v_exp.id, 'capa_id', p_capa_id));
end;
$$;

-- ---------------------------------------------------------------------------
-- Guards
-- ---------------------------------------------------------------------------

create or replace function public.forge_chemical_workflow_guard()
returns trigger
language plpgsql
as $$
begin
  if coalesce(current_setting('forge.chemical_workflow', true), '') <> 'on' and pg_trigger_depth() <= 1 then
    raise exception 'Chemical records change only through the Chemical Safety workflow.' using errcode = '42501';
  end if;
  return coalesce(new, old);
end;
$$;

create or replace function public.forge_chemical_append_only_guard()
returns trigger
language plpgsql
as $$
begin
  if pg_trigger_depth() > 1 then
    return coalesce(new, old);
  end if;
  if tg_op = 'DELETE' then
    raise exception 'These records are kept and can''t be deleted.' using errcode = '42501';
  end if;
  if tg_table_name = 'forge_chemical_exposures' then
    -- Generated columns are still null in a BEFORE trigger; leave them out of the comparison.
    if (to_jsonb(new) - 'capa_id' - 'over_limit' - 'action_level') is distinct from (to_jsonb(old) - 'capa_id' - 'over_limit' - 'action_level') or old.capa_id is not null then
      raise exception 'Exposure records can''t be changed.' using errcode = '42501';
    end if;
  elsif tg_table_name = 'forge_chemical_sds' then
    if (to_jsonb(new) - 'is_current' - 'superseded_at') is distinct from (to_jsonb(old) - 'is_current' - 'superseded_at') or (new.is_current and not old.is_current) then
      raise exception 'A safety data sheet can''t be changed. Add a new revision.' using errcode = '42501';
    end if;
  else
    raise exception 'This history can''t be changed.' using errcode = '42501';
  end if;
  return new;
end;
$$;

create or replace function public.forge_chemical_company_guard()
returns trigger
language plpgsql
as $$
declare
  v_ok boolean := true;
begin
  if tg_table_name in ('forge_chemical_components','forge_chemical_sds','forge_chemical_containers','forge_chemical_exposures','forge_chemical_inventory_log') then
    v_ok := exists (select 1 from public.forge_chemicals where id = new.chemical_id and organization_id = new.organization_id);
  end if;
  if v_ok and tg_table_name = 'forge_chemical_containers' then
    v_ok := exists (select 1 from public.locations where id = new.location_id and organization_id = new.organization_id);
  end if;
  if v_ok and tg_table_name = 'forge_chemical_exposures' then
    v_ok := (new.personnel_id is null or exists (select 1 from public.forge_personnel where id = new.personnel_id and organization_id = new.organization_id))
        and (new.location_id is null or exists (select 1 from public.locations where id = new.location_id and organization_id = new.organization_id));
  end if;
  if v_ok and tg_table_name = 'forge_chemical_sds' and to_jsonb(new)->>'document_id' is not null then
    v_ok := exists (select 1 from public.forge_documents where id = (to_jsonb(new)->>'document_id')::uuid and organization_id = new.organization_id);
  end if;
  if not v_ok then
    raise exception 'Linked records must belong to the same company.' using errcode = '42501';
  end if;
  return new;
end;
$$;

do $$
declare
  v_t text;
begin
  foreach v_t in array array['forge_chemicals','forge_chemical_components','forge_chemical_sds','forge_chemical_containers','forge_chemical_inventory_log','forge_chemical_exposures']
  loop
    execute format('drop trigger if exists %I on public.%I', v_t || '_workflow', v_t);
    execute format('create trigger %I before insert or update or delete on public.%I for each row execute function public.forge_chemical_workflow_guard()', v_t || '_workflow', v_t);
  end loop;
  foreach v_t in array array['forge_chemical_sds','forge_chemical_inventory_log','forge_chemical_exposures']
  loop
    execute format('drop trigger if exists %I on public.%I', v_t || '_append_only', v_t);
    execute format('create trigger %I before update or delete on public.%I for each row execute function public.forge_chemical_append_only_guard()', v_t || '_append_only', v_t);
  end loop;
  foreach v_t in array array['forge_chemical_components','forge_chemical_sds','forge_chemical_containers','forge_chemical_inventory_log','forge_chemical_exposures']
  loop
    execute format('drop trigger if exists %I on public.%I', v_t || '_company', v_t);
    execute format('create trigger %I before insert or update on public.%I for each row execute function public.forge_chemical_company_guard()', v_t || '_company', v_t);
  end loop;
end;
$$;

-- Activity is append-only too.
drop trigger if exists forge_chemical_activity_append_only on public.forge_chemical_activity;
create trigger forge_chemical_activity_append_only before update or delete on public.forge_chemical_activity
for each row execute function public.forge_chemical_append_only_guard();

-- SDS files.
insert into storage.buckets (id, name, public, file_size_limit)
values ('forge-chemical-sds', 'forge-chemical-sds', false, 26214400)
on conflict (id) do update set public = false, file_size_limit = excluded.file_size_limit;

-- ---------------------------------------------------------------------------
-- Access: server only
-- ---------------------------------------------------------------------------

alter table public.forge_chemical_settings enable row level security;
alter table public.forge_chemicals enable row level security;
alter table public.forge_chemical_components enable row level security;
alter table public.forge_chemical_sds enable row level security;
alter table public.forge_chemical_containers enable row level security;
alter table public.forge_chemical_inventory_log enable row level security;
alter table public.forge_chemical_exposures enable row level security;
alter table public.forge_chemical_activity enable row level security;
alter table public.forge_chemical_notice_log enable row level security;
revoke all on public.forge_chemical_settings, public.forge_chemicals, public.forge_chemical_components, public.forge_chemical_sds,
  public.forge_chemical_containers, public.forge_chemical_inventory_log, public.forge_chemical_exposures, public.forge_chemical_activity,
  public.forge_chemical_notice_log
  from anon, authenticated;
grant all on public.forge_chemical_settings, public.forge_chemicals, public.forge_chemical_components, public.forge_chemical_sds,
  public.forge_chemical_containers, public.forge_chemical_inventory_log, public.forge_chemical_exposures, public.forge_chemical_activity,
  public.forge_chemical_notice_log
  to service_role;

do $$
declare
  v_fn text;
begin
  foreach v_fn in array array[
    'forge_chemical_settings_for(uuid)',
    'forge_chemical_today(uuid)',
    'forge_chemical_log(uuid, uuid, text, text, uuid, jsonb)',
    'forge_chemical_storage_problems(uuid, uuid, jsonb, uuid)',
    'forge_chemical_standing(uuid, uuid)',
    'forge_chemical_save(uuid, uuid, uuid, jsonb, jsonb)',
    'forge_chemical_review(uuid, uuid, uuid, text, text, text, uuid[])',
    'forge_chemical_discontinue(uuid, uuid, uuid, text)',
    'forge_chemical_add_sds(uuid, uuid, uuid, jsonb)',
    'forge_chemical_confirm_sds(uuid, uuid, uuid, text)',
    'forge_chemical_container_save(uuid, uuid, uuid, jsonb)',
    'forge_chemical_container_count(uuid, uuid, uuid, integer, text)',
    'forge_chemical_container_dispose(uuid, uuid, uuid, text)',
    'forge_chemical_record_exposure(uuid, uuid, jsonb)',
    'forge_chemical_link_capa(uuid, uuid, uuid, uuid)'
  ]
  loop
    execute format('revoke all on function public.%s from public, anon, authenticated', v_fn);
    execute format('grant execute on function public.%s to service_role', v_fn);
  end loop;
end;
$$;

revoke all on function public.forge_chemical_workflow_guard() from public, anon, authenticated;
revoke all on function public.forge_chemical_append_only_guard() from public, anon, authenticated;
revoke all on function public.forge_chemical_company_guard() from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- Permissions
-- ---------------------------------------------------------------------------

insert into public.forge_permission_registry
  (permission_key, feature_key, name, description, permission_group, action, tenant_assignable, tenant_can_scope, default_scope, is_sensitive, requires_confirmation, audit_use, danger_level, sort_order)
values
  ('chemicals.view', 'chemical_safety', 'View Chemical Safety', 'See chemicals, safety data sheets and the inventory. Location scope sees the inventory at its own locations.', 'Chemical Safety', 'view', true, true, 'organization', false, false, true, 'normal', 10),
  ('chemicals.request', 'chemical_safety', 'Request Chemicals', 'Request a new chemical for approval.', 'Chemical Safety', 'request', true, true, 'organization', false, false, true, 'normal', 20),
  ('chemicals.inventory', 'chemical_safety', 'Keep Chemical Inventory', 'Add, move, count and dispose of containers, and add safety data sheets.', 'Chemical Safety', 'inventory', true, true, 'organization', false, false, true, 'normal', 30),
  ('chemicals.approve', 'chemical_safety', 'Approve Chemicals', 'Approve, restrict or reject requested chemicals, and see and record exposure monitoring.', 'Chemical Safety', 'approve', true, true, 'organization', false, true, true, 'sensitive', 40),
  ('chemicals.manage', 'chemical_safety', 'Manage Chemical Safety', 'Edit the catalog, discontinue chemicals, exposure monitoring and settings.', 'Chemical Safety', 'manage', true, true, 'organization', false, true, true, 'sensitive', 50)
on conflict (permission_key) do update
set feature_key = excluded.feature_key, name = excluded.name, description = excluded.description, permission_group = excluded.permission_group,
    action = excluded.action, tenant_can_scope = excluded.tenant_can_scope, default_scope = excluded.default_scope,
    requires_confirmation = excluded.requires_confirmation, is_sensitive = excluded.is_sensitive, danger_level = excluded.danger_level,
    sort_order = excluded.sort_order, updated_at = now();

insert into public.forge_role_template_permissions (template_id, permission_id, allowed, scope)
select rt.id, p.id, true, v.scope
from (values
  ('read-only', 'chemicals.view', 'organization'),
  ('standard-user', 'chemicals.view', 'location'),
  ('standard-user', 'chemicals.request', 'location'),
  ('supervisor', 'chemicals.view', 'location'),
  ('supervisor', 'chemicals.request', 'location'),
  ('supervisor', 'chemicals.inventory', 'location'),
  ('safety-manager', 'chemicals.view', 'organization'),
  ('safety-manager', 'chemicals.request', 'organization'),
  ('safety-manager', 'chemicals.inventory', 'organization'),
  ('safety-manager', 'chemicals.approve', 'organization'),
  ('safety-manager', 'chemicals.manage', 'organization'),
  ('company-admin', 'chemicals.view', 'organization'),
  ('company-admin', 'chemicals.request', 'organization'),
  ('company-admin', 'chemicals.inventory', 'organization'),
  ('company-admin', 'chemicals.approve', 'organization'),
  ('company-admin', 'chemicals.manage', 'organization')
) as v(template_key, permission_key, scope)
join public.forge_role_templates rt on rt.template_key = v.template_key
join public.forge_permission_registry p on p.permission_key = v.permission_key
on conflict (template_id, permission_id) do update set allowed = true, scope = excluded.scope;

insert into public.forge_tenant_role_permissions (role_id, permission_id, allowed, scope)
select r.id, p.id, true, v.scope
from (values
  ('read-only', 'chemicals.view', 'organization'),
  ('employee', 'chemicals.view', 'location'),
  ('employee', 'chemicals.request', 'location'),
  ('supervisor', 'chemicals.view', 'location'),
  ('supervisor', 'chemicals.request', 'location'),
  ('supervisor', 'chemicals.inventory', 'location'),
  ('location-administrator', 'chemicals.view', 'location'),
  ('location-administrator', 'chemicals.request', 'location'),
  ('location-administrator', 'chemicals.inventory', 'location'),
  ('location-administrator', 'chemicals.approve', 'location'),
  ('company-administrator', 'chemicals.view', 'organization'),
  ('company-administrator', 'chemicals.request', 'organization'),
  ('company-administrator', 'chemicals.inventory', 'organization'),
  ('company-administrator', 'chemicals.approve', 'organization'),
  ('company-administrator', 'chemicals.manage', 'organization'),
  ('company-owner', 'chemicals.view', 'organization'),
  ('company-owner', 'chemicals.request', 'organization'),
  ('company-owner', 'chemicals.inventory', 'organization'),
  ('company-owner', 'chemicals.approve', 'organization'),
  ('company-owner', 'chemicals.manage', 'organization')
) as v(role_key, permission_key, scope)
join public.forge_tenant_roles r on r.role_key = v.role_key
join public.forge_permission_registry p on p.permission_key = v.permission_key
on conflict (role_id, permission_id) do update set allowed = true, scope = excluded.scope;
