/**
 * Port slice 21 follow-up: machine safety reminders end to end (plain node against the running app and PostgREST).
 *
 * Creates, all tagged "PW-S21 cron <run>" at the main location (rpc forge_machine_create, then dated in replica mode):
 *   - "Due": periodic inspection due in 3 days -> machine_inspection expiring; assessment review due in 3 days ->
 *     machine_assessment expiring;
 *   - "Overdue": periodic inspection due 10 days ago -> machine_inspection expired;
 *   - "No LOTO": electrical energy and no approved LOTO procedure -> machine_loto missing;
 *   - "Quiet": inspected and assessed, nothing due -> nothing.
 * Every machine has its own 30-day interval, so the company interval does not matter; the dates sit outside any
 * reminder window the settings allow except where a notice is expected.
 * Calls GET /api/machines/cron with Bearer FORGE_CRON_SECRET (apps/web/.env.local) and checks the notice log (one row
 * per subject, kind, due date, stage and manager at the location), the notification events (kind_stage, resource
 * machine) and their in-app (sent) and email (pending) deliveries for admin; a second run sends nothing new; a wrong
 * secret is refused. Cleans up as supabase_admin in replica mode, children first.
 *
 * Run from apps/web (dev server running): node tests/port-s21-machines-cron.cjs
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
const RUN = Date.now().toString().slice(-7)
const TAG = `PW-S21 cron ${RUN}`

assert.ok(API_URL && SERVICE_ROLE_KEY, 'Supabase URL and service role key are needed (apps/web/.env.local).')
assert.ok(SECRET, 'FORGE_CRON_SECRET is needed in apps/web/.env.local.')

const headers = (prefer = 'return=representation') => ({ apikey: SERVICE_ROLE_KEY, Authorization: 'Bearer ' + SERVICE_ROLE_KEY, 'Content-Type': 'application/json', Prefer: prefer })

const rest = async (pathname, { method = 'GET', body, prefer } = {}) => {
  const response = await fetch(API_URL + '/rest/v1/' + pathname, { method, headers: headers(prefer), body: body ? JSON.stringify(body) : undefined })
  const text = await response.text()

  if (!response.ok) throw new Error(`${method} ${pathname} → ${response.status} ${text}`)

  return text ? JSON.parse(text) : null
}

const rpc = (name, args) => rest('rpc/' + name, { method: 'POST', body: args })

/** supabase_admin may switch the guards off (replica mode): test setup (dating) and clean-up only. */
const psql = sql => execFileSync('docker', ['exec', '-i', DB_CONTAINER, 'psql', '-U', 'supabase_admin', '-d', 'postgres', '-qAt', '-v', 'ON_ERROR_STOP=1'], { input: sql, encoding: 'utf8', stdio: ['pipe', 'pipe', 'ignore'] })

const asReplica = sql => psql(`begin; set local session_replication_role = replica; ${sql} commit;`)

const cron = async (secret = SECRET) => {
  const response = await fetch(BASE + '/api/machines/cron', { method: 'GET', headers: { Authorization: 'Bearer ' + secret } })

  return { status: response.status, body: await response.json().catch(() => null) }
}

const noticeLog = machineId => rest(`forge_machine_notice_log?subject_id=eq.${machineId}&select=subject_kind,stage,due_on,recipient_user_id&order=subject_kind,recipient_user_id`)

const events = machineId =>
  rest(`forge_notification_events?source_module=eq.machines&resource_id=eq.${machineId}&select=id,event_type,resource_type,title,payload,forge_notification_deliveries(channel,status,recipient_user_id)&order=created_at`)

