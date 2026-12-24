/**
 * Port slices 44 to 47 (1.0's records kept to read, and their files): database contract checks. A record belongs to its
 * company, never changes, and only the server reaches it. The copy itself is checked end to end by
 * scripts/legacy-migration/legacy-migration-db.cjs.
 * Run: node apps/web/tests/port-s44-legacy-records-db.cjs   (needs Docker for the local database)
 */
const assert = require('node:assert/strict')
const { execFileSync } = require('child_process')

const DB_CONTAINER = process.env.SUPABASE_DB_CONTAINER || 'supabase_db_forge-industrial-safety-2-0'
const ORG = '20000000-0000-4000-8000-000000000100'
const [RECORD, LOCATION, OTHER_ORG, OTHER_LOCATION] = [1, 2, 3, 4].map(n => `44000000-0000-4000-8000-00000000000${n}`)

/** Runs SQL as the database owner (rolled back) and returns its last line, or throws with the database's message. */
const sql = text => {
  try {
    const out = execFileSync('docker', ['exec', '-i', DB_CONTAINER, 'psql', '-X', '-U', 'postgres', '-d', 'postgres', '-v', 'ON_ERROR_STOP=1', '-qAt'], { input: `begin;\n${text}\nrollback;\n`, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] })

    return out.trim().split('\n').pop()
  } catch (error) {
    throw new Error(String(error.stderr || error.message))
  }
}

const MODULES = ['forklifts', 'cranes', 'machines', 'hot_work', 'confined_space', 'heights', 'electrical', 'chemicals', 'warehouse', 'manufacturing', 'contractors', 'process_safety', 'environmental', 'emergency_response', 'loto']

const add = ({ id = RECORD, module = 'forklifts', title = "'Truck 9'", location = `'${LOCATION}'` } = {}) =>
  `insert into public.forge_legacy_records (id, organization_id, module, title, location_id, created_at, updated_at) values ('${id}', '${ORG}', '${module}', ${title}, ${location}, now(), now());`
const PLACES = `
  insert into public.organizations (id, name, slug, status, created_by) values ('${OTHER_ORG}', 'S44 other', 's44-other', 'active', '20000000-0000-4000-8000-000000000001');
  insert into public.locations (id, organization_id, name, code) values ('${LOCATION}', '${ORG}', 'S44 mill', 'S44'), ('${OTHER_LOCATION}', '${OTHER_ORG}', 'S44 elsewhere', 'S44');`

for (const module of MODULES) assert.equal(sql(`${PLACES} ${add({ module })} select module from public.forge_legacy_records where id = '${RECORD}';`), module)
assert.throws(() => sql(PLACES + add({ module: 'permits' })), /module_check/)
assert.throws(() => sql(PLACES + add({ title: "' '" })), /title_check/)
assert.throws(() => sql(PLACES + add({ location: `'${OTHER_LOCATION}'` })), /not one of this company's/)
assert.throws(() => sql(`${PLACES} ${add()} update public.forge_legacy_records set status = 'Closed' where id = '${RECORD}';`), /can't be changed/)
assert.throws(() => sql(`${PLACES} ${add({ location: 'null' })} update public.forge_legacy_records set location_id = '${LOCATION}' where id = '${RECORD}';`), /can't be changed/)
assert.equal(sql(`${PLACES} ${add()} delete from public.locations where id = '${LOCATION}'; select location_id is null from public.forge_legacy_records where id = '${RECORD}';`), 't', 'a deleted location only clears the link')
for (const role of ['anon', 'authenticated']) assert.throws(() => sql(`set local role ${role}; select * from public.forge_legacy_records;`), /permission denied/)
assert.equal(sql(`select bool_and(pg_get_constraintdef(oid) ~ m) from pg_constraint, unnest(array[${[...MODULES, 'tasks', 'messaging', 'emergency_alerts'].map(module => `'${module}'`).join(', ')}]) m where conname = 'forge_legacy_module_cutover_module_check';`), 't')
// Port slice 47: the further permission a copied file can ask for.
const file = permission => `insert into public.forge_record_evidence (organization_id, resource_type, resource_id, file_name, storage_path, storage_bucket, content_type, size_bytes, view_permission) values ('${ORG}', 'workers_comp_case', '${RECORD}', 'a.pdf', 's47/${RECORD}', 'forge-1x-documents', 'application/pdf', 1, '${permission}') returning view_permission;`

assert.equal(sql(file('workers_comp.medical.view')), 'workers_comp.medical.view')
assert.throws(() => sql(file('anything')), /view_permission_check/)
console.log('port-s44 records from 1.0: database checks passed')
