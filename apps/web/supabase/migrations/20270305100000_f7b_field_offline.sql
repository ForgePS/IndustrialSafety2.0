-- Field slice F7b (docs/PORT_F7_FIELD_OFFLINE.md): truck inspections, forklift checks, supply requests and equipment
-- problems can be written on a phone without a connection and sent later.
--
-- Each is given its id by the phone, so one that is sent twice is recorded once. A resend is answered as the first was
-- only for the same person, company and truck; anyone else's id is refused without saying what it belongs to.
-- (forge_fleet_dvirs and forge_qr_issue_reports take their id from the server code, which makes the same check.)

-- ---------------------------------------------------------------------------
-- Receipts: the four new kinds
-- ---------------------------------------------------------------------------

alter table public.forge_field_sync_receipts drop constraint if exists forge_field_sync_receipts_kind_check;
alter table public.forge_field_sync_receipts add constraint forge_field_sync_receipts_kind_check check (kind in (
  'form.submit', 'inspection.answers', 'inspection.complete', 'observation.report', 'photo',
  'dvir.submit', 'forklift.check', 'supply.request', 'equipment.problem'
));

-- ---------------------------------------------------------------------------
-- Forklift checks: as in 20261124100000_s19_forklifts.sql, plus the phone's id and the time the check was done.
-- The old signature goes, so a call without the new arguments has one function to match.
-- ---------------------------------------------------------------------------

drop function if exists public.forge_forklift_record_check(uuid, uuid, uuid, uuid, numeric, jsonb, text, text, uuid);

