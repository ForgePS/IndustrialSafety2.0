/**
 * Port slice 24: warehouse safety reminders end to end (plain node against the running app and PostgREST).
 *
 * Creates, all tagged "PW-S24 cron <run>" (rpc forge_warehouse_rack_save / report_damage / dock_save / dock_check, then
 * dated in replica mode):
 *   - "Due": internal inspection 25 days ago -> rack_internal due_soon (due in 5 days);
 *   - "Over": internal 40 days ago and expert 400 days ago -> rack_internal overdue and rack_expert overdue;
 *   - "Red": red damage not offloaded -> rack_damage open (due the day it was reported);
 *   - "Amber": amber damage past its repair date -> rack_damage overdue; another amber still in time -> nothing;
 *   - "Quiet": inspected today, no damage -> nothing;
 *   - dock: an unsafe check 3 hours old and not released -> dock_unsafe open; an unsafe check just now, and an old one
 *     already released -> nothing.
 * Calls GET /api/warehouse/cron with Bearer FORGE_CRON_SECRET and checks the notice log (once per subject, stage, due
 * date and recipient; admin always among them) and the notification events with in-app and email deliveries; a second
 * run sends nothing new; a wrong secret is refused. Restores the settings and cleans up only this run's records as
 * supabase_admin in replica mode, children first.
 *
 * Run from apps/web (dev server running): node tests/port-s24-warehouse-cron.cjs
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
const TAG = `PW-S24 cron ${RUN}`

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
  const response = await fetch(BASE + '/api/warehouse/cron', { method: 'GET', headers: { Authorization: 'Bearer ' + secret } })

  return { status: response.status, body: await response.json().catch(() => null) }
}

const noticeLog = subjectId => rest(`forge_warehouse_notice_log?subject_id=eq.${subjectId}&select=subject_kind,stage,due_on,recipient_user_id&order=subject_kind,recipient_user_id`)
const events = subjectId =>
  rest(`forge_notification_events?source_module=eq.warehouse&payload->>dedupe_key=like.*${subjectId}*&select=id,event_type,title,payload,forge_notification_deliveries(channel,status,recipient_user_id)&order=created_at`)

const actor = { p_organization_id: ORG, p_actor_user_id: ADMIN }

const main = async () => {
  let passed = 0
  const ok = label => {
    passed += 1
    console.log('ok - ' + label)
  }
  const today = psql(`select public.forge_warehouse_today('${ORG}');`).trim()
  const shift = days => new Date(Date.parse(today + 'T12:00:00Z') + days * 86400_000).toISOString().slice(0, 10)
  const savedSettings = psql(`select row_to_json(s) from public.forge_warehouse_settings s where organization_id = '${ORG}';`).trim()
  const subjects = {}

  // Known settings for the run: the defaults (30-day internal, 365-day expert, 28-day amber repair, 14-day reminders).
  asReplica(`delete from public.forge_warehouse_settings where organization_id = '${ORG}';`)

  try {
    const unauthorized = await cron('wrong-secret')

    assert.equal(unauthorized.status, 401, 'a wrong secret is refused')
    ok('the cron refuses a wrong secret')

    const rack = (name, data = {}) =>
      rpc('forge_warehouse_rack_save', { ...actor, p_rack_id: null, p_data: { location_id: LOCATION, label: `${TAG} ${name}`, load_plaque_posted: true, anchored: true, beam_capacity_lb: '4000', last_internal_on: today, last_expert_on: today, ...data } })
    const damage = (rackId, severity) => rpc('forge_warehouse_report_damage', { ...actor, p_rack_id: rackId, p_via: 'report', p_item: { component: 'upright', severity, description: `${TAG} ${severity}` } })

    subjects.due = await rack('Due', { last_internal_on: shift(-25) })
    subjects.over = await rack('Over', { last_internal_on: shift(-40), last_expert_on: shift(-400) })
    subjects.red = await rack('Red')
    subjects.redDamage = await damage(subjects.red, 'red')
    subjects.amber = await rack('Amber')
    subjects.amberLate = await damage(subjects.amber, 'amber')
    subjects.amberInTime = await damage(subjects.amber, 'amber')
    subjects.quiet = await rack('Quiet')
    asReplica(`update public.forge_warehouse_rack_damage set repair_due_on = '${shift(-1)}' where id = '${subjects.amberLate}';`)

    subjects.dock = await rpc('forge_warehouse_dock_save', {
      ...actor,
      p_dock_id: null,
      p_data: { location_id: LOCATION, door_number: `${TAG} D1`, leveler_type: 'hydraulic', plate_capacity_lb: '20000', restraint: 'wheel_chocks', has_lights: true }
    })
    const answers = { restraint: 'no', trailer_floor: 'yes', plate_secured: 'yes', leveler_ok: 'yes', lights: 'yes', area_clear: 'yes' }
    const check = trailer => rpc('forge_warehouse_dock_check', { ...actor, p_dock_id: subjects.dock, p_data: { operation: 'unloading', trailer_number: trailer, tractor_attached: true, answers } })

    subjects.oldUnsafe = await check('T-OLD')
    subjects.newUnsafe = await check('T-NEW')
    subjects.released = await check('T-GONE')
    await rpc('forge_warehouse_dock_release', { ...actor, p_check_id: subjects.released })
    const threeHoursAgo = new Date(Date.now() - 3 * 3600_000).toISOString()

    asReplica(`update public.forge_warehouse_dock_checks set checked_at = '${threeHoursAgo}' where id in ('${subjects.oldUnsafe}', '${subjects.released}');`)

    const first = await cron()

    assert.equal(first.status, 200, 'the cron runs: ' + JSON.stringify(first.body))
    assert.equal(first.body.ok, true)
    const mine = (first.body.results || []).find(row => row.organizationId === ORG)

    assert.ok(mine && !mine.error && !mine.skipped, 'the company was checked: ' + JSON.stringify(mine))
    assert.ok(!mine.failures, 'no notice failed: ' + JSON.stringify(mine))
    ok('the cron runs for the company')

    const expectLog = async (subjectId, expected, label) => {
      const rows = await noticeLog(subjectId)
      const kinds = [...new Set(rows.map(row => `${row.subject_kind}/${row.stage}/${row.due_on}`))].sort()

      assert.deepEqual(kinds, expected.map(item => `${item.kind}/${item.stage}/${item.dueOn}`).sort(), label + ': notice log kinds')
      for (const item of expected) {
        const recipients = rows.filter(row => row.subject_kind === item.kind && row.stage === item.stage).map(row => row.recipient_user_id)

        assert.ok(recipients.includes(ADMIN), `${label}: admin gets the ${item.kind} ${item.stage} notice`)
        assert.equal(new Set(recipients).size, recipients.length, `${label}: once per recipient`)
      }
      const evts = await events(subjectId)

      assert.deepEqual([...new Set(evts.map(row => row.event_type))].sort(), [...new Set(expected.map(item => `${item.kind}_${item.stage}`))].sort(), label + ': notification event kinds')
      assert.equal(evts.length, rows.length, label + ': one notification event per logged notice')
      for (const event of evts) {
        if (event.payload.recipient_user_id !== ADMIN) continue
        const forAdmin = event.forge_notification_deliveries.filter(row => row.recipient_user_id === ADMIN)

        assert.deepEqual(forAdmin.map(row => `${row.channel}:${row.status}`).sort(), ['email:pending', 'in_app:sent'], `${label}: admin's ${event.event_type} goes in-app and by email`)
      }

      return { rows: rows.length, events: evts }
    }

    let total = 0
    const tally = result => {
      total += result.rows

      return result.events
    }

    const dueEvents = tally(await expectLog(subjects.due, [{ kind: 'rack_internal', stage: 'due_soon', dueOn: shift(5) }], 'internal due'))

    assert.match(dueEvents[0].title, new RegExp(`^Internal rack inspection due: RK-\\d+ ${TAG} Due$`))
    ok('an internal rack inspection coming due is sent')
    tally(
      await expectLog(
        subjects.over,
        [
          { kind: 'rack_internal', stage: 'overdue', dueOn: shift(-10) },
          { kind: 'rack_expert', stage: 'overdue', dueOn: shift(-35) }
        ],
        'overdue'
      )
    )
    ok('overdue internal and expert inspections are sent')
    const redEvents = tally(await expectLog(subjects.redDamage, [{ kind: 'rack_damage', stage: 'open', dueOn: today }], 'red damage'))

    assert.match(redEvents[0].title, /^Red rack damage not offloaded: RK-\d+$/)
    ok('red damage not offloaded is sent')
    tally(await expectLog(subjects.amberLate, [{ kind: 'rack_damage', stage: 'overdue', dueOn: shift(-1) }], 'amber late'))
    ok('amber damage past its repair date is sent')
    const dockEvents = tally(await expectLog(subjects.oldUnsafe, [{ kind: 'dock_unsafe', stage: 'open', dueOn: null }], 'unsafe dock'))

    assert.match(dockEvents[0].title, new RegExp(`^Unsafe trailer still at door ${TAG} D1$`))
    ok('an unsafe trailer left at the dock for 2 hours is sent')
    for (const id of [subjects.quiet, subjects.red, subjects.amber, subjects.amberInTime, subjects.newUnsafe, subjects.released]) {
      assert.deepEqual(await noticeLog(id), [], 'nothing is due for ' + id)
      assert.deepEqual(await events(id), [])
    }
    ok('nothing is sent for a quiet rack, amber damage in time, a fresh unsafe check or a released trailer')

    const second = await cron()

    assert.equal(second.status, 200)
    let again = 0

    for (const id of Object.values(subjects)) {
      const rows = await noticeLog(id)

      again += rows.length
      assert.equal((await events(id)).length, rows.length)
    }
    assert.equal(again, total, 'a second run sends nothing new')
    ok('a second run is deduped')
  } finally {
    asReplica(`
      create temp table s24c_racks on commit drop as select id from public.forge_warehouse_racks where organization_id = '${ORG}' and label like '${TAG} %';
      create temp table s24c_docks on commit drop as select id from public.forge_warehouse_docks where organization_id = '${ORG}' and door_number like '${TAG} %';
      create temp table s24c_damage on commit drop as select id from public.forge_warehouse_rack_damage where rack_id in (select id from s24c_racks);
      create temp table s24c_checks on commit drop as select id from public.forge_warehouse_dock_checks where dock_id in (select id from s24c_docks);
      create temp table s24c_subjects on commit drop as
        select id from s24c_racks union all select id from s24c_docks union all select id from s24c_damage union all select id from s24c_checks;
      create temp table s24c_events on commit drop as
        select id from public.forge_notification_events
        where source_module = 'warehouse' and organization_id = '${ORG}' and resource_id in (select id from s24c_subjects);
      delete from public.forge_notification_deliveries where event_id in (select id from s24c_events);
      delete from public.forge_notification_events where id in (select id from s24c_events);
      delete from public.forge_warehouse_notice_log where subject_id in (select id from s24c_subjects);
      delete from public.forge_warehouse_activity where subject_id in (select id from s24c_subjects) or rack_id in (select id from s24c_racks);
      delete from public.forge_warehouse_rack_damage where id in (select id from s24c_damage);
      delete from public.forge_warehouse_rack_inspections where rack_id in (select id from s24c_racks);
      delete from public.forge_warehouse_dock_checks where id in (select id from s24c_checks);
      delete from public.forge_warehouse_racks where id in (select id from s24c_racks);
      delete from public.forge_warehouse_docks where id in (select id from s24c_docks);
      delete from public.forge_warehouse_settings where organization_id = '${ORG}';
      ${savedSettings ? `insert into public.forge_warehouse_settings select * from json_populate_record(null::public.forge_warehouse_settings, '${savedSettings.replace(/'/g, "''")}'::json);` : ''}
    `)
  }

  const left = psql(`select count(*) from public.forge_warehouse_racks where organization_id = '${ORG}' and label like '${TAG} %';`).trim()

  assert.equal(left, '0', 'clean-up removed the test racks')
  ok('clean-up removed everything it made')
  console.log(`\nport-s24 warehouse cron checks passed (${passed})`)
}

main().catch(error => {
  console.error(error)
  process.exit(1)
})
