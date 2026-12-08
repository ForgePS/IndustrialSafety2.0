-- Consolidation phase 4: forms from 1.0 (Forge Platform).
--
-- scripts/legacy-migration/migrate-tenant.cjs copies 1.0's industrial_form_definitions and industrial_form_submissions
-- into forge_form_templates (published as version 1) and forge_form_submissions. Once a company's copy is verified,
-- the module can be switched to 2.0 like the others.

alter table public.forge_legacy_module_cutover drop constraint if exists forge_legacy_module_cutover_module_check;
alter table public.forge_legacy_module_cutover
  add constraint forge_legacy_module_cutover_module_check
  check (module in ('structure', 'users', 'personnel', 'incidents', 'osha', 'corrective_actions', 'forms'));