create or replace function public.forge_forklift_record_check(
  p_organization_id uuid,
  p_forklift_id uuid,
  p_operator_personnel_id uuid,
  p_actor_user_id uuid,
  p_hour_meter numeric,
  p_answers jsonb,
  p_notes text default null,
  p_source text default 'app',
  p_qr_code_id uuid default null,
  p_check_id uuid default null,
  p_performed_at timestamptz default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_truck public.forge_forklifts;
  v_asset public.forge_assets;
  v_settings public.forge_forklift_settings := public.forge_forklift_settings_for(p_organization_id);
  v_operator_name text;
  v_problem text;
  v_item record;
  v_answer jsonb;
  v_value text;
  v_note text;
  v_count integer;
  v_snapshot jsonb := '[]'::jsonb;
  v_defects jsonb := '[]'::jsonb;
  v_critical_labels text[] := '{}';
  v_last numeric;
  v_check_id uuid;
  v_result text := 'pass';
  v_oos boolean := false;
  v_prior public.forge_forklift_checks;
  v_now timestamptz := clock_timestamp();
  -- A check that waited on a phone counts for when it was done, never for later than now or for long ago.
  v_performed timestamptz := case when p_performed_at between v_now - interval '60 days' and v_now then p_performed_at else v_now end;
begin
  perform set_config('forge.forklift_workflow', 'on', true);

  select * into v_truck from public.forge_forklifts where id = p_forklift_id and organization_id = p_organization_id;
  if not found then
    raise exception 'Forklift not found.' using errcode = 'P0002';
  end if;
  select * into v_asset from public.forge_assets where id = v_truck.asset_id for update;

  -- Sent before: answer as the first time. The first one may have taken the truck out of service, so this comes first.
  if p_check_id is not null then
    select * into v_prior from public.forge_forklift_checks where id = p_check_id;
    if found then
      if v_prior.organization_id <> p_organization_id or v_prior.forklift_id <> v_truck.id or p_actor_user_id is null
        or v_prior.performed_by_user_id is distinct from p_actor_user_id then
        raise exception 'This check could not be saved. Start the check again.' using errcode = '22023';
      end if;
      return jsonb_build_object('check_id', v_prior.id, 'result', v_prior.result, 'out_of_service', v_prior.took_out_of_service,
        'defects', (select count(*) from public.forge_forklift_defects where check_id = v_prior.id));
    end if;
  end if;

  if v_asset.retired_at is not null or v_asset.status = 'retired' then
    raise exception 'This forklift is retired.' using errcode = '22023';
  end if;
  if v_asset.status = 'out_of_service' then
    raise exception 'This forklift is out of service. Do not use it until it is returned to service.' using errcode = '22023';
  end if;

  if p_operator_personnel_id is null then
    raise exception 'Name the operator doing the check.' using errcode = '22023';
  end if;
  select btrim(first_name || ' ' || last_name) into v_operator_name
  from public.forge_personnel where id = p_operator_personnel_id and organization_id = p_organization_id and archived_at is null;
  if v_operator_name is null then
    raise exception 'That operator is not in this company.' using errcode = '22023';
  end if;

  if v_settings.require_authorized_operator then
    v_problem := public.forge_forklift_operator_problem(p_organization_id, p_operator_personnel_id, v_truck.truck_class);
    if v_problem is not null then
      raise exception '%', v_problem using errcode = '42501';
    end if;
  end if;

  if p_answers is null or jsonb_typeof(p_answers) <> 'array' then
    raise exception 'Answer the checklist.' using errcode = '22023';
  end if;

  for v_item in
    select i.*
    from public.forge_forklift_check_items i
    where (i.organization_id is null or i.organization_id = p_organization_id)
      and i.archived_at is null
      and (i.power_sources is null or v_truck.power_source = any (i.power_sources))
    order by case when i.section = 'visual' then 0 else 1 end, i.sort_order, i.label
  loop
    select count(*) into v_count from jsonb_array_elements(p_answers) a where a->>'item_id' = v_item.id::text;
    if v_count = 0 then
      raise exception 'Answer every item: "%" is missing.', v_item.label using errcode = '22023';
    end if;
    if v_count > 1 then
      raise exception '"%" is answered more than once.', v_item.label using errcode = '22023';
    end if;
    select a into v_answer from jsonb_array_elements(p_answers) a where a->>'item_id' = v_item.id::text;
    v_value := v_answer->>'answer';
    v_note := nullif(btrim(coalesce(v_answer->>'note', '')), '');
    if v_value is null or v_value not in ('ok','defect','na') then
      raise exception 'Answer "%" OK, defect or N/A.', v_item.label using errcode = '22023';
    end if;
    if v_value = 'na' and not v_item.allow_na then
      raise exception '"%" can''t be marked N/A.', v_item.label using errcode = '22023';
    end if;
    if v_value = 'defect' and v_note is null then
      raise exception 'Describe the defect for "%".', v_item.label using errcode = '22023';
    end if;
    if v_note is not null and char_length(v_note) > 1000 then
      raise exception 'The note for "%" is too long.', v_item.label using errcode = '22023';
    end if;

    v_snapshot := v_snapshot || jsonb_build_array(jsonb_build_object(
      'item_id', v_item.id, 'label', v_item.label, 'section', v_item.section, 'critical', v_item.critical,
      'answer', v_value, 'note', v_note
    ));
    if v_value = 'defect' then
      v_result := 'fail';
      v_defects := v_defects || jsonb_build_array(jsonb_build_object('item_id', v_item.id, 'label', v_item.label, 'critical', v_item.critical, 'note', v_note));
      if v_item.critical then
        v_critical_labels := v_critical_labels || v_item.label;
      end if;
    end if;
  end loop;

  -- Answers for items that don't exist or don't apply are refused, so nothing is silently dropped.
  if exists (
    select 1 from jsonb_array_elements(p_answers) a
    where not exists (select 1 from jsonb_array_elements(v_snapshot) s where s->>'item_id' = a->>'item_id')
  ) then
    raise exception 'The checklist changed. Reload the page and answer it again.' using errcode = '22023';
  end if;

  if p_hour_meter is not null then
    if p_hour_meter < 0 then
      raise exception 'The hour meter can''t be negative.' using errcode = '22023';
    end if;
    select reading into v_last from public.forge_asset_meter_readings
    where asset_id = v_truck.asset_id and meter_type = 'hours' and recorded_at <= v_performed order by recorded_at desc, created_at desc limit 1;
    if v_last is not null and p_hour_meter < v_last then
      raise exception 'The hour meter reading (%) is lower than the last reading (%).', p_hour_meter, v_last using errcode = '22023';
    end if;
  end if;

  v_oos := cardinality(v_critical_labels) > 0 and v_settings.critical_defect_out_of_service;

  insert into public.forge_forklift_checks (
    id, performed_at, organization_id, forklift_id, asset_id, location_id, operator_personnel_id, operator_name, performed_by_user_id,
    hour_meter, result, answers, notes, took_out_of_service, source, qr_code_id
  )
  values (
    coalesce(p_check_id, gen_random_uuid()), v_performed, p_organization_id, v_truck.id, v_truck.asset_id, v_asset.location_id, p_operator_personnel_id, v_operator_name, p_actor_user_id,
    p_hour_meter, v_result, v_snapshot, nullif(btrim(coalesce(p_notes, '')), ''), v_oos,
    case when p_source = 'qr_scan' then 'qr_scan' else 'app' end, p_qr_code_id
  )
  returning id into v_check_id;

  insert into public.forge_forklift_defects (
    organization_id, forklift_id, check_id, check_item_id, item_label, description, critical,
    reported_by_user_id, reported_by_personnel_id, reported_by_name
  )
  select p_organization_id, v_truck.id, v_check_id, (d->>'item_id')::uuid, d->>'label', d->>'note', (d->>'critical')::boolean,
    p_actor_user_id, p_operator_personnel_id, v_operator_name
  from jsonb_array_elements(v_defects) d;

  if p_hour_meter is not null then
    insert into public.forge_asset_meter_readings (organization_id, asset_id, meter_type, reading, unit, notes, recorded_by, recorded_at)
    values (p_organization_id, v_truck.asset_id, 'hours', p_hour_meter, 'hours', 'Pre-shift check', p_actor_user_id, v_performed);
  end if;

  if v_oos then
    perform public.forge_set_asset_service_status(
      p_organization_id, v_truck.asset_id, 'out_of_service',
      'Pre-shift check failed: ' || array_to_string(v_critical_labels, '; '), null,
      'forklift_check', p_qr_code_id, p_actor_user_id, p_operator_personnel_id, v_operator_name,
      'forklift_check', v_check_id
    );
  end if;

  perform public.forge_forklift_log(
    p_organization_id, v_truck.id, null, 'check',
    case when v_result = 'pass' then 'Pre-shift check passed'
         when v_oos then 'Pre-shift check failed; taken out of service'
         else 'Pre-shift check found ' || jsonb_array_length(v_defects) || ' non-critical defect(s)' end,
    p_actor_user_id, v_operator_name, jsonb_build_object('check_id', v_check_id)
  );

  return jsonb_build_object('check_id', v_check_id, 'result', v_result, 'out_of_service', v_oos, 'defects', jsonb_array_length(v_defects));
end;
$$;

revoke all on function public.forge_forklift_record_check(uuid, uuid, uuid, uuid, numeric, jsonb, text, text, uuid, uuid, timestamptz) from public, anon, authenticated;
grant execute on function public.forge_forklift_record_check(uuid, uuid, uuid, uuid, numeric, jsonb, text, text, uuid, uuid, timestamptz) to service_role;

-- ---------------------------------------------------------------------------
-- Supply requests: as in 20261214100000_s28b_supply_requests.sql, plus the phone's id (p_data.id)
-- ---------------------------------------------------------------------------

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
  -- Only a signed-in person's own request can carry an id chosen by their phone.
  v_id uuid := case when p_actor_user_id is not null and coalesce(nullif(p_data->>'source', ''), 'app') = 'app' then nullif(p_data->>'id', '')::uuid end;
begin
  perform set_config('forge.supply_workflow', 'on', true);
  if v_source not in ('app','qr') or v_kind not in ('employee','contractor','visitor') or v_priority not in ('routine','soon','urgent') then
    raise exception 'Some values are out of range. Check the form and try again.' using errcode = '22023';
  end if;

  -- Sent before: answer as the first time, whatever has changed in the room since.
  if v_id is not null then
    perform pg_advisory_xact_lock(hashtextextended('supply-request:' || v_id::text, 0));
    select * into v_request from public.forge_supply_requests where id = v_id;
    if found then
      if v_request.organization_id <> p_organization_id or v_request.requested_by is distinct from p_actor_user_id
        or v_request.personnel_id is distinct from v_person then
        raise exception 'This request could not be saved. Start the request again.' using errcode = '22023';
      end if;
      return jsonb_build_object('id', v_request.id, 'request_number', v_request.request_number);
    end if;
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

  insert into public.forge_supply_requests (id, organization_id, request_number, supply_location_id, location_id, station_id, qr_code_id, source, requester_kind,
    personnel_id, department_id, requester_name, requester_company, requester_phone, work_area, priority, needed_by, notes, status_token_hash, requested_by)
  values (coalesce(v_id, gen_random_uuid()), p_organization_id, public.forge_supply_next_number(p_organization_id, 'SSR'), v_room, v_location, v_station.id,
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

revoke all on function public.forge_supply_request_submit(uuid, uuid, jsonb) from public, anon, authenticated;
grant execute on function public.forge_supply_request_submit(uuid, uuid, jsonb) to service_role;

-- ---------------------------------------------------------------------------
-- Equipment problems: a photo that arrives after its report
-- ---------------------------------------------------------------------------

-- Only the person who sent the report may add to it. 'saved', 'full' (three photos already) or 'refused'.
create or replace function public.forge_qr_issue_add_photo(
  p_organization_id uuid,
  p_report_id uuid,
  p_actor_user_id uuid,
  p_photo_id uuid,
  p_storage_path text,
  p_file_name text,
  p_content_type text,
  p_size_bytes integer,
  p_max integer default 3
)
returns text
language plpgsql
security definer
set search_path = public
as $$
declare
  v_report public.forge_qr_issue_reports;
begin
  select * into v_report from public.forge_qr_issue_reports where id = p_report_id and organization_id = p_organization_id for update;
  if not found or p_actor_user_id is null or v_report.reporter_user_id is distinct from p_actor_user_id then
    return 'refused';
  end if;
  if jsonb_array_length(v_report.photos) >= p_max then
    return 'full';
  end if;

  insert into public.forge_qr_issue_uploads (
    id, organization_id, qr_code_id, storage_path, file_name, content_type, size_bytes, uploader_user_id, uploader_personnel_id, report_id
  )
  values (
    p_photo_id, p_organization_id, v_report.qr_code_id, p_storage_path, p_file_name, p_content_type, p_size_bytes, p_actor_user_id,
    v_report.reporter_personnel_id, p_report_id
  );

  update public.forge_qr_issue_reports
  set photos = photos || jsonb_build_array(jsonb_build_object('path', p_storage_path, 'name', p_file_name, 'type', p_content_type, 'size', p_size_bytes))
  where id = p_report_id;

  return 'saved';
end;
$$;

revoke all on function public.forge_qr_issue_add_photo(uuid, uuid, uuid, uuid, text, text, text, integer, integer) from public, anon, authenticated;
grant execute on function public.forge_qr_issue_add_photo(uuid, uuid, uuid, uuid, text, text, text, integer, integer) to service_role;
