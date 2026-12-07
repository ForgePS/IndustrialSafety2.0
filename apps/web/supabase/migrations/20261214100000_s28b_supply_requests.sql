-- Port slice 28b: Safety Supply requests and QR request stations.
--
-- 1.0 let people ask for safety supplies from a request QR ("station") or in the app; the safety team reviewed, approved
-- (reserving stock), backordered, denied, marked ready for pickup and fulfilled them. This brings that to 2.0:
--
--   * forge_supply_stations: a request station at a supply room. Its sticker is a QR code of its own
--     (forge_qr_codes.target_type 'supply_station'; the QR keeps the access mode, the station keeps what is offered):
--     contractors and visitors allowed, custom items, urgent requests, notes, which items are offered (every requestable
--     item, chosen categories, chosen items, or only what is in stock in the room), how much stock is shown, and who is told.
--   * forge_supply_requests (SSR-), forge_supply_request_lines and forge_supply_request_events (the timeline).
--   * Statuses: submitted -> in_review -> approved (stock reserved) -> ready -> fulfilled (through the slice 28 issue, so
--     training, lots, units, assignment and signature all apply), or backordered, denied, cancelled; partially_fulfilled
--     while some approved stock is still to be handed over. Reservations are released when a request is fulfilled,
--     closed or cancelled.
--   * Fixes from 1.0: approving reserved stock with a read-then-write (two approvals could reserve the same stock); stock
--     here is reserved through forge_supply_apply, which locks the row. Requests could be fulfilled past what was approved
--     for custom lines, and denying an approved request left its reservation; neither can happen here. The public status
--     page shows only the request, never the person's details.
--   * New permission supplies.request: ask for supplies for yourself in the app and see your own requests (every role,
--     employees included). Reviewing, approving and fulfilling need supplies.issue at the room's location; stations need
--     supplies.manage there.

-- ---------------------------------------------------------------------------
-- Menu: My supply requests (for everyone who may request)
-- ---------------------------------------------------------------------------

insert into public.forge_experience_elements
  (element_key, feature_id, element_type, name, default_label, default_description, route, component_key, category, sort_order, platform_enabled, protection_level, tenant_edit_mode, location_edit_mode, user_edit_mode, can_hide, can_rename, can_reorder, can_duplicate, can_delete, settings)
select 'nav.supply_requests_mine', f.id, 'menu', 'My Supply Requests', 'My Supply Requests', 'Ask for safety supplies and PPE, and follow your requests.', '/supplies/my-requests', 'supplies-my-requests', 'Equipment & Operations', 189, true,
  'configurable', 'presentation', 'presentation', 'preference', true, true, true, false, false,
  '{"route_live": true, "required_permission": "supplies.request"}'::jsonb
from public.forge_feature_registry f
where f.feature_key = 'safety_supplies'
on conflict (element_key) do update
set feature_id = excluded.feature_id, route = excluded.route, category = excluded.category,
    default_description = excluded.default_description, sort_order = excluded.sort_order,
    settings = coalesce(public.forge_experience_elements.settings, '{}'::jsonb) || excluded.settings,
    updated_at = now();

-- ---------------------------------------------------------------------------
-- Tables
-- ---------------------------------------------------------------------------

