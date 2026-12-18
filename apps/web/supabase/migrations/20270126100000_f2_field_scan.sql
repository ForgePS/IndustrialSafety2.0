-- Field slice F2 (docs/PORT_F2_FIELD_SCAN.md): equipment taken out of service or returned to service from the Field
-- app's equipment page goes through forge_set_asset_service_status like a scan, and its history row says so
-- (source 'field_app'). The list is slice 21's with 'field_app' added.

alter table public.forge_asset_status_history drop constraint if exists forge_asset_status_history_source_check;
alter table public.forge_asset_status_history add constraint forge_asset_status_history_source_check
  check (source in ('record_edit','qr_scan','qr_issue','qr_inspection','inspection','import','forklift_check','forklift_defect','crane_inspection','crane_defect',
                    'machine_inspection','machine_defect','field_app'));
