-- Consolidation phase 4: 1.0's equipment (industrial_equipment), copied to 2.0 assets by
-- scripts/legacy-migration/migrate-tenant.cjs (docs/DATA_MIGRATION_1X.md). Equipment joins the modules
-- forge_legacy_module_cutover can switch.

alter table public.forge_legacy_module_cutover drop constraint if exists forge_legacy_module_cutover_module_check;
alter table public.forge_legacy_module_cutover
  add constraint forge_legacy_module_cutover_module_check
  check (module in ('structure', 'users', 'personnel', 'incidents', 'osha', 'corrective_actions', 'forms', 'supplies', 'training', 'equipment', 'scan'));
