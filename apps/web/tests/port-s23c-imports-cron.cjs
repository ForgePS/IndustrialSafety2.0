/**
 * Port slice 23c: background imports end to end (plain node against the running app and PostgREST).
 *
 * Jobs are created and staged through the workflow functions (departments at the demo location, tagged
 * "PW-S23c cron <run>"), then:
 *   - a wrong secret is refused (401);
 *   - "Left": started by the admin and left to run in the background -> GET /api/imports/cron applies every row as the
 *     admin and finishes the job (completed, background off, the departments exist, journal 'finish');
 *   - its rollback left to the background -> the cron reverses it (rolled back, the departments are gone);
 *   - "Lost": started by the demo user, who may not run imports -> the cron applies nothing, turns background off and
 *     journals why; the job stays running for someone to take over;
 *   - slice 23e: the admin takes it over (note required, not the same person, only a running job) and the cron finishes it.
 * Cleans up its own tagged records as supabase_admin in replica mode, children first.
 *
 * Run from apps/web (dev server running): node tests/port-s23c-imports-cron.cjs
 */
const fs = require('fs')
const path = require('path')
const assert = require('node:assert/strict')
const { execFileSync } = require('child_process')

for (const file of ['../.env.local', '../.env']) {
  const envPath = path.join(__dirname, file)

  if (!fs.existsSync(envPath)) continue
  for (const line of fs.readFileSync(envPath, 'utf8').split(/\r?\n/)) {
    const match = line.match(/^([A-Z0-9_]+)=(.*)$/)

    if (match && !process.env[match[1]]) process.env[match[1]] = match[2].replace(/^"(.*)"$/, '$1')
  }
}

const BASE = process.env.SMOKE_BASE_URL || 'http://localhost:3000'
const API_URL = process.env.API_URL || process.env.NEXT_PUBLIC_SUPABASE_URL
const SERVICE_ROLE_KEY = process.env.SERVICE_ROLE_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY
const SECRET = process.env.FORGE_CRON_SECRET
const DB_CONTAINER = process.env.SUPABASE_DB_CONTAINER || 'supabase_db_forge-industrial-safety-2-0'
const ORG = '20000000-0000-4000-8000-000000000100'
const LOCATION = '20000000-0000-4000-8000-000000000300'
const ADMIN = '20000000-0000-4000-8000-000000000001'
const USER = '20000000-0000-4000-8000-000000000002'
const RUN = Date.now().toString().slice(-7)
const TAG = `PW-S23c cron ${RUN}`

assert.ok(API_URL && SERVICE_ROLE_KEY, 'Supabase URL and service role key are needed (apps/web/.env.local).')
assert.ok(SECRET, 'FORGE_CRON_SECRET is needed in apps/web/.env.local.')

const headers = () => ({ apikey: SERVICE_ROLE_KEY, Authorization: 'Bearer ' + SERVICE_ROLE_KEY, 'Content-Type': 'application/json', Prefer: 'return=representation' })

const rest = async (pathname, { method = 'GET', body } = {}) => {
  const response = await fetch(API_URL + '/rest/v1/' + pathname, { method, headers: headers(), body: body ? JSON.stringify(body) : undefined })
  const text = await response.text()

  if (!response.ok) throw new Error(`${method} ${pathname} → ${response.status} ${text}`)

  return text ? JSON.parse(text) : null
}

const rpc = (name, args) => rest('rpc/' + name, { method: 'POST', body: args })

const psql = sql => execFileSync('docker', ['exec', '-i', DB_CONTAINER, 'psql', '-U', 'supabase_admin', '-d', 'postgres', '-qAt', '-v', 'ON_ERROR_STOP=1'], { input: sql, encoding: 'utf8', stdio: ['pipe', 'pipe', 'ignore'] })

const cron = async (secret = SECRET) => {
  const response = await fetch(BASE + '/api/imports/cron', { method: 'GET', headers: { Authorization: 'Bearer ' + secret } })

  return { status: response.status, body: await response.json().catch(() => null) }
}

