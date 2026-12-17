-- The 1.0 → 2.0 copy (scripts/legacy-migration/migrate-tenant.cjs) merges 1.0 records that are one thing in 2.0: courses
-- with the same title (several editions of one course) and supply lots that appear twice in one room. Each merged 1.0
-- record is linked under its own target name (`forge_training_courses.merged`, `forge_supply_lots.merged`), but a 2.0
-- course can absorb more than two 1.0 courses, so those names, like merged structure, may name one 2.0 row many times.
drop index if exists public.forge_legacy_links_target_uidx;

create unique index if not exists forge_legacy_links_target_uidx on public.forge_legacy_links (target_table, target_id, source_table)
  where source_table not in ('industrial_sites', 'industrial_departments', 'industrial_positions')
    and target_table not like '%.merged';
