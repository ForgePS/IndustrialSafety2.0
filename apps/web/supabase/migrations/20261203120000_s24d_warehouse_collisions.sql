-- Port slice 24d: forklift-to-rack collision analytics.
--
-- Rack damage records what caused it (cause: forklift impact, another vehicle, product handling or unknown; unknown by
-- default) and, for a forklift impact, optionally which forklift (a powered industrial truck of slice 19,
-- forge_forklifts, of the same company). Both are part of the damage as recorded, so the record guard keeps them fixed
-- like the rest of the finding. A forklift can be named only for a forklift impact; naming one with no cause makes it a
-- forklift impact. forge_warehouse_add_damage (used by inspections, reports and QR reports) reads them; its checks are
-- unchanged. The company guard also checks the forklift belongs to the same company.

alter table public.forge_warehouse_rack_damage
  add column if not exists cause text not null default 'unknown',
  add column if not exists forklift_id uuid references public.forge_forklifts(id) on delete set null;

alter table public.forge_warehouse_rack_damage drop constraint if exists forge_warehouse_rack_damage_cause_check;
alter table public.forge_warehouse_rack_damage
  add constraint forge_warehouse_rack_damage_cause_check check (cause in ('forklift_impact','other_vehicle','product_handling','unknown'));
alter table public.forge_warehouse_rack_damage drop constraint if exists forge_warehouse_rack_damage_forklift_cause_check;
alter table public.forge_warehouse_rack_damage
  add constraint forge_warehouse_rack_damage_forklift_cause_check check (forklift_id is null or cause = 'forklift_impact');

create index if not exists forge_warehouse_rack_damage_forklift_idx on public.forge_warehouse_rack_damage (forklift_id, reported_on desc) where forklift_id is not null;
create index if not exists forge_warehouse_rack_damage_reported_idx on public.forge_warehouse_rack_damage (organization_id, reported_on desc);

-- Insert one damage row (shared by inspections and reports). Returns its id. Slice 24d: cause and forklift.
create or replace function public.forge_warehouse_add_damage(p_organization_id uuid, p_actor_user_id uuid, p_rack_id uuid, p_inspection_id uuid, p_via text, p_reported_on date, p_item jsonb)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_settings public.forge_warehouse_settings := public.forge_warehouse_settings_for(p_organization_id);
  v_kind text := coalesce(nullif(p_item->>'measurement_kind', ''), 'none');
  v_mm numeric := nullif(p_item->>'measurement_mm', '')::numeric;
  v_span numeric := nullif(p_item->>'span_mm', '')::numeric;
  v_measured text;
  v_severity text := nullif(p_item->>'severity', '');
  v_forklift uuid := nullif(p_item->>'forklift_id', '')::uuid;
  v_cause text := coalesce(nullif(p_item->>'cause', ''), case when nullif(p_item->>'forklift_id', '') is not null then 'forklift_impact' else 'unknown' end);
  v_id uuid;
