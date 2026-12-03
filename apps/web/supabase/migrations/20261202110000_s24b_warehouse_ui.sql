-- Port slice 24b: Warehouse Safety app support.
--
-- QR codes on racks and dock doors. A rack or a dock door is not equipment (forge_assets), so its sticker is a QR code
-- of its own: forge_qr_codes.target_type 'warehouse_rack' or 'warehouse_dock' (always the scan menu). A rack QR offers
-- "Report rack damage" (an employee identified by number on the QR, or a signed-in member with a warehouse permission
-- at the rack's location; same modes as the machine defect report) and "Inspect this rack" (signed in, warehouse.inspect
-- there); a dock QR offers "Dock check" (signed in, warehouse.inspect). The target guard keeps every earlier target.

alter table public.forge_qr_codes drop constraint if exists forge_qr_codes_target_type_check;
alter table public.forge_qr_codes
  add constraint forge_qr_codes_target_type_check check (target_type in ('asset','location','form','vehicle','area','warehouse_rack','warehouse_dock'));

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
  end if;

  return new;
end;
$$;
