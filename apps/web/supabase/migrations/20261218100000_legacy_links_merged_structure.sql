-- The 1.0 → 2.0 copy (scripts/legacy-migration/migrate-tenant.cjs) merges 1.0 sites, departments and positions that
-- are the same place or job: two departments with the same name at one location become one 2.0 department, and the
-- mapping file can point two 1.0 sites at one 2.0 location. Each 1.0 record still gets its own link, so several links
-- can now name the same 2.0 location, department or position. Every other record stays one 1.0 record per 2.0 record.
drop index if exists public.forge_legacy_links_target_uidx;

create unique index if not exists forge_legacy_links_target_uidx on public.forge_legacy_links (target_table, target_id, source_table)
  where source_table not in ('industrial_sites', 'industrial_departments', 'industrial_positions');
