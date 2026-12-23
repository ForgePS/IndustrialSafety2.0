/**
 * Port slice 38 (driver qualification files and DOT records from 1.0): database contract checks. A file 1.0 stored can
 * be on a DQF and on the roster at once, but once in a slot; a file uploaded to 2.0 is on one record only, and its
 * bucket can't change. 2.0's 10-file limit counts 2.0's uploads, not 1.0's files. 2.0's own rules still hold for a
 * copied DQF: one open file a person, and none for someone who isn't active.
 * The copy itself is checked end to end by scripts/legacy-migration/legacy-migration-db.cjs.
 * Run: node apps/web/tests/port-s38-dot-copy-db.cjs   (needs Docker for the local database)
 */
const assert = require('node:assert/strict')
const { execFileSync } = require('child_process')

const DB_CONTAINER = process.env.SUPABASE_DB_CONTAINER || 'supabase_db_forge-industrial-safety-2-0'
const ORG = '20000000-0000-4000-8000-000000000100'
const PERSON = '38000000-0000-4000-8000-000000000001'
const LEFT = '38000000-0000-4000-8000-000000000002'
const DQF = '38000000-0000-4000-8000-000000000003'
const DRIVER = '38000000-0000-4000-8000-000000000004'

/** Runs SQL as the database owner (rolled back) and returns its last value, or throws with the database's message. */
function sql(text) {
  try {
    const out = execFileSync('docker', ['exec', '-i', DB_CONTAINER, 'psql', '-X', '-U', 'postgres', '-d', 'postgres', '-v', 'ON_ERROR_STOP=1', '-q', '-At'], {
      input: `begin;\n${text};\nrollback;\n`,
      encoding: 'utf8',
      stdio: ['pipe', 'pipe', 'pipe']
    })

    return out.trim().split('\n').pop()
  } catch (error) {
    throw new Error(String(error.stderr || error.message).replace(/^.*collation.*$\n?|^(DETAIL|HINT):.*$\n?/gm, '').trim())
  }
}

const file = ({ parent = 'driver_file_id', id = DQF, slot = 'license', bucket = 'forge-1x-documents', path = 'tenants/38/license.pdf' } = {}) =>
  `insert into public.forge_dot_files (organization_id, ${parent}, slot, storage_bucket, storage_path, file_name, content_type, byte_size) values ('${ORG}', '${id}', '${slot}', '${bucket}', '${path}', 'license.pdf', 'application/pdf', 2048)`
const many = (bucket, count) =>
  `insert into public.forge_dot_files (organization_id, driver_file_id, slot, storage_bucket, storage_path, file_name, content_type, byte_size) select '${ORG}', '${DQF}', 'medical_certificate', '${bucket}', '${bucket}/38/' || n, 'mec.pdf', 'application/pdf', 2048 from generate_series(1, ${count}) n`
const seed = `
  insert into public.forge_personnel (id, organization_id, first_name, last_name, employment_status) values ('${PERSON}', '${ORG}', 'Copy', 'Driver', 'active'), ('${LEFT}', '${ORG}', 'Left', 'Driver', 'terminated');
  insert into public.forge_dot_driver_files (id, organization_id, personnel_id, file_number, license_state, created_at) values ('${DQF}', '${ORG}', '${PERSON}', 'DQF-990038', 'ar', '2024-01-01T12:00Z');
  insert into public.forge_dot_company_drivers (id, organization_id, driver_name, status) values ('${DRIVER}', '${ORG}', 'Copy Driver', 'pending_mvr')`

// 1. One stored 1.0 license on the DQF and on the roster.
assert.equal(sql(`${seed}; ${file()}; ${file({ parent: 'company_driver_id', id: DRIVER })}; select count(*) from public.forge_dot_files where storage_path = 'tenants/38/license.pdf'`), '2')
assert.throws(() => sql(`${seed}; ${file()}; ${file()}`), /forge_dot_files_1x_path/, 'once in a slot')

// 2. A 2.0 upload is on one record, and a file keeps its bucket.
const uploaded = { bucket: 'forge-dot', path: `${ORG}/dqf/${DQF}/license/38` }

assert.throws(() => sql(`${seed}; ${file(uploaded)}; ${file({ ...uploaded, parent: 'company_driver_id', id: DRIVER })}`), /forge_dot_files_uploaded_path/)
assert.throws(() => sql(`${seed}; ${file(uploaded)}; update public.forge_dot_files set storage_bucket = 'forge-1x-documents' where driver_file_id = '${DQF}'`), /cannot move/)

// 3. Files read from 1.0 have no limit of 10 and don't use up 2.0's.
assert.equal(sql(`${seed}; ${many('forge-1x-documents', 18)}; ${many('forge-dot', 10)}; select count(*) from public.forge_dot_files where driver_file_id = '${DQF}'`), '28')
assert.throws(() => sql(`${seed}; ${many('forge-1x-documents', 1)}; ${many('forge-dot', 11)}`), /At most 10 files/)

// 4. The DQF makes its person a DOT driver; one open file a person, and only for someone active. An archived one is kept.
assert.equal(sql(`${seed}; select concat_ws('|', p.is_dot_driver, f.license_state) from public.forge_personnel p join public.forge_dot_driver_files f on f.personnel_id = p.id where p.id = '${PERSON}'`), 't|AR')
assert.throws(() => sql(`${seed}; insert into public.forge_dot_driver_files (organization_id, personnel_id, file_number) values ('${ORG}', '${PERSON}', 'DQF-990039')`), /duplicate key/)
assert.throws(() => sql(`${seed}; insert into public.forge_dot_driver_files (organization_id, personnel_id, file_number) values ('${ORG}', '${LEFT}', 'DQF-990040')`), /not an active employee/)
assert.equal(
  sql(`${seed}; insert into public.forge_dot_driver_files (organization_id, personnel_id, file_number, archived_at, archived_reason) values ('${ORG}', '${LEFT}', 'DQF-990040', '2025-01-10T12:00Z', 'personnel_inactive'); select is_dot_driver from public.forge_personnel where id = '${LEFT}'`),
  'f'
)

// 5. A closed record keeps 1.0's closing date, set after it is saved.
assert.equal(
  sql(`insert into public.forge_dot_records (organization_id, record_number, category, title, status) values ('${ORG}', 'DOT-990038', 'roadside_inspection', 'Roadside', 'closed'); update public.forge_dot_records set closed_at = '2025-05-02T12:00Z' where record_number = 'DOT-990038' and organization_id = '${ORG}'; select closed_at at time zone 'UTC' from public.forge_dot_records where record_number = 'DOT-990038' and organization_id = '${ORG}'`),
  '2025-05-02 12:00:00'
)

// 6. The dot module can be switched.
assert.match(sql(`select pg_get_constraintdef(oid) from pg_constraint where conname = 'forge_legacy_module_cutover_module_check'`), /\bdot\b.*\bfleet\b.*\bprinting\b/)

console.log('port-s38-dot-copy-db: all checks passed')
