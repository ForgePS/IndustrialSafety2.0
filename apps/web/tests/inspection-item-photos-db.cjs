/**
 * Inspection item photos, database checks (docs/INSPECTION_ITEM_PHOTOS.md):
 * - a photo needs an uploader, except an employee's on an inspection, which needs their name;
 * - a deleted checklist item leaves its photo on the inspection;
 * - photos the Field app stored before the column get their item, and only from their own inspection.
 *
 * Everything runs in one transaction that is rolled back. Run from apps/web: node tests/inspection-item-photos-db.cjs
 */
const fs = require('fs')
const path = require('path')
const { execFileSync } = require('child_process')

const DB_CONTAINER = process.env.SUPABASE_DB_CONTAINER || 'supabase_db_forge-industrial-safety-2-0'
const migration = fs.readFileSync(path.join(__dirname, '../supabase/migrations/20270712100000_inspection_item_photos.sql'), 'utf8')
const backfill = migration.slice(migration.indexOf('update public.forge_record_evidence'))

const ORG = '20000000-0000-4000-8000-000000000100'
const ADMIN = '20000000-0000-4000-8000-000000000001'
const id = n => `5e000000-0000-4000-8000-00000000000${n}`

const row = (n, { type = 'inspection', record = id(1), item = 'null', by = `'${ADMIN}'`, name = 'null', description = "'Photo'" } = {}) =>
  `insert into public.forge_record_evidence (id, organization_id, resource_type, resource_id, inspection_item_id, file_name, storage_path, content_type, size_bytes, evidence_type, description, uploaded_by, uploaded_by_name)
   values ('${id(n)}', '${ORG}', '${type}', '${record}', ${item}, 'a.jpg', 'pw-item-photos/${n}', 'image/jpeg', 10, 'photo', ${description}, ${by}, ${name});`

const refused = (what, sql) => `do $$ begin
  begin ${sql} exception when check_violation then return; end;
  raise exception 'FAIL: ${what}';
end $$;`

const holds = (what, condition) => `do $$ begin if not coalesce((${condition}), false) then raise exception 'FAIL: ${what}'; end if; end $$;`

const inspection = (n, item, prompt) => `
  insert into public.forge_inspections (id, organization_id, inspection_number, status, inspection_date) values ('${id(n)}', '${ORG}', 'PW-IP-${n}', 'draft', current_date);
  insert into public.forge_inspection_items (id, organization_id, inspection_id, item_key, section_key, section_label, prompt, response_type)
    values ('${id(item)}', '${ORG}', '${id(n)}', 'a', 'general', 'General', '${prompt}', 'yes_no_na');`

const sql = `
begin;
${inspection(1, 2, 'Guards in place')}
${inspection(3, 4, 'Aisle clear')}
${refused('a photo with no uploader and no name', row(5, { by: 'null' }))}
${refused('a name instead of an uploader on another record', row(5, { type: 'incident', by: 'null', name: "'Dana'" }))}
${row(5, { item: `'${id(2)}'`, by: 'null', name: "'Dana'" })}
delete from public.forge_inspection_items where id = '${id(2)}';
${holds('a deleted item leaves its photo', `select inspection_item_id is null from public.forge_record_evidence where id = '${id(5)}'`)}
${row(6, { record: id(3), description: `'Checklist photo [${id(4).toUpperCase()}]: Aisle clear'` })}
${row(7, { description: `'Checklist photo [${id(4)}]: Aisle clear'` })}
${row(8, { record: id(3), description: "'Checklist photo [not an id'" })}
${backfill}
${holds('a Field photo gets its item and a readable description', `select inspection_item_id = '${id(4)}' and description = 'Checklist photo: Aisle clear' from public.forge_record_evidence where id = '${id(6)}'`)}
${holds('not an item of another inspection', `select inspection_item_id is null from public.forge_record_evidence where id = '${id(7)}'`)}
${holds('other descriptions are left alone', `select inspection_item_id is null and description = 'Checklist photo [not an id' from public.forge_record_evidence where id = '${id(8)}'`)}
rollback;`

try {
  execFileSync('docker', ['exec', '-i', DB_CONTAINER, 'psql', '-U', 'postgres', '-d', 'postgres', '-v', 'ON_ERROR_STOP=1', '-q'], { input: sql, stdio: ['pipe', 'pipe', 'pipe'] })
  console.log('Inspection item photos: all database checks passed.')
} catch (error) {
  console.error(String(error.stderr || error))
  process.exit(1)
}