const job = async id => (await rest(`forge_import_jobs?id=eq.${id}&select=*`))[0]
const journal = id => rest(`forge_import_journal?job_id=eq.${id}&select=action,message,actor_user_id&order=created_at`)
const departments = name => rest(`forge_departments?organization_id=eq.${ORG}&name=like.${encodeURIComponent(name + '*')}&select=id,name,location_id&order=name`)

/** A departments import of `names`, staged and started by `starter`, left to the background. */
const backgroundJob = async (label, names, starter) => {
  const id = await rpc('forge_import_create_job', {
    p_organization_id: ORG,
    p_actor_user_id: starter,
    p_data: { import_type: 'departments', file_name: `${TAG} ${label}.csv`, headers: ['Name', 'Location'], scan_verdict: 'clean', scan_engine: 'forge-builtin-1' }
  })

  await rpc('forge_import_stage', {
    p_organization_id: ORG,
    p_actor_user_id: starter,
    p_job_id: id,
    p_mapping: { Name: 'name', Location: 'location' },
    p_options: { duplicate_mode: 'skip' },
    p_rows: names.map((name, index) => ({
      row_number: index + 2,
      raw: { Name: name, Location: LOCATION },
      mapped: { name, location: LOCATION, location_id: LOCATION },
      problems: [],
      warnings: [],
      operation: 'create'
    }))
  })
  assert.equal(await rpc('forge_import_transition', { p_organization_id: ORG, p_actor_user_id: starter, p_job_id: id, p_action: 'start', p_note: null }), 'running')
  await rpc('forge_import_set_background', { p_organization_id: ORG, p_actor_user_id: starter, p_job_id: id, p_on: true })

  return id
}