begin
  if v_kind <> 'none' and v_mm is null then
    raise exception 'Give the measurement in mm.' using errcode = '22023';
  end if;
  if v_kind in ('beam_loaded','beam_residual') and v_span is null then
    raise exception 'Give the beam span in mm to grade its deflection.' using errcode = '22023';
  end if;
  if v_cause not in ('forklift_impact','other_vehicle','product_handling','unknown') then
    raise exception 'Choose what caused the damage: a forklift, another vehicle, product handling or unknown.' using errcode = '22023';
  end if;
  if v_forklift is not null and v_cause <> 'forklift_impact' then
    raise exception 'A forklift is named only for a forklift impact.' using errcode = '22023';
  end if;
  if v_forklift is not null and not exists (select 1 from public.forge_forklifts where id = v_forklift and organization_id = p_organization_id) then
    raise exception 'That forklift isn''t one of this company''s.' using errcode = '22023';
  end if;
  v_measured := public.forge_warehouse_damage_grade(v_kind, v_mm, v_span);
  -- A measurement sets the grade; the inspector may only grade it worse, never better.
  if v_measured is not null then
    v_severity := case
      when v_severity = 'red' or v_measured = 'red' then 'red'
      when v_severity = 'amber' or v_measured = 'amber' then 'amber'
      else 'green' end;
  end if;
  if v_severity is null or v_severity not in ('green','amber','red') then
    raise exception 'Grade the damage green, amber or red.' using errcode = '22023';
  end if;
  if nullif(btrim(coalesce(p_item->>'description', '')), '') is null then
    raise exception 'Describe the damage.' using errcode = '22023';
  end if;
  insert into public.forge_warehouse_rack_damage (organization_id, rack_id, inspection_id, bay, level, component, measurement_kind, measurement_mm, span_mm,
    severity, description, photo_paths, reported_via, reported_by_user_id, reporter_name, reported_on, repair_due_on, status, cause, forklift_id)
  values (p_organization_id, p_rack_id, p_inspection_id, nullif(btrim(coalesce(p_item->>'bay', '')), ''), nullif(btrim(coalesce(p_item->>'level', '')), ''),
    coalesce(nullif(p_item->>'component', ''), 'other'), v_kind, v_mm, v_span, v_severity, btrim(p_item->>'description'),
    coalesce(array(select jsonb_array_elements_text(coalesce(p_item->'photo_paths', '[]'::jsonb))), '{}'),
    p_via, p_actor_user_id, nullif(btrim(coalesce(p_item->>'reporter_name', '')), ''), p_reported_on,
    case v_severity when 'red' then p_reported_on when 'amber' then p_reported_on + v_settings.amber_repair_days end,
    case when v_severity = 'green' then 'accepted' else 'open' end, v_cause, v_forklift)
  returning id into v_id;
  if exists (select 1 from unnest(coalesce(array(select jsonb_array_elements_text(coalesce(p_item->'photo_paths', '[]'::jsonb))), '{}')) as p(path)
             where p.path not like p_organization_id::text || '/%') then
    raise exception 'That photo doesn''t belong to this company.' using errcode = '22023';
  end if;
  perform public.forge_warehouse_log(p_organization_id, 'damage', v_id, p_rack_id, 'reported',
    initcap(v_severity) || ' damage: ' || replace(coalesce(nullif(p_item->>'component', ''), 'other'), '_', ' ')
      || coalesce(' at bay ' || nullif(btrim(coalesce(p_item->>'bay', '')), ''), '') || coalesce(', level ' || nullif(btrim(coalesce(p_item->>'level', '')), ''), '')
      || case v_cause when 'forklift_impact' then ' (forklift impact)' when 'other_vehicle' then ' (another vehicle)' when 'product_handling' then ' (product handling)' else '' end,
    p_actor_user_id, jsonb_build_object('severity', v_severity, 'via', p_via, 'measured', v_measured, 'cause', v_cause, 'forklift_id', v_forklift));
  return v_id;
end;
$$;

-- Every link stays inside one company (slice 24), and a damage's forklift too (24d). Fields are read through jsonb:
-- not every table has every column.
create or replace function public.forge_warehouse_company_guard()
returns trigger
language plpgsql
as $$
declare
  j jsonb := to_jsonb(new);
  v_org uuid := new.organization_id;
  v_ok boolean := true;
begin
  if tg_table_name in ('forge_warehouse_rack_inspections','forge_warehouse_rack_damage') then
    v_ok := exists (select 1 from public.forge_warehouse_racks where id = (j->>'rack_id')::uuid and organization_id = v_org);
  end if;
  if v_ok and tg_table_name = 'forge_warehouse_rack_damage' and j->>'inspection_id' is not null then
    v_ok := exists (select 1 from public.forge_warehouse_rack_inspections where id = (j->>'inspection_id')::uuid and rack_id = (j->>'rack_id')::uuid);
  end if;
  if v_ok and tg_table_name = 'forge_warehouse_rack_damage' and j->>'forklift_id' is not null then
    v_ok := exists (select 1 from public.forge_forklifts where id = (j->>'forklift_id')::uuid and organization_id = v_org);
  end if;
  if v_ok and tg_table_name = 'forge_warehouse_dock_checks' then
    v_ok := exists (select 1 from public.forge_warehouse_docks where id = (j->>'dock_id')::uuid and organization_id = v_org);
  end if;
  if v_ok and tg_table_name in ('forge_warehouse_zones','forge_warehouse_racks','forge_warehouse_docks') then
    v_ok := exists (select 1 from public.locations where id = (j->>'location_id')::uuid and organization_id = v_org);
    if v_ok and j->>'zone_id' is not null then
      v_ok := exists (select 1 from public.forge_warehouse_zones where id = (j->>'zone_id')::uuid and organization_id = v_org);
    end if;
  end if;
  if v_ok and j->>'capa_id' is not null then
    v_ok := exists (select 1 from public.forge_corrective_actions where id = (j->>'capa_id')::uuid and organization_id = v_org);
  end if;
  if not v_ok then
    raise exception 'Linked records must belong to the same company.' using errcode = '42501';
  end if;
  return new;
end;
$$;

revoke all on function public.forge_warehouse_company_guard() from public, anon, authenticated;
revoke all on function public.forge_warehouse_add_damage(uuid, uuid, uuid, uuid, text, date, jsonb) from public, anon, authenticated;
grant execute on function public.forge_warehouse_add_damage(uuid, uuid, uuid, uuid, text, date, jsonb) to service_role;
