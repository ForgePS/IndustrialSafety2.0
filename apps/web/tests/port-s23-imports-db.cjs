/**
 * Port slice 23 (Import Center): database contract checks.
 * Jobs (validation, numbering, storage path), staging (counts, largest file, duplicate mode, approval threshold), the
 * state machine (submit, approval by someone other than the uploader, send back with a note, start, finish, cancel),
 * row results (needed fields, a row takes one result only), retries (limit of 5), rollback (reason, window, a later
 * import that changed the same records, refused rows, finish), the rollback helpers of s23b, guards (workflow only,
 * fixed applied rows, append-only journal), no access for signed-in or anonymous users, permissions, grants, menu and
 * the private bucket.
 * Slice 23c: the scan gate (a job needs a scan result; infected or suspicious -> quarantined with no file, nothing can
 * move it; failed -> staging refused until someone other than the uploader releases it with a note), background runs
 * (only while running or rolling back, run_by set on start, cleared on finish, the worker's claim and hand-back).
 * Run: node apps/web/tests/port-s23-imports-db.cjs   (needs Docker for the local database)
 */
const fs = require('fs')
const path = require('path')
const crypto = require('crypto')
const assert = require('node:assert/strict')
const { execFileSync } = require('child_process')

for (const name of ['.env.local', '.env']) {
  const envPath = path.join(__dirname, '..', name)

  if (!fs.existsSync(envPath)) continue
  for (const line of fs.readFileSync(envPath, 'utf8').split(/\r?\n/)) {
    const match = line.match(/^([A-Z0-9_]+)=(.*)$/)

    if (match && !process.env[match[1]]) process.env[match[1]] = match[2].replace(/^"|"$/g, '')
  }
}

const API_URL = process.env.API_URL || process.env.NEXT_PUBLIC_SUPABASE_URL
const SERVICE_ROLE_KEY = process.env.SERVICE_ROLE_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY
const ANON_KEY = process.env.ANON_KEY || process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY
const DB_CONTAINER = process.env.SUPABASE_DB_CONTAINER || 'supabase_db_forge-industrial-safety-2-0'
const ORG = '20000000-0000-4000-8000-000000000100'
const OTHER_ORG = '40000000-0000-4000-8000-000000000100'
const LOCATION = '20000000-0000-4000-8000-000000000300'
const ADMIN = '20000000-0000-4000-8000-000000000001'
const USER = '20000000-0000-4000-8000-000000000002'
const RUN = Date.now().toString().slice(-7)
const TAG = `DB-S23 ${RUN}`

async function request(pathname, options = {}) {
  const token = options.token || SERVICE_ROLE_KEY
  const response = await fetch(API_URL + pathname, {
    method: options.method || 'GET',
    headers: { apikey: options.apikey || (options.token ? ANON_KEY : SERVICE_ROLE_KEY), Authorization: 'Bearer ' + token, 'Content-Type': 'application/json', Prefer: 'return=representation' },
    body: options.body ? JSON.stringify(options.body) : undefined
  })
  const text = await response.text()
  let data = null

  try {
    data = text ? JSON.parse(text) : null
  } catch {
    data = text
  }

  return { status: response.status, data }
}

const rest = (table, query = '', options = {}) => request('/rest/v1/' + table + (query ? '?' + query : ''), options)
const rpc = (fn, body, options = {}) => request('/rest/v1/rpc/' + fn, { ...options, method: 'POST', body })

async function ok(promise, label) {
  const result = await promise

  if (result.status >= 300) throw new Error(label + ' failed: ' + result.status + ' ' + JSON.stringify(result.data))

  return result.data
}

async function fails(promise, pattern, label) {
  const result = await promise

  assert.ok(result.status >= 400, label + ' should fail but returned ' + result.status + ' ' + JSON.stringify(result.data))
  assert.match(String(result.data?.message || JSON.stringify(result.data)), pattern, label)
}

async function signIn(email) {
  const response = await fetch(API_URL + '/auth/v1/token?grant_type=password', {
    method: 'POST',
    headers: { apikey: ANON_KEY, 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password: 'ForgeDev2!' })
  })
  const data = await response.json()

  if (!data.access_token) throw new Error('Sign-in failed for ' + email)

  return data
}

/** Run SQL as supabase_admin in the local database (test setup and clean-up only). */
const psql = sql => execFileSync('docker', ['exec', '-i', DB_CONTAINER, 'psql', '-U', 'supabase_admin', '-d', 'postgres', '-qAt', '-v', 'ON_ERROR_STOP=1'], { input: sql, encoding: 'utf8', stdio: ['pipe', 'pipe', 'ignore'] })

/** Run SQL as postgres with ON_ERROR_STOP and return the error text (or 'ok'). */
const sqlError = sql => {
  try {
    execFileSync('docker', ['exec', '-i', DB_CONTAINER, 'psql', '-U', 'postgres', '-qAt', '-v', 'ON_ERROR_STOP=1'], { input: sql, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] })

    return 'ok'
  } catch (error) {
    return String(error.stderr || error.message)
  }
}

const settings = body =>
  psql(`insert into public.forge_import_settings (organization_id, ${Object.keys(body).join(', ')}) values ('${ORG}', ${Object.values(body).join(', ')})
  on conflict (organization_id) do update set ${Object.keys(body).map(k => `${k} = excluded.${k}`).join(', ')};`)

