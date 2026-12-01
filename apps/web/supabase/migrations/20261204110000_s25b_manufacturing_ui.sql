-- Port slice 25b: Manufacturing Safety app support.
--
-- QR codes on production lines. A line is not equipment (forge_assets), so its sticker is a QR code of its own:
-- forge_qr_codes.target_type 'mfg_line' (always the scan menu). A line QR offers "Startup check" (signed in,
-- manufacturing.operate or manage at the line's location) and "Report a safety stop" (an employee identified by number
-- on the QR, anyone on a public-report QR who gives a name, or a signed-in member with a manufacturing permission at
-- the line's location; saved via 'qr'). The target guard keeps every earlier target, warehouse ones included.
--
-- forge_mfg_stop_photo_prefix: the folder a stop's photos must be under (<org>/lines/<line>/), so photos uploaded
-- before the stop was saved can be attached to it; forge_mfg_add_stop_photo is replaced to require it (it already
-- required the company's folder). Everything else in slice 25 is unchanged.

alter table public.forge_qr_codes drop constraint if exists forge_qr_codes_target_type_check;
alter table public.forge_qr_codes
  add constraint forge_qr_codes_target_type_check check (target_type in ('asset','location','form','vehicle','area','warehouse_rack','warehouse_dock','mfg_line'));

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
    -- Kept from the areas work; the table is looked up only for an area QR.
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
  end if;

  return new;
end;
$$;

-- The folder a line's stop photos are uploaded to.
create or replace function public.forge_mfg_stop_photo_prefix(p_organization_id uuid, p_line_id uuid)
returns text
language sql
immutable
as $$
  select p_organization_id::text || '/lines/' || p_line_id::text || '/';
$$;

-- Same as slice 25, plus: the photo must be in the stop's line folder.
create or replace function public.forge_mfg_add_stop_photo(p_organization_id uuid, p_actor_user_id uuid, p_stop_id uuid, p_path text)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_line uuid;
begin
  perform set_config('forge.mfg_workflow', 'on', true);
  select line_id into v_line from public.forge_mfg_safety_stops where id = p_stop_id and organization_id = p_organization_id;
  if v_line is null then
    raise exception 'Safety stop not found, or it already has 10 photos.' using errcode = '22023';
  end if;
  if p_path is null or position(public.forge_mfg_stop_photo_prefix(p_organization_id, v_line) in p_path) <> 1 or position('..' in p_path) > 0 then
    raise exception 'Invalid photo path.' using errcode = '22023';
  end if;
  update public.forge_mfg_safety_stops set photo_paths = array_append(photo_paths, p_path::text), updated_at = now()
  where id = p_stop_id and organization_id = p_organization_id and cardinality(photo_paths) < 10 and not (p_path = any(photo_paths));
  if not found then
    raise exception 'Safety stop not found, or it already has 10 photos.' using errcode = '22023';
  end if;
end;
$$;

revoke all on function public.forge_mfg_add_stop_photo(uuid, uuid, uuid, text) from public, anon, authenticated;
grant execute on function public.forge_mfg_add_stop_photo(uuid, uuid, uuid, text) to service_role;
revoke all on function public.forge_mfg_stop_photo_prefix(uuid, uuid) from public, anon, authenticated;
grant execute on function public.forge_mfg_stop_photo_prefix(uuid, uuid) to service_role;