create table if not exists public.forge_supply_stations (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  name text not null check (btrim(name) <> ''),
  description text,
  supply_location_id uuid not null references public.forge_supply_locations(id) on delete restrict,
  location_id uuid not null references public.locations(id) on delete restrict,
  work_area text,
  allow_contractors boolean not null default false,
  allow_custom_items boolean not null default false,
  allow_urgent boolean not null default true,
  allow_notes boolean not null default true,
  catalog_mode text not null default 'requestable' check (catalog_mode in ('requestable','categories','items','in_stock')),
  category_ids uuid[] not null default '{}',
  item_ids uuid[] not null default '{}',
  stock_display text not null default 'availability' check (stock_display in ('hidden','availability','exact')),
  allow_out_of_stock boolean not null default true,
  notify_user_ids uuid[] not null default '{}',
  status text not null default 'active' check (status in ('active','inactive','archived')),
  created_by uuid references auth.users(id) on delete set null,
  updated_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists forge_supply_stations_org_idx on public.forge_supply_stations (organization_id, status);

create table if not exists public.forge_supply_requests (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  request_number text not null,
  supply_location_id uuid not null references public.forge_supply_locations(id) on delete restrict,
  location_id uuid not null references public.locations(id) on delete restrict,
  station_id uuid references public.forge_supply_stations(id) on delete restrict,
  qr_code_id uuid references public.forge_qr_codes(id) on delete set null,
  source text not null check (source in ('app','qr')),
  requester_kind text not null check (requester_kind in ('employee','contractor','visitor')),
  personnel_id uuid references public.forge_personnel(id) on delete restrict,
  department_id uuid references public.forge_departments(id) on delete set null,
  requester_name text not null check (btrim(requester_name) <> ''),
  requester_company text,
  requester_phone text,
  work_area text,
  priority text not null default 'routine' check (priority in ('routine','soon','urgent')),
  needed_by date,
  notes text,
  status text not null default 'submitted' check (status in ('submitted','in_review','backordered','approved','ready','partially_fulfilled','fulfilled','denied','cancelled')),
  assigned_user_id uuid references auth.users(id) on delete set null,
  employee_message text,
  denial_reason text,
  cancel_reason text,
  status_token_hash text,
  requested_by uuid references auth.users(id) on delete set null,
  submitted_at timestamptz not null default now(),
  reviewed_at timestamptz,
  approved_at timestamptz,
  approved_by uuid references auth.users(id) on delete set null,
  ready_at timestamptz,
  closed_at timestamptz,
  closed_by uuid references auth.users(id) on delete set null,
  updated_at timestamptz not null default now(),
  check (requester_kind <> 'employee' or personnel_id is not null)
);

create unique index if not exists forge_supply_requests_number_idx on public.forge_supply_requests (organization_id, request_number);
create unique index if not exists forge_supply_requests_token_idx on public.forge_supply_requests (status_token_hash) where status_token_hash is not null;
create index if not exists forge_supply_requests_status_idx on public.forge_supply_requests (organization_id, status, submitted_at desc);
create index if not exists forge_supply_requests_person_idx on public.forge_supply_requests (personnel_id, submitted_at desc);

create table if not exists public.forge_supply_request_lines (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  request_id uuid not null references public.forge_supply_requests(id) on delete cascade,
  line_number integer not null,
  item_id uuid references public.forge_supply_items(id) on delete restrict,
  variant_id uuid references public.forge_supply_variants(id) on delete restrict,
  custom_name text,
  custom_description text,
  quantity_requested numeric(14,4) not null check (quantity_requested > 0),
  quantity_approved numeric(14,4) not null default 0 check (quantity_approved >= 0),
  quantity_reserved numeric(14,4) not null default 0 check (quantity_reserved >= 0),
  quantity_issued numeric(14,4) not null default 0 check (quantity_issued >= 0),
  status text not null default 'pending' check (status in ('pending','approved','backordered','denied','fulfilled','cancelled')),
  expected_on date,
  status_note text,
  updated_at timestamptz not null default now(),
  check ((item_id is null) <> (custom_name is null)),
  check (quantity_approved <= quantity_requested and quantity_issued <= quantity_approved and quantity_reserved <= quantity_approved),
  unique (request_id, line_number)
);

create index if not exists forge_supply_request_lines_item_idx on public.forge_supply_request_lines (item_id);

create table if not exists public.forge_supply_request_events (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  request_id uuid not null references public.forge_supply_requests(id) on delete cascade,
  kind text not null check (kind in ('submitted','in_review','assigned','approved','backordered','denied','ready','fulfilled','cancelled','note')),
  from_status text,
  to_status text,
  message text,
  issue_id uuid references public.forge_supply_issues(id) on delete restrict,
  actor_user_id uuid references auth.users(id) on delete set null,
  actor_personnel_id uuid references public.forge_personnel(id) on delete set null,
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);

create index if not exists forge_supply_request_events_idx on public.forge_supply_request_events (request_id, created_at);

-- Request stations are logged with the rest of the supplies activity.
alter table public.forge_supply_activity drop constraint if exists forge_supply_activity_subject_kind_check;
alter table public.forge_supply_activity
  add constraint forge_supply_activity_subject_kind_check check (subject_kind in ('item','location','serial','lot','assignment','settings','category','station'));

-- ---------------------------------------------------------------------------
-- QR codes on request stations
-- ---------------------------------------------------------------------------

alter table public.forge_qr_codes drop constraint if exists forge_qr_codes_target_type_check;
alter table public.forge_qr_codes
  add constraint forge_qr_codes_target_type_check check (target_type in ('asset','location','form','vehicle','area','warehouse_rack','warehouse_dock','mfg_line','supply_station'));

create or replace function public.forge_guard_qr_target()
returns trigger
language plpgsql
set search_path = public
as $$
declare
  v_ok boolean;
begin
  if new.target_type = 'asset' then
    if not exists (select 1 from public.forge_assets where id = new.target_id and organization_id = new.organization_id) then
      raise exception 'QR target asset does not belong to this company.' using errcode = '23503';
    end if;
  elsif new.target_type = 'location' then
    if not exists (select 1 from public.locations where id = new.target_id and organization_id = new.organization_id) then
      raise exception 'QR target location does not belong to this company.' using errcode = '23503';
    end if;
  elsif new.target_type = 'form' then
    if not exists (select 1 from public.forge_form_templates where id = new.target_id and organization_id = new.organization_id) then
      raise exception 'QR target form does not belong to this company.' using errcode = '23503';
    end if;
  elsif new.target_type = 'vehicle' then
    if not exists (select 1 from public.forge_fleet_vehicles where id = new.target_id and organization_id = new.organization_id) then
      raise exception 'QR target vehicle does not belong to this company.' using errcode = '23503';
    end if;
  elsif new.target_type = 'area' then
    if to_regclass('public.forge_areas') is null then
      raise exception 'QR target area does not belong to this company.' using errcode = '23503';
    end if;
    execute 'select exists (select 1 from public.forge_areas where id = $1 and organization_id = $2)' into v_ok using new.target_id, new.organization_id;
    if not v_ok then
      raise exception 'QR target area does not belong to this company.' using errcode = '23503';
    end if;
  elsif new.target_type = 'warehouse_rack' then
    if not exists (select 1 from public.forge_warehouse_racks where id = new.target_id and organization_id = new.organization_id) then
      raise exception 'QR target rack does not belong to this company.' using errcode = '23503';
    end if;
  elsif new.target_type = 'warehouse_dock' then
    if not exists (select 1 from public.forge_warehouse_docks where id = new.target_id and organization_id = new.organization_id) then
      raise exception 'QR target dock door does not belong to this company.' using errcode = '23503';
    end if;
  elsif new.target_type = 'mfg_line' then
    if not exists (select 1 from public.forge_mfg_lines where id = new.target_id and organization_id = new.organization_id) then
      raise exception 'QR target production line does not belong to this company.' using errcode = '23503';
    end if;
  elsif new.target_type = 'supply_station' then
    if not exists (select 1 from public.forge_supply_stations where id = new.target_id and organization_id = new.organization_id) then
      raise exception 'QR target supply request station does not belong to this company.' using errcode = '23503';
    end if;
  end if;

  return new;
end;
$$;

-- ---------------------------------------------------------------------------
-- Stations
-- ---------------------------------------------------------------------------

-- Add or change a request station. p_data: { name, description, supply_location_id, work_area, allow_contractors,
-- allow_custom_items, allow_urgent, allow_notes, catalog_mode, category_ids, item_ids, stock_display, allow_out_of_stock,
-- notify_user_ids, status: active | inactive }
create or replace function public.forge_supply_station_save(p_organization_id uuid, p_actor_user_id uuid, p_station_id uuid, p_data jsonb)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_id uuid := p_station_id;
  v_name text := nullif(btrim(p_data->>'name'), '');
  v_room uuid := nullif(p_data->>'supply_location_id', '')::uuid;
  v_location uuid;
  v_mode text := coalesce(nullif(p_data->>'catalog_mode', ''), 'requestable');
  v_display text := coalesce(nullif(p_data->>'stock_display', ''), 'availability');
  v_status text := coalesce(nullif(p_data->>'status', ''), 'active');
  v_categories uuid[] := coalesce((select array_agg(distinct value::uuid) from jsonb_array_elements_text(coalesce(p_data->'category_ids', '[]'::jsonb))), '{}');
  v_items uuid[] := coalesce((select array_agg(distinct value::uuid) from jsonb_array_elements_text(coalesce(p_data->'item_ids', '[]'::jsonb))), '{}');
  v_notify uuid[] := coalesce((select array_agg(distinct value::uuid) from jsonb_array_elements_text(coalesce(p_data->'notify_user_ids', '[]'::jsonb))), '{}');
begin
  perform set_config('forge.supply_workflow', 'on', true);
  if v_name is null then
    raise exception 'Give the request station a name.' using errcode = '22023';
  end if;
  select location_id into v_location from public.forge_supply_locations where id = v_room and organization_id = p_organization_id and archived_at is null;
  if v_location is null then
    raise exception 'Choose the supply room requests are filled from.' using errcode = '22023';
  end if;
  if v_mode not in ('requestable','categories','items','in_stock') or v_display not in ('hidden','availability','exact') or v_status not in ('active','inactive') then
    raise exception 'Some values are out of range. Check the form and try again.' using errcode = '22023';
  end if;
  if v_mode = 'categories' and cardinality(v_categories) = 0 then
    raise exception 'Choose the categories the station offers.' using errcode = '22023';
  end if;
  if v_mode = 'items' and cardinality(v_items) = 0 then
    raise exception 'Choose the items the station offers.' using errcode = '22023';
  end if;
  if exists (select 1 from unnest(v_categories) c where not exists (select 1 from public.forge_supply_categories where id = c and organization_id = p_organization_id))
     or exists (select 1 from unnest(v_items) i where not exists (select 1 from public.forge_supply_items where id = i and organization_id = p_organization_id)) then
    raise exception 'Linked records must belong to the same company.' using errcode = '42501';
  end if;
  if exists (select 1 from unnest(v_notify) u where not exists (
      select 1 from public.organization_memberships m where m.user_id = u and m.organization_id = p_organization_id and m.is_active)) then
    raise exception 'Only active members of the company can be told about requests.' using errcode = '22023';
  end if;

  if v_id is null then
    insert into public.forge_supply_stations (organization_id, name, description, supply_location_id, location_id, work_area, allow_contractors, allow_custom_items,
      allow_urgent, allow_notes, catalog_mode, category_ids, item_ids, stock_display, allow_out_of_stock, notify_user_ids, status, created_by, updated_by)
    values (p_organization_id, v_name, nullif(btrim(p_data->>'description'), ''), v_room, v_location, nullif(btrim(p_data->>'work_area'), ''),
      coalesce((p_data->>'allow_contractors')::boolean, false), coalesce((p_data->>'allow_custom_items')::boolean, false),
      coalesce((p_data->>'allow_urgent')::boolean, true), coalesce((p_data->>'allow_notes')::boolean, true),
      v_mode, case when v_mode = 'categories' then v_categories else '{}' end, case when v_mode = 'items' then v_items else '{}' end,
      v_display, coalesce((p_data->>'allow_out_of_stock')::boolean, true), v_notify, v_status, p_actor_user_id, p_actor_user_id)
    returning id into v_id;
    perform public.forge_supply_log(p_organization_id, 'station', v_id, 'created', 'Request station ' || v_name || ' added', p_actor_user_id);
  else
    update public.forge_supply_stations
    set name = v_name, description = nullif(btrim(p_data->>'description'), ''), supply_location_id = v_room, location_id = v_location,
        work_area = nullif(btrim(p_data->>'work_area'), ''),
        allow_contractors = coalesce((p_data->>'allow_contractors')::boolean, allow_contractors),
        allow_custom_items = coalesce((p_data->>'allow_custom_items')::boolean, allow_custom_items),
        allow_urgent = coalesce((p_data->>'allow_urgent')::boolean, allow_urgent),
        allow_notes = coalesce((p_data->>'allow_notes')::boolean, allow_notes),
        catalog_mode = v_mode,
        category_ids = case when v_mode = 'categories' then v_categories else '{}' end,
        item_ids = case when v_mode = 'items' then v_items else '{}' end,
        stock_display = v_display,
        allow_out_of_stock = coalesce((p_data->>'allow_out_of_stock')::boolean, allow_out_of_stock),
        notify_user_ids = v_notify, status = v_status, updated_by = p_actor_user_id, updated_at = now()
    where id = v_id and organization_id = p_organization_id and status <> 'archived';
    if not found then
      raise exception 'Request station not found.' using errcode = 'P0002';
    end if;
    perform public.forge_supply_log(p_organization_id, 'station', v_id, 'updated', 'Request station ' || v_name || ' changed', p_actor_user_id);
  end if;
  return v_id;
end;
$$;

create or replace function public.forge_supply_station_archive(p_organization_id uuid, p_actor_user_id uuid, p_station_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_name text;
begin
  perform set_config('forge.supply_workflow', 'on', true);
  update public.forge_supply_stations set status = 'archived', updated_by = p_actor_user_id, updated_at = now()
  where id = p_station_id and organization_id = p_organization_id and status <> 'archived'
  returning name into v_name;
  if v_name is null then
    raise exception 'Request station not found.' using errcode = 'P0002';
  end if;
  perform public.forge_supply_log(p_organization_id, 'station', p_station_id, 'archived', 'Request station ' || v_name || ' archived', p_actor_user_id);
end;
$$;

-- What a request can ask for: requestable, active items, narrowed by a station's catalog. available is what the room
-- has on hand less reservations (all sizes together).
create or replace function public.forge_supply_requestable_items(p_organization_id uuid, p_supply_location_id uuid, p_station_id uuid)
returns table (item_id uuid, item_number text, name text, description text, category_id uuid, unit_of_measure text, max_per_request numeric, available numeric, variants jsonb)
language sql
stable
security definer
set search_path = public
as $$
  with station as (
    select * from public.forge_supply_stations where id = p_station_id and organization_id = p_organization_id
  ), stock as (
    select s.item_id, sum(s.available) as available from public.forge_supply_stock s
    where s.organization_id = p_organization_id and s.supply_location_id = p_supply_location_id group by s.item_id
  )
  select i.id, i.item_number, i.name, i.description, i.category_id, i.unit_of_measure, i.max_per_request, coalesce(st.available, 0),
    coalesce((select jsonb_agg(jsonb_build_object('id', v.id, 'name', v.name) order by v.sort_order, v.name)
              from public.forge_supply_variants v where v.item_id = i.id and v.archived_at is null), '[]'::jsonb)
  from public.forge_supply_items i
  left join stock st on st.item_id = i.id
  left join station sn on true
  where i.organization_id = p_organization_id and i.archived_at is null and i.allow_requests
    and (p_station_id is null or (sn.id is not null and (
      sn.catalog_mode = 'requestable'
      or (sn.catalog_mode = 'categories' and i.category_id = any (sn.category_ids))
      or (sn.catalog_mode = 'items' and i.id = any (sn.item_ids))
      or (sn.catalog_mode = 'in_stock' and coalesce(st.available, 0) > 0))))
  order by i.name;
$$;

-- ---------------------------------------------------------------------------
-- Requests
-- ---------------------------------------------------------------------------

create or replace function public.forge_supply_request_event(p_request public.forge_supply_requests, p_kind text, p_from text, p_to text, p_message text,
  p_actor_user_id uuid, p_actor_personnel_id uuid default null, p_issue_id uuid default null, p_metadata jsonb default '{}'::jsonb)
returns void
language sql
security definer
set search_path = public
as $$
  insert into public.forge_supply_request_events (organization_id, request_id, kind, from_status, to_status, message, issue_id, actor_user_id, actor_personnel_id, metadata)
  values (p_request.organization_id, p_request.id, p_kind, p_from, p_to, nullif(btrim(p_message), ''), p_issue_id, p_actor_user_id, p_actor_personnel_id, coalesce(p_metadata, '{}'::jsonb));
$$;

-- A request, locked for a change, with its status checked.
create or replace function public.forge_supply_request_lock(p_organization_id uuid, p_request_id uuid, p_statuses text[])
returns public.forge_supply_requests
language plpgsql
security definer
set search_path = public
as $$
declare
  v public.forge_supply_requests;
begin
  select * into v from public.forge_supply_requests where id = p_request_id and organization_id = p_organization_id for update;
  if not found then
    raise exception 'Supply request not found.' using errcode = 'P0002';
  end if;
  if not (v.status = any (p_statuses)) then
    raise exception 'Supply request % is %: it can''t be changed that way now.', v.request_number, replace(v.status, '_', ' ') using errcode = '22023';
  end if;
  return v;
end;
$$;

-- Submit a request, from the app or a request station QR.
-- p_data: { source: app | qr, station_id, qr_code_id, supply_location_id (app), requester_kind: employee | contractor | visitor,
--           personnel_id, requester_name, requester_company, requester_phone, work_area, priority: routine | soon | urgent,
--           needed_by, notes, status_token_hash, actor_personnel_id,
--           lines: [{ item_id, variant_id, quantity } | { custom_name, custom_description, quantity }] }
-- Returns { id, request_number }.
create or replace function public.forge_supply_request_submit(p_organization_id uuid, p_actor_user_id uuid, p_data jsonb)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_source text := coalesce(nullif(p_data->>'source', ''), 'app');
  v_station public.forge_supply_stations;
  v_room uuid := nullif(p_data->>'supply_location_id', '')::uuid;
  v_location uuid;
  v_kind text := coalesce(nullif(p_data->>'requester_kind', ''), 'employee');
  v_person uuid := nullif(p_data->>'personnel_id', '')::uuid;
  v_department uuid;
  v_name text := nullif(btrim(p_data->>'requester_name'), '');
  v_priority text := coalesce(nullif(p_data->>'priority', ''), 'routine');
  v_notes text := nullif(btrim(p_data->>'notes'), '');
  v_line jsonb;
  v_item record;
  v_variant uuid;
  v_qty numeric;
  v_custom text;
  v_n integer := 0;
  v_request public.forge_supply_requests;
begin
  perform set_config('forge.supply_workflow', 'on', true);
  if v_source not in ('app','qr') or v_kind not in ('employee','contractor','visitor') or v_priority not in ('routine','soon','urgent') then
    raise exception 'Some values are out of range. Check the form and try again.' using errcode = '22023';
  end if;

  if v_source = 'qr' then
    select * into v_station from public.forge_supply_stations where id = nullif(p_data->>'station_id', '')::uuid and organization_id = p_organization_id;
    if not found or v_station.status <> 'active' then
      raise exception 'This request station isn''t taking requests.' using errcode = '22023';
    end if;
    v_room := v_station.supply_location_id;
    if v_kind <> 'employee' and not v_station.allow_contractors then
      raise exception 'This station takes requests from employees only.' using errcode = '22023';
    end if;
    if v_priority = 'urgent' and not v_station.allow_urgent then
      raise exception 'Urgent requests aren''t taken at this station.' using errcode = '22023';
    end if;
    if not v_station.allow_notes then
      v_notes := null;
    end if;
  end if;

  select location_id into v_location from public.forge_supply_locations where id = v_room and organization_id = p_organization_id and archived_at is null;
  if v_location is null then
    raise exception 'Choose the supply room to request from.' using errcode = '22023';
  end if;

  if v_kind = 'employee' then
    select btrim(coalesce(preferred_name, first_name, '') || ' ' || coalesce(last_name, '')), department_id into v_name, v_department
    from public.forge_personnel
    where id = v_person and organization_id = p_organization_id and archived_at is null and coalesce(employment_status, 'active') <> 'terminated';
    if v_name is null then
      raise exception 'Person not found.' using errcode = 'P0002';
    end if;
  else
    v_person := null;
    if v_name is null then
      raise exception 'Enter your name.' using errcode = '22023';
    end if;
  end if;

  if coalesce(jsonb_typeof(p_data->'lines'), '') <> 'array' or jsonb_array_length(p_data->'lines') = 0 then
    raise exception 'Add at least one item.' using errcode = '22023';
  end if;
  if jsonb_array_length(p_data->'lines') > 50 then
    raise exception 'A request can have at most 50 items.' using errcode = '22023';
  end if;

  insert into public.forge_supply_requests (organization_id, request_number, supply_location_id, location_id, station_id, qr_code_id, source, requester_kind,
    personnel_id, department_id, requester_name, requester_company, requester_phone, work_area, priority, needed_by, notes, status_token_hash, requested_by)
  values (p_organization_id, public.forge_supply_next_number(p_organization_id, 'SSR'), v_room, v_location, v_station.id,
    case when v_source = 'qr' then nullif(p_data->>'qr_code_id', '')::uuid end, v_source, v_kind, v_person, v_department, left(v_name, 160),
    left(nullif(btrim(p_data->>'requester_company'), ''), 160), left(nullif(btrim(p_data->>'requester_phone'), ''), 40),
    left(coalesce(nullif(btrim(p_data->>'work_area'), ''), v_station.work_area), 160), v_priority, nullif(p_data->>'needed_by', '')::date,
    left(v_notes, 2000), nullif(p_data->>'status_token_hash', ''), p_actor_user_id)
  returning * into v_request;

  for v_line in select * from jsonb_array_elements(p_data->'lines')
  loop
    v_n := v_n + 1;
    v_qty := nullif(v_line->>'quantity', '')::numeric;
    v_custom := nullif(btrim(v_line->>'custom_name'), '');
    if v_custom is not null then
      if v_source = 'qr' and not v_station.allow_custom_items then
        raise exception 'This station takes requests for listed items only.' using errcode = '22023';
      end if;
      if v_qty is null or v_qty <= 0 then
        raise exception 'Enter a quantity over zero for %.', v_custom using errcode = '22023';
      end if;
      insert into public.forge_supply_request_lines (organization_id, request_id, line_number, custom_name, custom_description, quantity_requested)
      values (p_organization_id, v_request.id, v_n, left(v_custom, 160), left(nullif(btrim(v_line->>'custom_description'), ''), 1000), v_qty);
      continue;
    end if;

    select * into v_item from public.forge_supply_requestable_items(p_organization_id, v_room, v_station.id) r where r.item_id = nullif(v_line->>'item_id', '')::uuid;
    if not found then
      raise exception 'That item can''t be requested here.' using errcode = '22023';
    end if;
    if v_qty is null or v_qty <= 0 then
      raise exception 'Enter a quantity over zero for %.', v_item.name using errcode = '22023';
    end if;
    if v_item.max_per_request is not null and v_qty > v_item.max_per_request then
      raise exception 'You can request at most % of % at a time.', trim_scale(v_item.max_per_request)::text, v_item.name using errcode = '22023';
    end if;
    v_variant := nullif(v_line->>'variant_id', '')::uuid;
    if jsonb_array_length(v_item.variants) > 0 and (v_variant is null or not exists (select 1 from jsonb_array_elements(v_item.variants) x where (x->>'id')::uuid = v_variant)) then
      raise exception 'Choose a size for %.', v_item.name using errcode = '22023';
    end if;
    if jsonb_array_length(v_item.variants) = 0 then
      v_variant := null;
    end if;
    if v_source = 'qr' and not v_station.allow_out_of_stock and v_item.available <= 0 then
      raise exception '% is out of stock here.', v_item.name using errcode = '22023';
    end if;
    insert into public.forge_supply_request_lines (organization_id, request_id, line_number, item_id, variant_id, quantity_requested)
    values (p_organization_id, v_request.id, v_n, v_item.item_id, v_variant, v_qty);
  end loop;

  perform public.forge_supply_request_event(v_request, 'submitted', null, 'submitted', null, p_actor_user_id, nullif(p_data->>'actor_personnel_id', '')::uuid,
    null, jsonb_build_object('source', v_source, 'priority', v_priority));
  return jsonb_build_object('id', v_request.id, 'request_number', v_request.request_number);
end;
$$;

-- Start reviewing (and take the request when nobody has it).
create or replace function public.forge_supply_request_review(p_organization_id uuid, p_actor_user_id uuid, p_request_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v public.forge_supply_requests := public.forge_supply_request_lock(p_organization_id, p_request_id, array['submitted']);
begin
  perform set_config('forge.supply_workflow', 'on', true);
  update public.forge_supply_requests
  set status = 'in_review', reviewed_at = now(), assigned_user_id = coalesce(assigned_user_id, p_actor_user_id), updated_at = now()
  where id = v.id;
  perform public.forge_supply_request_event(v, 'in_review', v.status, 'in_review', null, p_actor_user_id);
end;
$$;

-- Hand the request to someone. p_data: { assigned_user_id }
create or replace function public.forge_supply_request_assign(p_organization_id uuid, p_actor_user_id uuid, p_request_id uuid, p_data jsonb)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v public.forge_supply_requests := public.forge_supply_request_lock(p_organization_id, p_request_id,
    array['submitted','in_review','backordered','approved','ready','partially_fulfilled']);
  v_user uuid := nullif(p_data->>'assigned_user_id', '')::uuid;
begin
  perform set_config('forge.supply_workflow', 'on', true);
  if v_user is not null and not exists (select 1 from public.organization_memberships where user_id = v_user and organization_id = p_organization_id and is_active) then
    raise exception 'Only active members of the company can be given a request.' using errcode = '22023';
  end if;
  update public.forge_supply_requests set assigned_user_id = v_user, updated_at = now() where id = v.id;
  perform public.forge_supply_request_event(v, 'assigned', v.status, v.status, null, p_actor_user_id, null, null, jsonb_build_object('assigned_user_id', v_user));
end;
$$;

-- Approve: each line gets the quantity approved (0 denies the line). Stock lines reserve what is approved in the request's
-- supply room. p_data: { lines: [{ line_id, quantity, note }], message }
create or replace function public.forge_supply_request_approve(p_organization_id uuid, p_actor_user_id uuid, p_request_id uuid, p_data jsonb)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v public.forge_supply_requests := public.forge_supply_request_lock(p_organization_id, p_request_id, array['submitted','in_review','backordered']);
  v_line public.forge_supply_request_lines;
  v_given jsonb;
  v_qty numeric;
  v_any boolean := false;
begin
  perform set_config('forge.supply_workflow', 'on', true);
  for v_line in select * from public.forge_supply_request_lines where request_id = v.id order by line_number for update
  loop
    select x into v_given from jsonb_array_elements(coalesce(p_data->'lines', '[]'::jsonb)) x where x->>'line_id' = v_line.id::text limit 1;
    v_qty := coalesce(nullif(v_given->>'quantity', '')::numeric, v_line.quantity_requested);
    if v_qty < 0 or v_qty > v_line.quantity_requested then
      raise exception 'Approve between 0 and the % requested on line %.', trim_scale(v_line.quantity_requested)::text, v_line.line_number using errcode = '22023';
    end if;
    if v_qty = 0 then
      update public.forge_supply_request_lines set status = 'denied', quantity_approved = 0, status_note = nullif(btrim(v_given->>'note'), ''), updated_at = now() where id = v_line.id;
      continue;
    end if;
    v_any := true;
    if v_line.item_id is not null then
      perform public.forge_supply_apply(p_organization_id, p_actor_user_id, 'reserve', v_line.item_id, v_line.variant_id, v.supply_location_id, 0, v_qty,
        jsonb_build_object('personnel_id', v.personnel_id, 'department_id', v.department_id, 'reason', 'Reserved for request ' || v.request_number));
    end if;
    update public.forge_supply_request_lines
    set status = 'approved', quantity_approved = v_qty, quantity_reserved = case when item_id is not null then v_qty else 0 end,
        expected_on = null, status_note = nullif(btrim(v_given->>'note'), ''), updated_at = now()
    where id = v_line.id;
  end loop;
  if not v_any then
    raise exception 'Nothing is approved: deny the request instead.' using errcode = '22023';
  end if;
  update public.forge_supply_requests
  set status = 'approved', approved_at = now(), approved_by = p_actor_user_id, assigned_user_id = coalesce(assigned_user_id, p_actor_user_id),
      employee_message = coalesce(nullif(btrim(p_data->>'message'), ''), employee_message), updated_at = now()
  where id = v.id;
  perform public.forge_supply_request_event(v, 'approved', v.status, 'approved', p_data->>'message', p_actor_user_id);
end;
$$;

-- Backorder lines that can't be filled yet. p_data: { lines: [{ line_id, expected_on, note }], message }
create or replace function public.forge_supply_request_backorder(p_organization_id uuid, p_actor_user_id uuid, p_request_id uuid, p_data jsonb)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v public.forge_supply_requests := public.forge_supply_request_lock(p_organization_id, p_request_id, array['submitted','in_review','backordered']);
  v_given jsonb;
  v_count integer := 0;
begin
  perform set_config('forge.supply_workflow', 'on', true);
  for v_given in select * from jsonb_array_elements(coalesce(p_data->'lines', '[]'::jsonb))
  loop
    update public.forge_supply_request_lines
    set status = 'backordered', expected_on = nullif(v_given->>'expected_on', '')::date, status_note = nullif(btrim(v_given->>'note'), ''), updated_at = now()
    where id = nullif(v_given->>'line_id', '')::uuid and request_id = v.id and status in ('pending','backordered');
    if not found then
      raise exception 'Line not found on this request.' using errcode = 'P0002';
    end if;
    v_count := v_count + 1;
  end loop;
  if v_count = 0 then
    raise exception 'Choose the items on backorder.' using errcode = '22023';
  end if;
  update public.forge_supply_requests
  set status = 'backordered', assigned_user_id = coalesce(assigned_user_id, p_actor_user_id),
      employee_message = coalesce(nullif(btrim(p_data->>'message'), ''), employee_message), updated_at = now()
  where id = v.id;
  perform public.forge_supply_request_event(v, 'backordered', v.status, 'backordered', p_data->>'message', p_actor_user_id, null, null, jsonb_build_object('lines', v_count));
end;
$$;

-- Deny before anything is reserved. p_data: { reason, message }
create or replace function public.forge_supply_request_deny(p_organization_id uuid, p_actor_user_id uuid, p_request_id uuid, p_data jsonb)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v public.forge_supply_requests := public.forge_supply_request_lock(p_organization_id, p_request_id, array['submitted','in_review','backordered']);
  v_reason text := nullif(btrim(p_data->>'reason'), '');
begin
  perform set_config('forge.supply_workflow', 'on', true);
  if v_reason is null then
    raise exception 'Give the reason the request is denied.' using errcode = '22023';
  end if;
  update public.forge_supply_request_lines set status = 'denied', updated_at = now() where request_id = v.id;
  update public.forge_supply_requests
  set status = 'denied', denial_reason = left(v_reason, 1000), employee_message = coalesce(nullif(btrim(p_data->>'message'), ''), employee_message),
      closed_at = now(), closed_by = p_actor_user_id, updated_at = now()
  where id = v.id;
  perform public.forge_supply_request_event(v, 'denied', v.status, 'denied', v_reason, p_actor_user_id);
end;
$$;

-- Ready for pickup. p_data: { message }
create or replace function public.forge_supply_request_ready(p_organization_id uuid, p_actor_user_id uuid, p_request_id uuid, p_data jsonb)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v public.forge_supply_requests := public.forge_supply_request_lock(p_organization_id, p_request_id, array['approved','partially_fulfilled']);
begin
  perform set_config('forge.supply_workflow', 'on', true);
  update public.forge_supply_requests
  set status = 'ready', ready_at = now(), employee_message = coalesce(nullif(btrim(p_data->>'message'), ''), employee_message), updated_at = now()
  where id = v.id;
  perform public.forge_supply_request_event(v, 'ready', v.status, 'ready', p_data->>'message', p_actor_user_id);
end;
$$;

-- Release what is still reserved for a request's open lines.
create or replace function public.forge_supply_request_release(p_request public.forge_supply_requests, p_actor_user_id uuid, p_line_status text)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_line public.forge_supply_request_lines;
begin
  for v_line in select * from public.forge_supply_request_lines where request_id = p_request.id and status in ('pending','approved','backordered') for update
  loop
    if v_line.quantity_reserved > 0 then
      perform public.forge_supply_apply(p_request.organization_id, p_actor_user_id, 'release', v_line.item_id, v_line.variant_id, p_request.supply_location_id, 0,
        -v_line.quantity_reserved, jsonb_build_object('personnel_id', p_request.personnel_id, 'reason', 'Released from request ' || p_request.request_number));
    end if;
    update public.forge_supply_request_lines
    set quantity_reserved = 0,
        status = case when p_line_status = 'fulfilled' and quantity_issued = 0 then 'cancelled' else p_line_status end,
        updated_at = now()
    where id = v_line.id;
  end loop;
end;
$$;

-- Hand over approved supplies through the slice 28 issue (training, lots, units, assignment and signature all apply).
-- p_data: { signature_data_url, note, training_override_reason, close (release what is left and close the request),
--           lines: [{ line_id, quantity, lot_id, serial_ids, assign }] }
-- Custom lines are handed over outside stock: their quantity is recorded as issued. Returns the issue id (null when only
-- custom lines were handed over).
create or replace function public.forge_supply_request_fulfil(p_organization_id uuid, p_actor_user_id uuid, p_request_id uuid, p_data jsonb)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v public.forge_supply_requests := public.forge_supply_request_lock(p_organization_id, p_request_id, array['approved','ready','partially_fulfilled']);
  v_given jsonb;
  v_line public.forge_supply_request_lines;
  v_qty numeric;
  v_issue_lines jsonb := '[]'::jsonb;
  v_issue uuid;
  v_total numeric := 0;
  v_close boolean := coalesce((p_data->>'close')::boolean, false);
  v_open boolean;
  v_to text;
begin
  perform set_config('forge.supply_workflow', 'on', true);
  for v_given in select * from jsonb_array_elements(coalesce(p_data->'lines', '[]'::jsonb))
  loop
    select * into v_line from public.forge_supply_request_lines
    where id = nullif(v_given->>'line_id', '')::uuid and request_id = v.id and status = 'approved' for update;
    if not found then
      raise exception 'Line not found on this request, or not approved.' using errcode = 'P0002';
    end if;
    v_qty := nullif(v_given->>'quantity', '')::numeric;
    continue when v_qty is null or v_qty = 0;
    if v_qty < 0 or v_qty > v_line.quantity_approved - v_line.quantity_issued then
      raise exception 'Hand over at most % on line % (approved and not yet handed over).',
        trim_scale(v_line.quantity_approved - v_line.quantity_issued)::text, v_line.line_number using errcode = '22023';
    end if;
    v_total := v_total + v_qty;
    if v_line.item_id is not null then
      -- The reservation is used up by what is handed over; the issue then takes the stock.
      if v_line.quantity_reserved > 0 then
        perform public.forge_supply_apply(p_organization_id, p_actor_user_id, 'release', v_line.item_id, v_line.variant_id, v.supply_location_id, 0,
          -least(v_line.quantity_reserved, v_qty), jsonb_build_object('personnel_id', v.personnel_id, 'reason', 'Handed over for request ' || v.request_number));
      end if;
      v_issue_lines := v_issue_lines || jsonb_build_array(jsonb_build_object('item_id', v_line.item_id, 'variant_id', v_line.variant_id, 'quantity', v_qty,
        'lot_id', v_given->'lot_id', 'serial_ids', coalesce(v_given->'serial_ids', '[]'::jsonb), 'assign', v_given->'assign'));
    end if;
    update public.forge_supply_request_lines
    set quantity_issued = quantity_issued + v_qty, quantity_reserved = greatest(quantity_reserved - v_qty, 0),
        status = case when quantity_issued + v_qty >= quantity_approved then 'fulfilled' else status end, updated_at = now()
    where id = v_line.id;
  end loop;
  if v_total = 0 and not v_close then
    raise exception 'Enter what is being handed over.' using errcode = '22023';
  end if;

  if jsonb_array_length(v_issue_lines) > 0 then
    v_issue := public.forge_supply_issue(p_organization_id, p_actor_user_id, jsonb_build_object(
      'supply_location_id', v.supply_location_id, 'personnel_id', v.personnel_id, 'department_id', v.department_id, 'recipient_name', v.requester_name,
      'signature_data_url', p_data->'signature_data_url', 'training_override_reason', p_data->'training_override_reason',
      'note', coalesce(nullif(btrim(p_data->>'note'), ''), 'Request ' || v.request_number), 'lines', v_issue_lines));
  end if;

  if v_close then
    perform public.forge_supply_request_release(v, p_actor_user_id, 'fulfilled');
  end if;
  v_open := exists (select 1 from public.forge_supply_request_lines where request_id = v.id and status in ('approved','backordered','pending'));
  v_to := case when v_open then 'partially_fulfilled' else 'fulfilled' end;
  update public.forge_supply_requests
  set status = v_to, closed_at = case when v_open then null else now() end, closed_by = case when v_open then null else p_actor_user_id end, updated_at = now()
  where id = v.id;
  perform public.forge_supply_request_event(v, 'fulfilled', v.status, v_to, p_data->>'note', p_actor_user_id, null, v_issue, jsonb_build_object('quantity', v_total, 'closed', v_close));
  return v_issue;
end;
$$;

-- Cancel an open request (the requester, or the supplies team), releasing anything reserved. p_data: { reason, actor_personnel_id }
create or replace function public.forge_supply_request_cancel(p_organization_id uuid, p_actor_user_id uuid, p_request_id uuid, p_data jsonb)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v public.forge_supply_requests := public.forge_supply_request_lock(p_organization_id, p_request_id,
    array['submitted','in_review','backordered','approved','ready','partially_fulfilled']);
  v_reason text := nullif(btrim(p_data->>'reason'), '');
begin
  perform set_config('forge.supply_workflow', 'on', true);
  if v_reason is null then
    raise exception 'Give the reason the request is cancelled.' using errcode = '22023';
  end if;
  perform public.forge_supply_request_release(v, p_actor_user_id, 'cancelled');
  update public.forge_supply_requests
  set status = 'cancelled', cancel_reason = left(v_reason, 1000), closed_at = now(), closed_by = p_actor_user_id, updated_at = now()
  where id = v.id;
  perform public.forge_supply_request_event(v, 'cancelled', v.status, 'cancelled', v_reason, p_actor_user_id, nullif(p_data->>'actor_personnel_id', '')::uuid);
end;
$$;

-- A note on the timeline, and optionally a new message for the requester. p_data: { note, message }
create or replace function public.forge_supply_request_note(p_organization_id uuid, p_actor_user_id uuid, p_request_id uuid, p_data jsonb)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v public.forge_supply_requests := public.forge_supply_request_lock(p_organization_id, p_request_id,
    array['submitted','in_review','backordered','approved','ready','partially_fulfilled','fulfilled','denied','cancelled']);
  v_note text := nullif(btrim(p_data->>'note'), '');
  v_message text := nullif(btrim(p_data->>'message'), '');
begin
  perform set_config('forge.supply_workflow', 'on', true);
  if v_note is null and v_message is null then
    raise exception 'Write a note or a message.' using errcode = '22023';
  end if;
  if v_message is not null then
    update public.forge_supply_requests set employee_message = left(v_message, 1000), updated_at = now() where id = v.id;
  end if;
  perform public.forge_supply_request_event(v, 'note', v.status, v.status, coalesce(v_note, v_message), p_actor_user_id, null, null,
    jsonb_build_object('message', v_message is not null));
end;
$$;

-- ---------------------------------------------------------------------------
-- Guards (the slice 28 guards, extended to the new tables and links)
-- ---------------------------------------------------------------------------

-- Same as slice 28, plus request events are kept as recorded.
create or replace function public.forge_supply_record_guard()
returns trigger
language plpgsql
as $$
begin
  if pg_trigger_depth() > 1 then
    return coalesce(new, old);
  end if;
  if tg_op = 'DELETE' then
    raise exception 'Safety supply records are kept.' using errcode = '42501';
  end if;
  if tg_table_name in ('forge_supply_movements','forge_supply_issues','forge_supply_transfers','forge_supply_activity','forge_supply_request_events') then
    raise exception 'This record can''t be changed.' using errcode = '42501';
  end if;
  if tg_table_name = 'forge_supply_assignments' then
    if old.status = 'returned' then
      raise exception 'A returned assignment can''t be changed.' using errcode = '42501';
    end if;
    if (to_jsonb(new) - array['status','returned_at','returned_by','return_condition','return_disposition','return_supply_location_id','return_note'])
       is distinct from (to_jsonb(old) - array['status','returned_at','returned_by','return_condition','return_disposition','return_supply_location_id','return_note']) then
      raise exception 'What was issued can''t be changed.' using errcode = '42501';
    end if;
  end if;
  return new;
end;
$$;

create or replace function public.forge_supply_company_guard()
returns trigger
language plpgsql
as $$
declare
  j jsonb := to_jsonb(new);
  v_org uuid := new.organization_id;
  v_ok boolean := true;
  v_col text;
  v_table text;
begin
  -- Fields are read through jsonb: not every table has every column.
  for v_col, v_table in
    select * from (values
      ('item_id', 'forge_supply_items'), ('variant_id', 'forge_supply_variants'), ('category_id', 'forge_supply_categories'),
      ('supply_location_id', 'forge_supply_locations'), ('from_supply_location_id', 'forge_supply_locations'), ('to_supply_location_id', 'forge_supply_locations'),
      ('return_supply_location_id', 'forge_supply_locations'), ('primary_supply_location_id', 'forge_supply_locations'), ('parent_id', 'forge_supply_locations'),
      ('location_id', 'locations'), ('personnel_id', 'forge_personnel'), ('assigned_personnel_id', 'forge_personnel'), ('custodian_personnel_id', 'forge_personnel'),
      ('actor_personnel_id', 'forge_personnel'),
      ('department_id', 'forge_departments'), ('lot_id', 'forge_supply_lots'), ('serial_id', 'forge_supply_serials'), ('issue_id', 'forge_supply_issues'),
      ('transfer_id', 'forge_supply_transfers'), ('assignment_id', 'forge_supply_assignments'),
      ('station_id', 'forge_supply_stations'), ('request_id', 'forge_supply_requests'), ('qr_code_id', 'forge_qr_codes')
    ) as m(col, tbl)
  loop
    continue when not (j ? v_col) or j->>v_col is null;
    execute format('select exists (select 1 from public.%I where id = $1 and organization_id = $2)', v_table) into v_ok using (j->>v_col)::uuid, v_org;
    exit when not v_ok;
  end loop;
  if v_ok and tg_table_name in ('forge_supply_stock','forge_supply_lots','forge_supply_movements','forge_supply_request_lines') and j->>'variant_id' is not null then
    v_ok := exists (select 1 from public.forge_supply_variants where id = (j->>'variant_id')::uuid and item_id = (j->>'item_id')::uuid);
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
  foreach v_t in array array['forge_supply_stations','forge_supply_requests','forge_supply_request_lines','forge_supply_request_events']
  loop
    execute format('drop trigger if exists %I on public.%I', v_t || '_workflow', v_t);
    execute format('create trigger %I before insert or update or delete on public.%I for each row execute function public.forge_supply_workflow_guard()', v_t || '_workflow', v_t);
    execute format('drop trigger if exists %I on public.%I', v_t || '_company', v_t);
    execute format('create trigger %I before insert or update on public.%I for each row execute function public.forge_supply_company_guard()', v_t || '_company', v_t);
  end loop;
  execute 'drop trigger if exists forge_supply_request_events_record on public.forge_supply_request_events';
  execute 'create trigger forge_supply_request_events_record before update or delete on public.forge_supply_request_events for each row execute function public.forge_supply_record_guard()';
end;
$$;

-- ---------------------------------------------------------------------------
-- Access: server only
-- ---------------------------------------------------------------------------

do $$
declare
  v_t text;
  v_fn text;
begin
  foreach v_t in array array['forge_supply_stations','forge_supply_requests','forge_supply_request_lines','forge_supply_request_events']
  loop
    execute format('alter table public.%I enable row level security', v_t);
    execute format('revoke all on public.%I from anon, authenticated', v_t);
    execute format('grant all on public.%I to service_role', v_t);
  end loop;
  foreach v_fn in array array[
    'forge_supply_station_save(uuid, uuid, uuid, jsonb)',
    'forge_supply_station_archive(uuid, uuid, uuid)',
    'forge_supply_requestable_items(uuid, uuid, uuid)',
    'forge_supply_request_event(public.forge_supply_requests, text, text, text, text, uuid, uuid, uuid, jsonb)',
    'forge_supply_request_lock(uuid, uuid, text[])',
    'forge_supply_request_submit(uuid, uuid, jsonb)',
    'forge_supply_request_review(uuid, uuid, uuid)',
    'forge_supply_request_assign(uuid, uuid, uuid, jsonb)',
    'forge_supply_request_approve(uuid, uuid, uuid, jsonb)',
    'forge_supply_request_backorder(uuid, uuid, uuid, jsonb)',
    'forge_supply_request_deny(uuid, uuid, uuid, jsonb)',
    'forge_supply_request_ready(uuid, uuid, uuid, jsonb)',
    'forge_supply_request_release(public.forge_supply_requests, uuid, text)',
    'forge_supply_request_fulfil(uuid, uuid, uuid, jsonb)',
    'forge_supply_request_cancel(uuid, uuid, uuid, jsonb)',
    'forge_supply_request_note(uuid, uuid, uuid, jsonb)'
  ]
  loop
    execute format('revoke all on function public.%s from public, anon, authenticated', v_fn);
    execute format('grant execute on function public.%s to service_role', v_fn);
  end loop;
end;
$$;

revoke all on function public.forge_supply_record_guard() from public, anon, authenticated;
revoke all on function public.forge_supply_company_guard() from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- Permissions
-- ---------------------------------------------------------------------------

insert into public.forge_permission_registry
  (permission_key, feature_key, name, description, permission_group, action, tenant_assignable, tenant_can_scope, default_scope, is_sensitive, requires_confirmation, audit_use, danger_level, sort_order)
values
  ('supplies.request', 'safety_supplies', 'Request Safety Supplies', 'Ask for safety supplies and PPE for yourself and follow your own requests.', 'Safety Supplies', 'request', true, false, 'own', false, false, true, 'normal', 5)
on conflict (permission_key) do update
set feature_key = excluded.feature_key, name = excluded.name, description = excluded.description, permission_group = excluded.permission_group,
    action = excluded.action, tenant_can_scope = excluded.tenant_can_scope, default_scope = excluded.default_scope,
    is_sensitive = excluded.is_sensitive, danger_level = excluded.danger_level, sort_order = excluded.sort_order, updated_at = now();

insert into public.forge_role_template_permissions (template_id, permission_id, allowed, scope)
select rt.id, p.id, true, 'own'
from public.forge_role_templates rt
join public.forge_permission_registry p on p.permission_key = 'supplies.request'
where rt.template_key in ('read-only', 'standard-user', 'supervisor', 'safety-manager', 'company-admin')
on conflict (template_id, permission_id) do update set allowed = true, scope = excluded.scope;

insert into public.forge_tenant_role_permissions (role_id, permission_id, allowed, scope)
select r.id, p.id, true, 'own'
from public.forge_tenant_roles r
join public.forge_permission_registry p on p.permission_key = 'supplies.request'
where r.role_key in ('employee', 'read-only', 'supervisor', 'location-administrator', 'company-administrator', 'company-owner')
on conflict (role_id, permission_id) do update set allowed = true, scope = excluded.scope;