const main = async () => {
  let passed = 0
  const ok = label => {
    passed += 1
    console.log('ok - ' + label)
  }

  const startedAt = new Date().toISOString()
  const today = psql(`select public.forge_machine_today('${ORG}');`).trim()
  const shift = days => new Date(Date.parse(today + 'T12:00:00Z') + days * 86400_000).toISOString().slice(0, 10)
  const settings = (await rest(`forge_machine_settings?organization_id=eq.${ORG}&select=*`))[0] || { expiry_notice_days: 14, require_loto_procedure: true }
  const window = settings.expiry_notice_days

  assert.ok(settings.require_loto_procedure, 'expects LOTO procedures to be required (the default)')
  assert.ok(window >= 4, 'expects a reminder window of at least 4 days')

  const machines = {}

  try {
    const unauthorized = await cron('wrong-secret')

    assert.equal(unauthorized.status, 401, 'a wrong secret is refused')
    ok('the cron refuses a wrong secret')

    const create = async (name, extra = {}) => {
      const id = await rpc('forge_machine_create', {
        p_organization_id: ORG,
        p_actor_user_id: ADMIN,
        p_data: { name: `${TAG} ${name}`, location_id: LOCATION, machine_type: 'lathe', energy_sources: [], hazards: [], inspection_interval_days: 30, ...extra }
      })

      machines[name] = id

      return id
    }

    // Periodic due = last + 30 days. "Far" is past any reminder window (at most 90 days).
    const far = window + 5
    const due = await create('Due')
    const overdue = await create('Overdue')
    const noLoto = await create('No LOTO', { energy_sources: ['electrical'] })
    const quiet = await create('Quiet')

    asReplica(`
      update public.forge_machines set last_periodic_on = '${shift(3 - 30)}', assessment_due_on = '${shift(3)}' where id = '${due}';
      update public.forge_machines set last_periodic_on = '${shift(-40)}', assessment_due_on = '${shift(far + 400)}' where id = '${overdue}';
      update public.forge_machines set inspection_interval_days = 365, last_periodic_on = '${shift(far - 365)}', assessment_due_on = '${shift(far + 400)}' where id = '${noLoto}';
      update public.forge_machines set inspection_interval_days = 365, last_periodic_on = '${shift(far - 365)}', assessment_due_on = '${shift(far + 400)}' where id = '${quiet}';
    `)
    const created = (await rest(`forge_machines?id=eq.${noLoto}&select=created_at`))[0].created_at.slice(0, 10)

    const first = await cron()

    assert.equal(first.status, 200, 'the cron runs: ' + JSON.stringify(first.body))
    assert.equal(first.body.ok, true)
    const mine = (first.body.results || []).find(row => row.organizationId === ORG)

    assert.ok(mine && !mine.error && !mine.skipped, 'the company was checked: ' + JSON.stringify(mine))
    assert.ok(!mine.failures, 'no notice failed: ' + JSON.stringify(mine))
    ok('the cron runs for the company')

    // The notice log: one row per subject, stage, due date and recipient; admin is always one of the recipients.
    const expectLog = async (machineId, expected, label) => {
      const rows = await noticeLog(machineId)
      const kinds = [...new Set(rows.map(row => `${row.subject_kind}/${row.stage}/${row.due_on}`))].sort()

      assert.deepEqual(kinds, expected.map(item => `${item.kind}/${item.stage}/${item.dueOn}`).sort(), label + ': notice log kinds')
      for (const item of expected) {
        const recipients = rows.filter(row => row.subject_kind === item.kind && row.stage === item.stage).map(row => row.recipient_user_id)

        assert.ok(recipients.includes(ADMIN), `${label}: admin gets the ${item.kind} ${item.stage} notice`)
        assert.equal(new Set(recipients).size, recipients.length, `${label}: once per recipient`)
      }

      const evts = await events(machineId)

      assert.deepEqual([...new Set(evts.map(row => row.event_type))].sort(), expected.map(item => `${item.kind}_${item.stage}`).sort(), label + ': notification event kinds')
      assert.equal(evts.length, rows.length, label + ': one notification event per logged notice')
      for (const event of evts) {
        assert.equal(event.resource_type, 'machine')
        const forAdmin = event.forge_notification_deliveries.filter(row => row.recipient_user_id === ADMIN)

        if (event.payload.recipient_user_id !== ADMIN) continue
        assert.deepEqual(
          forAdmin.map(row => `${row.channel}:${row.status}`).sort(),
          ['email:pending', 'in_app:sent'],
          `${label}: admin's ${event.event_type} goes in-app and by email`
        )
        assert.match(event.title, new RegExp(TAG))
      }

      return rows.length
    }

    let total = 0

    total += await expectLog(
      due,
      [
        { kind: 'machine_inspection', stage: 'expiring', dueOn: shift(3) },
        { kind: 'machine_assessment', stage: 'expiring', dueOn: shift(3) }
      ],
      'due machine'
    )
    ok('a periodic inspection and an assessment review coming due are each sent')
    total += await expectLog(overdue, [{ kind: 'machine_inspection', stage: 'expired', dueOn: shift(-10) }], 'overdue machine')
    ok('an overdue periodic inspection is sent')
    total += await expectLog(noLoto, [{ kind: 'machine_loto', stage: 'missing', dueOn: created }], 'no-LOTO machine')
    ok('hazardous energy with no approved LOTO procedure is sent')
    assert.deepEqual(await noticeLog(quiet), [], 'nothing is due for the quiet machine')
    assert.deepEqual(await events(quiet), [])
    ok('a machine with nothing due gets nothing')

    // Second run: nothing new for any of them.
    const second = await cron()

    assert.equal(second.status, 200)
    let again = 0

    for (const id of [due, overdue, noLoto, quiet]) {
      again += (await noticeLog(id)).length
      assert.equal((await events(id)).length, (await noticeLog(id)).length)
    }
    assert.equal(again, total, 'a second run sends nothing new')
    ok('a second run is deduped')
  } finally {
    const ids = Object.values(machines)
    const list = ids.length ? ids.map(id => `'${id}'`).join(',') : "'00000000-0000-0000-0000-000000000000'"

    asReplica(`
      create temp table s21c_machines on commit drop as select id, asset_id from public.forge_machines where id in (${list})
        union select m.id, m.asset_id from public.forge_machines m join public.forge_assets a on a.id = m.asset_id where a.organization_id = '${ORG}' and a.name like '${TAG} %';
      -- Notices this run's cron calls made, for these machines or anything else in the company that happened to be due.
      create temp table s21c_events on commit drop as
        select id from public.forge_notification_events
        where source_module = 'machines' and (resource_id in (select id from s21c_machines)
          or (organization_id = '${ORG}' and actor_user_id is null and created_at >= '${startedAt}'));
      delete from public.forge_notification_deliveries where event_id in (select id from s21c_events);
      delete from public.forge_notification_events where id in (select id from s21c_events);
      delete from public.forge_machine_notice_log where subject_id in (select id from s21c_machines) or (organization_id = '${ORG}' and sent_at >= '${startedAt}');
      delete from public.forge_machine_activity where machine_id in (select id from s21c_machines);
      delete from public.forge_machines where id in (select id from s21c_machines);
      delete from public.forge_asset_status_history where asset_id in (select asset_id from s21c_machines);
      delete from public.forge_asset_activity where asset_id in (select asset_id from s21c_machines);
      delete from public.forge_assets where id in (select asset_id from s21c_machines);
    `)
  }

  const left = psql(`select count(*) from public.forge_assets where organization_id = '${ORG}' and name like '${TAG} %';`).trim()

  assert.equal(left, '0', 'clean-up removed the test machines')
  ok('clean-up removed everything it made')

  console.log(`\nport-s21 machine cron checks passed (${passed})`)
}

main().catch(error => {
  console.error(error)
  process.exit(1)
})