const main = async () => {
  let passed = 0
  const ok = label => {
    passed += 1
    console.log('ok - ' + label)
  }

  try {
    const unauthorized = await cron('wrong-secret')

    assert.equal(unauthorized.status, 401, 'a wrong secret is refused')
    assert.equal((await cron('')).status, 401, 'no secret is refused')
    ok('the cron refuses a wrong or missing secret')

    // A job left in the background is finished by the cron, as the person who started it.
    const leftNames = [`${TAG} Left A`, `${TAG} Left B`, `${TAG} Left C`]
    const left = await backgroundJob('left', leftNames, ADMIN)
    const lost = await backgroundJob('lost', [`${TAG} Lost A`], USER)

    assert.equal((await job(left)).run_by, ADMIN)
    assert.equal((await job(lost)).run_by, USER)
    const first = await cron()

    assert.equal(first.status, 200, JSON.stringify(first.body))
    const leftResult = first.body.results.find(item => item.jobId === left)
    const lostResult = first.body.results.find(item => item.jobId === lost)

    assert.ok(leftResult && leftResult.done, 'the left job finished: ' + JSON.stringify(leftResult))
    const finished = await job(left)

    assert.equal(finished.status, 'completed')
    assert.equal(finished.created_count, 3)
    assert.equal(finished.run_in_background, false, 'background is off once finished')
    assert.equal(finished.background_lease_until, null, 'the lease was given back')
    assert.ok(finished.background_heartbeat_at, 'the pass left its heartbeat')
    assert.deepEqual((await departments(`${TAG} Left`)).map(item => [item.name, item.location_id]), leftNames.map(name => [name, LOCATION]))
    const leftLog = await journal(left)

    assert.ok(leftLog.some(entry => entry.action === 'finish' && entry.actor_user_id === ADMIN), 'finished as the admin: ' + leftLog.map(entry => entry.action).join(','))
    const audit = await rest(`forge_creator_audit_log?entity_type=eq.import_job&entity_id=eq.${left}&action=eq.import.completed&select=actor_user_id`)

    assert.deepEqual(audit.map(item => item.actor_user_id), [ADMIN], 'the completion is audited as the admin')
    ok('a job left in the background is finished by the cron as the person who started it')

    // A runner who lost the rights: nothing applied, background off, the reason in the journal.
    assert.ok(lostResult && lostResult.stopped, 'the lost job was stopped: ' + JSON.stringify(lostResult))
    const stopped = await job(lost)

    assert.equal(stopped.status, 'running', 'stays running for someone to take over')
    assert.equal(stopped.run_in_background, false)
    assert.equal(stopped.created_count, 0)
    assert.equal((await departments(`${TAG} Lost`)).length, 0, 'nothing was applied')
    const lostLog = await journal(lost)
    const stopEntry = lostLog.filter(entry => entry.action === 'background').pop()

    assert.match(stopEntry.message, /^Background run stopped: the person who started it can no longer run it/)
    assert.equal(stopEntry.actor_user_id, null)
    // The next run leaves it alone.
    const second = await cron()

    assert.equal(second.status, 200)
    assert.ok(!second.body.results.some(item => item.jobId === lost || item.jobId === left), 'neither job is picked up again')
    ok('a job whose runner lost the rights is stopped with a journal entry')

    // Slice 23e: someone who can run it takes it over; the worker then continues as them.
    const refuse = async (args, pattern, label) => {
      await assert.rejects(rpc('forge_import_take_over', { p_organization_id: ORG, p_job_id: lost, ...args }), pattern, label)
    }

    await refuse({ p_actor_user_id: ADMIN, p_note: '' }, /Say why you are taking over/, 'a note is required')
    await refuse({ p_actor_user_id: USER, p_note: `${TAG} me` }, /already are the person/, 'not the same person')
    await refuse({ p_actor_user_id: ADMIN, p_job_id: left, p_note: `${TAG} done` }, /Only a running import/, 'not a finished job')
    assert.equal(await rpc('forge_import_take_over', { p_organization_id: ORG, p_actor_user_id: ADMIN, p_job_id: lost, p_note: `${TAG} the starter lost access` }), 'running')
    const taken = await job(lost)

    assert.equal(taken.run_by, ADMIN, 'the run is recorded as the admin now')
    const takenLog = (await journal(lost)).filter(entry => entry.action === 'taken_over')

    assert.equal(takenLog.length, 1)
    assert.equal(takenLog[0].actor_user_id, ADMIN)
    assert.match(takenLog[0].message, /^Run taken over: PW-S23c cron/)
    await rpc('forge_import_set_background', { p_organization_id: ORG, p_actor_user_id: ADMIN, p_job_id: lost, p_on: true })
    const resumed = await cron()

    assert.ok(resumed.body.results.find(item => item.jobId === lost)?.done, 'the taken-over job finished: ' + JSON.stringify(resumed.body.results))
    assert.equal((await job(lost)).status, 'completed')
    assert.equal((await departments(`${TAG} Lost`)).length, 1, 'its row was applied as the admin')
    ok('a stopped run can be taken over and the worker continues it as the new person')

    // A rollback left to the background is finished too, as the person who asked for it.
    await rpc('forge_import_begin_rollback', { p_organization_id: ORG, p_actor_user_id: ADMIN, p_job_id: left, p_reason: `${TAG} undo` })
    await rpc('forge_import_set_background', { p_organization_id: ORG, p_actor_user_id: ADMIN, p_job_id: left, p_on: true })
    const third = await cron()

    assert.equal(third.status, 200)
    assert.ok(third.body.results.find(item => item.jobId === left)?.done, 'the rollback finished: ' + JSON.stringify(third.body.results))
    const undone = await job(left)

    assert.equal(undone.status, 'rolled_back')
    assert.equal(undone.rolled_back_count, 3)
    assert.equal(undone.run_in_background, false)
    assert.equal((await departments(`${TAG} Left`)).length, 0, 'the departments are gone')
    ok('a rollback left in the background is finished by the cron')
  } finally {
    psql(`begin; set local session_replication_role = replica;
      create temp table s23c_jobs on commit drop as select id from public.forge_import_jobs where organization_id = '${ORG}' and file_name like '${TAG} %';
      delete from public.forge_import_journal where job_id in (select id from s23c_jobs);
      delete from public.forge_import_rows where job_id in (select id from s23c_jobs);
      delete from public.forge_import_jobs where id in (select id from s23c_jobs);
      delete from public.forge_departments where organization_id = '${ORG}' and name like '${TAG} %';
      commit;`)
  }

  console.log(`\n${passed} port-s23c import cron checks passed`)
}

main().catch(error => {
  console.error(error)
  process.exit(1)
})
