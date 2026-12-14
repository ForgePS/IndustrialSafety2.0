-- Consolidation phase 4: 1.0's Scan (its QR links, scan log, equipment status changes and issue reports), copied by
-- scripts/legacy-migration/migrate-tenant.cjs (docs/DATA_MIGRATION_1X.md).
--
-- * 1.0 printed stickers as <1.0 app>/scan/<token> and kept only the token's sha256. A copied QR keeps that hash
--   (legacy_token_hash), so a 1.0 sticker still opens it: 2.0's scan page hashes a token that isn't one of 2.0's and
--   sends the visitor to the copied QR (apps/web/src/lib/forgeScanContext.ts, findQrTokenForLegacyToken).
-- * 2.0's scan-log entries have no uuid: a copied one carries its 1.0 id in metadata (forge_1x_id), which the copy's
--   link names and verify looks up.
-- * Scan joins the modules forge_legacy_module_cutover can switch.

alter table public.forge_qr_codes
  add column if not exists legacy_token_hash text;

alter table public.forge_qr_codes drop constraint if exists forge_qr_codes_legacy_token_hash_check;
alter table public.forge_qr_codes
  add constraint forge_qr_codes_legacy_token_hash_check check (legacy_token_hash is null or legacy_token_hash ~ '^[0-9a-f]{64}$');

create unique index if not exists forge_qr_codes_legacy_token_hash_uidx
  on public.forge_qr_codes (legacy_token_hash)
  where legacy_token_hash is not null;

create index if not exists forge_qr_scans_forge_1x_idx
  on public.forge_qr_scans (organization_id, (metadata->>'forge_1x_id'))
  where metadata ? 'forge_1x_id';

alter table public.forge_legacy_module_cutover drop constraint if exists forge_legacy_module_cutover_module_check;
alter table public.forge_legacy_module_cutover
  add constraint forge_legacy_module_cutover_module_check
  check (module in ('structure', 'users', 'personnel', 'incidents', 'osha', 'corrective_actions', 'forms', 'supplies', 'training', 'scan'));