const createJob = (data = {}, actor = ADMIN, org = ORG) =>
  rpc('forge_import_create_job', { p_organization_id: org, p_actor_user_id: actor, p_data: { import_type: 'personnel', file_name: `${TAG} people.csv`, headers: ['First', 'Last'], scan_verdict: 'clean', scan_engine: 'forge-builtin-1', ...data } })
const stage = (jobId, rows, options = { duplicate_mode: 'skip' }, actor = ADMIN) =>
  rpc('forge_import_stage', { p_organization_id: ORG, p_actor_user_id: actor, p_job_id: jobId, p_mapping: { First: 'first_name', Last: 'last_name' }, p_options: options, p_rows: rows })
const move = (jobId, action, actor = ADMIN, note = null) => rpc('forge_import_transition', { p_organization_id: ORG, p_actor_user_id: actor, p_job_id: jobId, p_action: action, p_note: note })
const record = (jobId, rowId, outcome, extra = {}) =>
  rpc('forge_import_record_row', {
    p_organization_id: ORG,
    p_job_id: jobId,
    p_row_id: rowId,
    p_outcome: outcome,
    p_target_table: extra.table ?? null,
    p_target_id: extra.target ?? null,
    p_before: extra.before ?? null,
    p_after: extra.after ?? null,
    p_rollback_class: extra.rollbackClass ?? null,
    p_error: extra.error ?? null
  })
const job = async id => (await ok(rest('forge_import_jobs', `id=eq.${id}&select=*`), 'job'))[0]
const rows = async id => ok(rest('forge_import_rows', `job_id=eq.${id}&select=*&order=row_number`), 'rows')
const row = (n, extra = {}) => ({ row_number: n, raw: { First: 'A' + n, Last: TAG }, mapped: { first_name: 'A' + n, last_name: TAG }, problems: [], warnings: [], operation: 'create', ...extra })

