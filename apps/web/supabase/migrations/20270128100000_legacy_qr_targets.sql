-- 1.0 QR stickers that 2.0 had no place for (Forge 1.0 → 2.0 copy, scripts/legacy-migration/migrate-tenant.cjs).
--
-- Two QR targets, made only by the copy from 1.0 (not offered in the QR form):
--
-- * 'loto_procedure': a 1.0 LOTO sticker whose procedure was deleted (archived) in 1.0. 1.0 still opens that procedure
--   on scan, read-only, with its status. 2.0 copies the procedure as retired and the sticker opens it the same way
--   (/q/<token>/loto). target_id is the forge_loto_procedures row.
-- * 'unassigned': a 1.0 sticker that points at nothing. 1.0 shows its name and lets the scanner report a problem.
--   target_id is the location (its 1.0 site) where those reports are filed.

alter table public.forge_qr_codes drop constraint if exists forge_qr_codes_target_type_check;
alter table public.forge_qr_codes
  add constraint forge_qr_codes_target_type_check check (target_type in ('asset','location','form','vehicle','area','warehouse_rack','warehouse_dock','mfg_line','supply_station','sanitation_area','pest_device','loto_procedure','unassigned'));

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
  elsif new.target_type in ('location', 'unassigned') then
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
  elsif new.target_type = 'sanitation_area' then
    if not exists (select 1 from public.forge_sanitation_areas where id = new.target_id and organization_id = new.organization_id) then
      raise exception 'QR target sanitation area does not belong to this company.' using errcode = '23503';
    end if;
  elsif new.target_type = 'pest_device' then
    if not exists (select 1 from public.forge_sanitation_pest_devices where id = new.target_id and organization_id = new.organization_id) then
      raise exception 'QR target pest device does not belong to this company.' using errcode = '23503';
    end if;
  elsif new.target_type = 'loto_procedure' then
    if not exists (select 1 from public.forge_loto_procedures where id = new.target_id and organization_id = new.organization_id) then
      raise exception 'QR target LOTO procedure does not belong to this company.' using errcode = '23503';
    end if;
  end if;

  return new;
end;
$$;