async function main() {
  if (!API_URL || !SERVICE_ROLE_KEY || !ANON_KEY) throw new Error('Set the Supabase URL and keys (see docs/LOCAL_DEVELOPMENT.md).')

  const user = await signIn('user@forge2.local')
  const savedSettings = psql(`select row_to_json(s) from public.forge_import_settings s where organization_id = '${ORG}';`).trim()

  psql(`delete from public.forge_import_settings where organization_id = '${ORG}';`)

  try {
    // -----------------------------------------------------------------------
    // Jobs and staging
    // -----------------------------------------------------------------------
    await fails(createJob({ import_type: 'spaceships' }), /Choose what to import/, 'bad type')
    await fails(createJob({ file_name: ' ' }), /Choose the file/, 'no file name')
    await fails(createJob({ storage_path: `${OTHER_ORG}/x.csv` }), /belong to this company/, 'path of another company')
    await fails(createJob({ scan_verdict: null }), /must be scanned/, 'no scan result')
    await fails(createJob({ scan_engine: '' }), /must be scanned/, 'no scan engine')
    await fails(createJob({ scan_verdict: 'overridden' }), /must be scanned/, 'an override is not a scan result')
    await fails(createJob({ file_format: 'xls' }), /CSV file or an Excel workbook/, 'bad file format')
    const a = await ok(createJob({ storage_path: `${ORG}/${crypto.randomUUID()}.csv`, file_sha256: 'a'.repeat(64), file_bytes: 120 }), 'job a')
    const b = await ok(createJob(), 'job b')
    const [jobA, jobB] = [await job(a), await job(b)]
    const year = new Date().getFullYear()

    assert.match(jobA.job_number, new RegExp(`^IMP-${year}-\\d{4}$`))
    assert.equal(Number(jobB.job_number.slice(9)), Number(jobA.job_number.slice(9)) + 1)
    assert.equal(jobA.status, 'uploaded')
    assert.deepEqual(jobA.headers, ['First', 'Last'])
    assert.deepEqual([jobA.file_format, jobA.scan_verdict, jobA.scan_engine, Boolean(jobA.scanned_at)], ['csv', 'clean', 'forge-builtin-1', true])
    await fails(createJob({ file_sha256: 'not-a-hash' }), /check constraint/, 'bad sha256')

    await fails(stage(a, []), /no rows/, 'empty file')
    settings({ max_rows: 2 })
    await fails(stage(a, [row(2), row(3), row(4)]), /3 rows; the most an import can take is 2/, 'too many rows')
    settings({ max_rows: 5000 })
    await fails(stage(a, [row(2)], { duplicate_mode: 'merge' }), /skipped or updated/, 'bad duplicate mode')

    const staged = await ok(
      stage(a, [
        row(2),
        row(3),
        row(4, { problems: ['Last name is required.'] }),
        row(5, { operation: 'skip', duplicate_of: crypto.randomUUID(), duplicate_reason: 'Same email as A5' }),
        row(6, { operation: 'update', duplicate_of: crypto.randomUUID(), duplicate_reason: 'Same employee number as A6' })
      ]),
      'stage a'
    )

    assert.deepEqual(staged, { total: 5, invalid: 1, to_create: 2, to_update: 1, to_skip: 1, needs_approval: false })
    const afterStage = await job(a)

    assert.equal(afterStage.status, 'validated')
    assert.equal(afterStage.duplicate_rows, 2)
    assert.equal(afterStage.options.duplicate_mode, 'skip')
    assert.deepEqual((await rows(a)).map(r => r.status), ['staged', 'staged', 'invalid', 'staged', 'staged'])
    // Staging again replaces the rows.
    await ok(stage(a, [row(2), row(3), row(4, { problems: ['x'] }), row(5, { operation: 'skip', duplicate_of: crypto.randomUUID() }), row(6, { operation: 'update', duplicate_of: crypto.randomUUID() })]), 'stage a again')
    assert.equal((await rows(a)).length, 5)
    console.log('ok - jobs, numbering and staging')

    // -----------------------------------------------------------------------
    // Approval
    // -----------------------------------------------------------------------
    settings({ approval_row_threshold: 3 })
    assert.equal((await ok(stage(a, [row(2), row(3), row(4, { problems: ['x'] }), row(5, { operation: 'skip' }), row(6, { operation: 'update', duplicate_of: crypto.randomUUID() })]), 'stage over threshold')).needs_approval, true)
    await fails(move(a, 'start'), /needs approval before it runs/, 'start without approval')
    await fails(move(a, 'approve', USER), /isn't waiting for approval/, 'approve before submit')
    assert.equal(await ok(move(a, 'submit'), 'submit'), 'awaiting_approval')
    await fails(move(a, 'approve', ADMIN), /Someone other than the person who uploaded/, 'uploader approves')
    await fails(move(a, 'reject', USER), /Say why/, 'send back without a note')
    assert.equal(await ok(move(a, 'reject', USER, 'Fix row 4'), 'send back'), 'validated')
    assert.equal((await job(a)).approval_note, 'Fix row 4')
    await ok(move(a, 'submit'), 'submit again')
    // Validating again while waiting puts it back to validated and clears the approval.
    assert.equal(await ok(move(a, 'approve', USER, 'Looks right'), 'approve'), 'approved')
    const approved = await job(a)

    assert.equal(approved.approved_by, USER)
    assert.ok(approved.approved_at)
    await fails(stage(a, [row(2)]), /approved; it can't be validated again/, 'stage after approval')
    // Below the threshold, no approval is needed, and submit is refused.
    settings({ approval_row_threshold: 100 })
    await ok(stage(b, [row(2)]), 'stage b')
    await fails(move(b, 'submit'), /small enough/, 'submit a small import')
    console.log('ok - approval by someone else, send back with a note')

    // -----------------------------------------------------------------------
    // Running: row results, idempotency, finish
    // -----------------------------------------------------------------------
    await fails(record(a, (await rows(a))[0].id, 'created', { table: 'forge_personnel', target: crypto.randomUUID() }), /isn't running/, 'record before start')
    assert.equal(await ok(move(a, 'start'), 'start'), 'running')
    assert.equal(await ok(move(a, 'start'), 'start again'), 'running')
    const running = await rows(a)

    assert.deepEqual(running.map(r => r.status), ['pending', 'pending', 'invalid', 'skipped', 'pending'])
    const [r2, r3, r4, r5, r6] = running
    const created2 = crypto.randomUUID()
    const target6 = crypto.randomUUID()

    await fails(record(a, r2.id, 'created', {}), /needs the record it wrote/, 'created without target')
    await fails(record(a, r6.id, 'updated', { table: 'forge_personnel', target: target6 }), /record as it was/, 'updated without before')
    await fails(record(a, r3.id, 'failed', { error: ' ' }), /needs the error/, 'failed without error')
    await fails(record(a, r2.id, 'exploded', {}), /Unknown row outcome/, 'bad outcome')
    await ok(record(a, r2.id, 'created', { table: 'forge_personnel', target: created2, after: { id: created2 } }), 'row 2 created')
    await fails(record(a, r2.id, 'failed', { error: 'again' }), /already applied/, 'second result for row 2')
    await fails(record(a, r4.id, 'created', { table: 'forge_personnel', target: crypto.randomUUID() }), /already applied/, 'result for an invalid row')
    await fails(record(a, r5.id, 'created', { table: 'forge_personnel', target: crypto.randomUUID() }), /already applied/, 'result for a skipped row')
    await ok(record(a, r6.id, 'updated', { table: 'forge_personnel', target: target6, before: { job_title: 'Old' }, after: { job_title: 'New' } }), 'row 6 updated')
    await fails(move(a, 'finish'), /1 rows haven't been applied/, 'finish with a pending row')
    await ok(record(a, r3.id, 'failed', { error: 'Location "Moon" wasn\'t found.' }), 'row 3 failed')
    assert.equal((await rows(a))[1].rollback_class, null)
    assert.equal((await rows(a))[0].rollback_class, 'reversible')
    assert.equal(await ok(move(a, 'finish'), 'finish'), 'completed_with_errors')
    const finished = await job(a)

    assert.deepEqual([finished.created_count, finished.updated_count, finished.skipped_count, finished.failed_count], [1, 1, 1, 1])
    assert.ok(finished.completed_at)
    await fails(move(a, 'cancel'), /can't be canceled/, 'cancel a finished import')
    console.log('ok - row results, one result per row, finish')

    // -----------------------------------------------------------------------
    // Retries
    // -----------------------------------------------------------------------
    await fails(rpc('forge_import_retry_row', { p_organization_id: ORG, p_actor_user_id: ADMIN, p_job_id: a, p_row_id: r2.id }), /Only a failed row/, 'retry a created row')

    for (let attempt = 1; attempt < 5; attempt++) {
      await ok(rpc('forge_import_retry_row', { p_organization_id: ORG, p_actor_user_id: ADMIN, p_job_id: a, p_row_id: r3.id }), `retry ${attempt}`)
      assert.equal((await job(a)).status, 'running')
      await ok(record(a, r3.id, 'failed', { error: 'Still missing' }), `fail ${attempt + 1}`)
    }
    assert.equal((await rows(a))[1].attempts, 5)
    await fails(rpc('forge_import_retry_row', { p_organization_id: ORG, p_actor_user_id: ADMIN, p_job_id: a, p_row_id: r3.id }), /tried 5 times/, 'sixth try')
    assert.equal(await ok(move(a, 'finish'), 'finish after retries'), 'completed_with_errors')
    console.log('ok - retries, up to 5 tries')

    // -----------------------------------------------------------------------
    // Rollback: reason, window, a later import, refused rows
    // -----------------------------------------------------------------------
    await fails(rpc('forge_import_begin_rollback', { p_organization_id: ORG, p_actor_user_id: ADMIN, p_job_id: b, p_reason: 'x' }), /Only a finished import/, 'roll back an unfinished import')
    await fails(rpc('forge_import_begin_rollback', { p_organization_id: ORG, p_actor_user_id: ADMIN, p_job_id: a, p_reason: '' }), /Say why/, 'rollback without reason')

    // A later import that updated a record of this one blocks the rollback until it is rolled back itself.
    const c = await ok(createJob({ file_name: `${TAG} later.csv` }), 'job c')

    await ok(stage(c, [row(2, { operation: 'update', duplicate_of: created2 })]), 'stage c')
    await ok(move(c, 'start'), 'start c')
    await ok(record(c, (await rows(c))[0].id, 'updated', { table: 'forge_personnel', target: created2, before: { job_title: null }, after: { job_title: 'Lead' } }), 'c updated row 2 record')
    await ok(move(c, 'finish'), 'finish c')
    await fails(rpc('forge_import_begin_rollback', { p_organization_id: ORG, p_actor_user_id: ADMIN, p_job_id: a, p_reason: 'Wrong file' }), /later import changed records/, 'rollback blocked by a later import')
    await ok(rpc('forge_import_begin_rollback', { p_organization_id: ORG, p_actor_user_id: ADMIN, p_job_id: c, p_reason: 'Undo the later one' }), 'begin rollback c')
    await ok(rpc('forge_import_record_rollback', { p_organization_id: ORG, p_job_id: c, p_row_id: (await rows(c))[0].id, p_reversed: true, p_note: null }), 'reverse c row')
    assert.equal(await ok(rpc('forge_import_finish_rollback', { p_organization_id: ORG, p_actor_user_id: ADMIN, p_job_id: c }), 'finish c rollback'), 'rolled_back')

    // The rollback window.
    settings({ rollback_days: 7 })
    psql(`begin; set local session_replication_role = replica; update public.forge_import_jobs set completed_at = now() - interval '8 days' where id = '${a}'; commit;`)
    await fails(rpc('forge_import_begin_rollback', { p_organization_id: ORG, p_actor_user_id: ADMIN, p_job_id: a, p_reason: 'Wrong file' }), /more than 7 days ago/, 'rollback outside the window')
    psql(`begin; set local session_replication_role = replica; update public.forge_import_jobs set completed_at = now() where id = '${a}'; commit;`)
    settings({ rollback_days: 30 })

    await fails(rpc('forge_import_record_rollback', { p_organization_id: ORG, p_job_id: a, p_row_id: r2.id, p_reversed: true, p_note: null }), /isn't being rolled back/, 'record before begin')
    await ok(rpc('forge_import_begin_rollback', { p_organization_id: ORG, p_actor_user_id: ADMIN, p_job_id: a, p_reason: 'Wrong file' }), 'begin rollback a')
    await ok(rpc('forge_import_begin_rollback', { p_organization_id: ORG, p_actor_user_id: ADMIN, p_job_id: a, p_reason: 'Wrong file' }), 'begin again is a no-op')
    await fails(rpc('forge_import_finish_rollback', { p_organization_id: ORG, p_actor_user_id: ADMIN, p_job_id: a }), /2 rows haven't been rolled back/, 'finish with rows left')
    await fails(rpc('forge_import_record_rollback', { p_organization_id: ORG, p_job_id: a, p_row_id: r3.id, p_reversed: true, p_note: null }), /Only a created or updated row/, 'roll back a failed row')
    await fails(rpc('forge_import_record_rollback', { p_organization_id: ORG, p_job_id: a, p_row_id: r6.id, p_reversed: false, p_note: '' }), /Say why/, 'refuse without a note')
    await ok(rpc('forge_import_record_rollback', { p_organization_id: ORG, p_job_id: a, p_row_id: r6.id, p_reversed: false, p_note: 'Kept: job title changed after the import.' }), 'refuse row 6')
    await ok(rpc('forge_import_record_rollback', { p_organization_id: ORG, p_job_id: a, p_row_id: r2.id, p_reversed: true, p_note: null }), 'reverse row 2')
    await fails(rpc('forge_import_record_rollback', { p_organization_id: ORG, p_job_id: a, p_row_id: r2.id, p_reversed: true, p_note: null }), /Only a created or updated row/, 'reverse twice')
    assert.equal(await ok(rpc('forge_import_finish_rollback', { p_organization_id: ORG, p_actor_user_id: ADMIN, p_job_id: a }), 'finish rollback a'), 'partially_rolled_back')
    const rolled = await job(a)

    assert.deepEqual([rolled.rolled_back_count, rolled.rollback_refused_count, rolled.created_count, rolled.updated_count], [1, 1, 1, 1])
    const journal = (await ok(rest('forge_import_journal', `job_id=eq.${a}&select=action&order=created_at`), 'journal')).map(entry => entry.action)

    assert.deepEqual(journal.slice(0, 3), ['uploaded', 'scanned', 'validated'])
    assert.ok(['submit', 'reject', 'approve', 'start', 'finish', 'retry', 'rollback_requested', 'rolled_back'].every(action => journal.includes(action)), journal.join(','))
    // Cancel an import that has not run.
    assert.equal(await ok(move(b, 'cancel', ADMIN, 'Wrong type'), 'cancel b'), 'canceled')
    await fails(move(b, 'start'), /canceled; it can't be run/, 'start a canceled import')
    console.log('ok - rollback: reason, window, later import, refused rows, finish')

    // -----------------------------------------------------------------------
    // Rollback helpers (s23b)
    // -----------------------------------------------------------------------
    const deps = await ok(rpc('forge_import_dependents', { p_table: 'locations', p_id: LOCATION, p_ignore: [] }), 'dependents')

    assert.ok(deps.some(item => item.table === 'forge_personnel' && item.count > 0), 'personnel at the location')
    const fewer = await ok(rpc('forge_import_dependents', { p_table: 'locations', p_id: LOCATION, p_ignore: ['forge_personnel'] }), 'dependents ignoring personnel')

    assert.ok(!fewer.some(item => item.table === 'forge_personnel'))
    await fails(rpc('forge_import_dependents', { p_table: 'auth.users', p_id: ADMIN, p_ignore: [] }), /Unknown import target/, 'dependents of another table')
    const chemicalId = psql(`select public.forge_chemical_save('${ORG}', '${ADMIN}', null, '{"product_name": "${TAG} Solvent"}'::jsonb, '[]'::jsonb);`).trim()

    await fails(rpc('forge_chemical_remove_imported', { p_organization_id: ORG, p_actor_user_id: ADMIN, p_chemical_id: chemicalId }), /Only a chemical added by an import that is being rolled back/, 'remove a chemical not from an import')
    const d = await ok(createJob({ import_type: 'chemicals', file_name: `${TAG} chemicals.csv` }), 'job d')

    await ok(rpc('forge_import_stage', { p_organization_id: ORG, p_actor_user_id: ADMIN, p_job_id: d, p_mapping: {}, p_options: { duplicate_mode: 'skip' }, p_rows: [row(2)] }), 'stage d')
    await ok(move(d, 'start'), 'start d')
    await ok(record(d, (await rows(d))[0].id, 'created', { table: 'forge_chemicals', target: chemicalId, after: { id: chemicalId } }), 'd created the chemical')
    await ok(move(d, 'finish'), 'finish d')
    await ok(rpc('forge_import_begin_rollback', { p_organization_id: ORG, p_actor_user_id: ADMIN, p_job_id: d, p_reason: 'Test' }), 'begin rollback d')
    await ok(rpc('forge_chemical_add_sds', { p_organization_id: ORG, p_actor_user_id: ADMIN, p_chemical_id: chemicalId, p_data: { revision_date: '2025-01-01', storage_path: `${ORG}/x/${RUN}.pdf`, file_name: 'x.pdf' } }), 'upload an sds')
    await fails(rpc('forge_chemical_remove_imported', { p_organization_id: ORG, p_actor_user_id: ADMIN, p_chemical_id: chemicalId }), /safety data sheet was uploaded/, 'remove with an uploaded SDS')
    psql(`begin; set local session_replication_role = replica; delete from public.forge_chemical_sds where chemical_id = '${chemicalId}'; commit;`)
    await ok(rpc('forge_chemical_add_sds', { p_organization_id: ORG, p_actor_user_id: ADMIN, p_chemical_id: chemicalId, p_data: { revision_date: '2025-01-01', url: 'https://example.com/sds.pdf' } }), 'sds link')
    await ok(rpc('forge_chemical_remove_imported', { p_organization_id: ORG, p_actor_user_id: ADMIN, p_chemical_id: chemicalId }), 'remove the imported chemical')
    assert.equal((await ok(rest('forge_chemicals', `id=eq.${chemicalId}&select=id`), 'chemical gone')).length, 0)
    assert.equal((await ok(rest('forge_chemical_sds', `chemical_id=eq.${chemicalId}&select=id`), 'sds gone')).length, 0)
    console.log('ok - rollback helpers: dependents, removing an imported chemical')

    // -----------------------------------------------------------------------
    // Guards
    // -----------------------------------------------------------------------
    await fails(rest('forge_import_jobs', '', { method: 'POST', body: { organization_id: ORG, job_number: 'IMP-X', import_type: 'personnel', file_name: 'x' } }), /Import Center workflow/, 'direct job insert')
    await fails(rest('forge_import_jobs', `id=eq.${a}`, { method: 'PATCH', body: { status: 'completed' } }), /Import Center workflow/, 'direct job update')
    await fails(rest('forge_import_rows', `id=eq.${r4.id}`, { method: 'PATCH', body: { status: 'created' } }), /Import Center workflow/, 'direct row update')
    await fails(rest('forge_import_jobs', `id=eq.${a}`, { method: 'DELETE' }), /Import Center workflow/, 'direct job delete')
    await fails(rest('forge_import_journal', `job_id=eq.${a}`, { method: 'PATCH', body: { message: 'x' } }), /journal can't be changed/, 'journal edit')
    await fails(rest('forge_import_journal', `job_id=eq.${a}`, { method: 'DELETE' }), /journal can't be changed/, 'journal delete')
    const flagged = sql => sqlError(`begin; select set_config('forge.import_workflow', 'on', true); ${sql}; commit;`)

    assert.match(sqlError(`update public.forge_import_jobs set status = 'completed' where id = '${b}'`), /Import Center workflow/)
    assert.match(flagged(`update public.forge_import_rows set target_id = gen_random_uuid() where id = '${r6.id}'`), /applied import row can't be changed/)
    assert.match(flagged(`update public.forge_import_rows set status = 'created' where id = '${r2.id}'`), /final/)
    assert.match(flagged(`delete from public.forge_import_rows where id = '${r6.id}'`), /Applied import rows are kept/)
    assert.match(flagged(`update public.forge_import_rows set job_id = '${b}' where id = '${r4.id}'`), /can't move/)
    assert.match(flagged(`update public.forge_import_journal set message = 'x' where job_id = '${a}'`), /journal can't be changed/)
    console.log('ok - guards: workflow only, applied rows fixed, journal append-only')

    // -----------------------------------------------------------------------
    // Scan gate (s23c)
    // -----------------------------------------------------------------------
    const flaggedSql = sql => sqlError(`begin; select set_config('forge.import_workflow', 'on', true); ${sql}; commit;`)
    const override = (jobId, actor, note) => rpc('forge_import_scan_override', { p_organization_id: ORG, p_actor_user_id: actor, p_job_id: jobId, p_note: note })
    const infected = await ok(
      createJob({ file_name: `${TAG} infected.csv`, storage_path: `${ORG}/${crypto.randomUUID()}.csv`, scan_verdict: 'infected', scan_detail: 'EICAR test signature' }),
      'infected job'
    )
    const suspicious = await ok(
      createJob({ file_name: `${TAG} macros.xlsx`, file_format: 'xlsx', sheet_name: 'Sheet1', storage_path: `${ORG}/${crypto.randomUUID()}.xlsx`, scan_verdict: 'suspicious', scan_detail: 'The workbook contains macros' }),
      'suspicious job'
    )

    for (const id of [infected, suspicious]) {
      const quarantined = await job(id)

      assert.equal(quarantined.status, 'quarantined', 'lands quarantined')
      assert.equal(quarantined.storage_path, null, 'the file is not kept')
      await fails(stage(id, [row(2)]), /quarantined; it can't be validated/, 'stage a quarantined import')
      await fails(move(id, 'cancel'), /quarantined|can't be canceled/, 'cancel a quarantined import')
      await fails(move(id, 'start'), /quarantined|can't be run/, 'start a quarantined import')
      await fails(override(id, USER, 'Looks fine'), /quarantined file can't be released/, 'release a quarantined file')
      await fails(rpc('forge_import_set_background', { p_organization_id: ORG, p_actor_user_id: ADMIN, p_job_id: id, p_on: true }), /Only a running import/, 'background for a quarantined import')
    }
    assert.equal((await job(suspicious)).file_format, 'xlsx')
    assert.equal((await job(suspicious)).sheet_name, 'Sheet1')
    const quarantineLog = await ok(rest('forge_import_journal', `job_id=eq.${infected}&select=action,message,metadata&order=created_at`), 'quarantine journal')

    assert.deepEqual(quarantineLog.map(entry => entry.action), ['uploaded', 'scanned'])
    assert.match(quarantineLog[1].message, /Quarantined: EICAR test signature/)
    assert.equal(quarantineLog[1].metadata.verdict, 'infected')
    // The triggers back the functions up, even inside the workflow (flag set, each in its own transaction).
    assert.match(flaggedSql(`update public.forge_import_jobs set status = 'canceled' where id = '${infected}'`), /stays quarantined/)
    assert.match(flaggedSql(`update public.forge_import_jobs set status = 'uploaded' where id = '${suspicious}'`), /stays quarantined/)

    const failedScan = await ok(createJob({ file_name: `${TAG} scanner-down.csv`, storage_path: `${ORG}/${crypto.randomUUID()}.csv`, scan_verdict: 'failed', scan_engine: 'forge-builtin-1+clamav', scan_detail: 'ClamAV unavailable (ECONNREFUSED)' }), 'failed scan job')
    const waiting = await job(failedScan)

    assert.equal(waiting.status, 'uploaded')
    assert.ok(waiting.storage_path, 'a failed scan keeps the file for the review')
    await fails(stage(failedScan, [row(2)]), /hasn't passed its malware scan/, 'stage before the review')
    assert.match(flaggedSql(`update public.forge_import_jobs set status = 'validated' where id = '${failedScan}'`), /hasn't passed its malware scan/)
    assert.match(flaggedSql(`update public.forge_import_jobs set scan_verdict = 'infected' where id = '${failedScan}'`), /infected file is quarantined/)
    await fails(override(failedScan, ADMIN, 'I trust it'), /Someone other than the person who uploaded/, 'the uploader releases it')
    await fails(override(failedScan, USER, '  '), /Say why/, 'release without a note')
    await fails(override(a, USER, 'Clean anyway'), /doesn't need a scan review/, 'release a clean file')
    await ok(override(failedScan, USER, 'Scanned by hand with the desktop scanner'), 'release by someone else')
    const released = await job(failedScan)

    assert.deepEqual([released.scan_verdict, released.scan_override_by, released.scan_override_note], ['overridden', USER, 'Scanned by hand with the desktop scanner'])
    assert.ok(released.scan_override_at)
    await fails(override(failedScan, USER, 'Again'), /doesn't need a scan review/, 'release twice')
    await ok(stage(failedScan, [row(2)]), 'stage after the review')
    assert.equal((await job(failedScan)).status, 'validated')
    const reviewLog = (await ok(rest('forge_import_journal', `job_id=eq.${failedScan}&select=action&order=created_at`), 'review journal')).map(entry => entry.action)

    assert.deepEqual(reviewLog.slice(0, 3), ['uploaded', 'scanned', 'scan_override'])
    console.log('ok - scan gate: quarantine, review of a failed scan by someone else with a note')

    // -----------------------------------------------------------------------
    // Background runs (s23c)
    // -----------------------------------------------------------------------
    const setBackground = (jobId, on, actor = ADMIN) => rpc('forge_import_set_background', { p_organization_id: ORG, p_actor_user_id: actor, p_job_id: jobId, p_on: on })
    const claim = jobId => rpc('forge_import_claim_background', { p_organization_id: ORG, p_job_id: jobId, p_lease_seconds: 60 })

    await fails(setBackground(failedScan, true), /Only a running import or rollback/, 'background before the run')
    await ok(setBackground(failedScan, false), 'turning it off is always allowed')
    assert.equal(await ok(claim(failedScan), 'claim a job not in the background'), false)
    assert.equal(await ok(move(failedScan, 'start', USER), 'start as USER'), 'running')
    const startedJob = await job(failedScan)

    assert.equal(startedJob.run_by, USER, 'run_by is who started it')
    assert.equal(startedJob.run_in_background, false)
    await ok(setBackground(failedScan, true, USER), 'leave it to the background')
    assert.equal((await job(failedScan)).run_in_background, true)
    await ok(setBackground(failedScan, true, USER), 'again is a no-op')
    assert.equal(await ok(claim(failedScan), 'first claim'), true)
    assert.ok((await job(failedScan)).background_heartbeat_at, 'the claim marks the heartbeat')
    assert.equal(await ok(claim(failedScan), 'second claim while the first pass holds the lease'), false)
    await ok(rpc('forge_import_release_background', { p_organization_id: ORG, p_job_id: failedScan }), 'release the lease')
    assert.equal(await ok(claim(failedScan), 'claim after the release'), true)
    await ok(rpc('forge_import_heartbeat', { p_organization_id: ORG, p_job_id: failedScan }), 'heartbeat')
    // The worker hands it back with the reason.
    await ok(rpc('forge_import_stop_background', { p_organization_id: ORG, p_job_id: failedScan, p_reason: 'the person who started it can no longer run it' }), 'stop')
    assert.equal((await job(failedScan)).run_in_background, false)
    const stopLog = await ok(rest('forge_import_journal', `job_id=eq.${failedScan}&action=eq.background&select=message,actor_user_id&order=created_at`), 'background journal')

    assert.deepEqual(stopLog.map(entry => entry.message), ['Left to run in the background', 'Background run stopped: the person who started it can no longer run it'])
    assert.equal(stopLog[1].actor_user_id, null)
    // Finishing clears the background flag.
    await ok(setBackground(failedScan, true, USER), 'background again')
    await ok(record(failedScan, (await rows(failedScan))[0].id, 'failed', { error: 'Test row' }), 'record the row')
    assert.equal(await ok(move(failedScan, 'finish'), 'finish'), 'failed')
    const finishedBg = await job(failedScan)

    assert.equal(finishedBg.run_in_background, false, 'cleared on finish')
    assert.equal(finishedBg.background_lease_until, null, 'the hand-back cleared the lease')
    assert.equal(finishedBg.run_by, USER, 'run_by kept')
    console.log('ok - background runs: only while running, run_by on start, claim, hand-back, cleared on finish')

    // -----------------------------------------------------------------------
    // No access for signed-in or anonymous users
    // -----------------------------------------------------------------------
    for (const table of ['forge_import_jobs', 'forge_import_rows', 'forge_import_journal', 'forge_import_profiles', 'forge_import_settings']) {
      for (const [who, token] of [['user', user.access_token], ['anon', ANON_KEY]]) {
        const r = await rest(table, 'select=id&limit=1', { token, apikey: ANON_KEY })

        assert.ok(r.status >= 400 || (Array.isArray(r.data) && r.data.length === 0), `${table} is closed to ${who}`)
      }
    }
    for (const [fn, body] of [
      ['forge_import_create_job', { p_organization_id: ORG, p_actor_user_id: USER, p_data: { import_type: 'personnel', file_name: 'x' } }],
      ['forge_import_transition', { p_organization_id: ORG, p_actor_user_id: USER, p_job_id: a, p_action: 'cancel', p_note: null }],
      ['forge_import_dependents', { p_table: 'locations', p_id: LOCATION, p_ignore: [] }],
      ['forge_import_scan_override', { p_organization_id: ORG, p_actor_user_id: USER, p_job_id: a, p_note: 'x' }],
      ['forge_import_set_background', { p_organization_id: ORG, p_actor_user_id: USER, p_job_id: a, p_on: true }],
      ['forge_import_heartbeat', { p_organization_id: ORG, p_job_id: a }],
      ['forge_import_claim_background', { p_organization_id: ORG, p_job_id: a, p_lease_seconds: 60 }],
      ['forge_import_release_background', { p_organization_id: ORG, p_job_id: a }],
      ['forge_import_stop_background', { p_organization_id: ORG, p_job_id: a, p_reason: 'x' }],
      ['forge_chemical_remove_imported', { p_organization_id: ORG, p_actor_user_id: USER, p_chemical_id: chemicalId }]
    ]) {
      await fails(rpc(fn, body, { token: user.access_token }), /permission denied|not find/, `${fn} as a signed-in user`)
      await fails(rpc(fn, body, { token: ANON_KEY, apikey: ANON_KEY }), /permission denied|not find/, `${fn} as anon`)
    }
    console.log('ok - no access for signed-in or anonymous users')

    // -----------------------------------------------------------------------
    // Permissions, grants, menu and bucket
    // -----------------------------------------------------------------------
    const permissions = await ok(rest('forge_permission_registry', 'feature_key=eq.import_center&select=id,permission_key,default_scope,tenant_can_scope'), 'permissions')

    assert.deepEqual(permissions.map(item => item.permission_key).sort(), ['imports.approve', 'imports.manage', 'imports.run', 'imports.view'])
    assert.ok(permissions.every(item => item.default_scope === 'organization' && item.tenant_can_scope === false), 'company-wide')
    // Every target permission the app checks exists.
    const targets = await ok(rest('forge_permission_registry', 'permission_key=in.(personnel.create,personnel.edit,personnel.configure,tenant.settings.manage,training.record_completion,training.approve,fleet.create,fleet.edit,chemicals.manage,chemicals.inventory,chemicals.approve)&select=permission_key'), 'targets')

    assert.equal(targets.length, 11)
    const roles = await ok(rest('forge_tenant_roles', 'select=id,role_key'), 'roles')
    const grants = await ok(rest('forge_tenant_role_permissions', `select=role_id,permission_id,scope&permission_id=in.(${permissions.map(item => item.id).join(',')})`), 'grants')
    const grantsFor = roleKey => {
      const role = roles.find(item => item.role_key === roleKey)

      return (role ? grants.filter(item => item.role_id === role.id) : []).map(item => permissions.find(p => p.id === item.permission_id).permission_key).sort()
    }

    assert.deepEqual(grantsFor('company-administrator'), ['imports.approve', 'imports.manage', 'imports.run', 'imports.view'])
    assert.deepEqual(grantsFor('company-owner'), ['imports.approve', 'imports.manage', 'imports.run', 'imports.view'])
    assert.deepEqual(grantsFor('employee'), [])
    const menu = await ok(rest('forge_experience_elements', 'element_key=eq.nav.imports&select=route,category,settings'), 'menu')

    assert.equal(menu[0].route, '/imports')
    assert.equal(menu[0].category, 'System Tools')
    assert.equal(menu[0].settings.required_permission, 'imports.view')
    assert.equal(psql(`select public from storage.buckets where id = 'forge-imports';`).trim(), 'f')
    console.log('ok - permissions, grants, menu and bucket')
  } finally {
    psql(
      `begin; set local session_replication_role = replica;
       create temp table s23_jobs on commit drop as select id from public.forge_import_jobs where organization_id = '${ORG}' and file_name like '${TAG}%';
       delete from public.forge_import_journal where job_id in (select id from s23_jobs);
       delete from public.forge_import_rows where job_id in (select id from s23_jobs);
       delete from public.forge_import_jobs where id in (select id from s23_jobs);
       create temp table s23_chem on commit drop as select id from public.forge_chemicals where organization_id = '${ORG}' and product_name like '${TAG}%';
       delete from public.forge_chemical_activity where chemical_id in (select id from s23_chem);
       delete from public.forge_chemical_sds where chemical_id in (select id from s23_chem);
       delete from public.forge_chemicals where id in (select id from s23_chem);
       delete from public.forge_import_settings where organization_id = '${ORG}';
       ${savedSettings ? `insert into public.forge_import_settings select * from json_populate_record(null::public.forge_import_settings, '${savedSettings.replace(/'/g, "''")}'::json);` : ''}
       commit;`
    )
  }

  console.log('\nport-s23 import center database checks passed')
}

main().catch(error => {
  console.error(error)
  process.exit(1)
})
