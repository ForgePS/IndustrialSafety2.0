/**
 * Port slice 25: manufacturing safety reminders end to end (plain node against the running app and PostgREST).
 *
 * Creates, all tagged "PW-S25 cron <run>" (rpc forge_mfg_line_save / hazard_save / startup_check / report_stop /
 * resume_stop, then dated in replica mode):
 *   - "Hazards": a hazard review due in 5 days -> hazard_review due_soon; one 3 days overdue -> hazard_review overdue;
 *     no startup check today -> startup_missing open (only from 10:00 company time; before that nothing);
 *   - "Held": a guard-bypass stop still open -> line_hold open (due the day it was held);
 *   - "Review": a stop resumed 5 days ago and not reviewed -> stop_review overdue (due 3 days after the restart);
 *   - "Gap": today's startup check with a crew member missing the line's required course (allowed by the setting for the
 *     run) -> training_gap open (due on the check's date);
 *   - "Quiet": a passing check today, nothing open -> nothing; "Idle": an idle line -> nothing.
 * Calls GET /api/manufacturing/cron with Bearer FORGE_CRON_SECRET and checks the notice log (once per subject, stage,
 * due date and recipient; admin always among them) and the notification events with in-app and email deliveries; a
 * second run sends nothing new; a wrong secret is refused. Restores the settings and cleans up only this run's records
 * as supabase_admin in replica mode, children first.
 *
 * Run from apps/web (dev server running): node tests/port-s25-manufacturing-cron.cjs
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
const SORTER = '65000000-0000-4000-8000-000000001012'
const HEARING = '65000000-0000-4000-8000-000000004005'
const UNTRAINED = '60000000-0000-4000-8000-000000003001'
const STARTUP_REMINDER_HOUR = 10
const RUN = Date.now().toString().slice(-7)
const TAG = `PW-S25 cron ${RUN}`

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
  const response = await fetch(BASE + '/api/manufacturing/cron', { method: 'GET', headers: { Authorization: 'Bearer ' + secret } })

  return { status: response.status, body: await response.json().catch(() => null) }
}

const noticeLog = subjectId => rest(`forge_mfg_notice_log?subject_id=eq.${subjectId}&select=subject_kind,stage,due_on,recipient_user_id&order=subject_kind,recipient_user_id`)
const events = subjectId =>
  rest(`forge_notification_events?source_module=eq.manufacturing&payload->>dedupe_key=like.*${subjectId}*&select=id,event_type,title,resource_type,payload,forge_notification_deliveries(channel,status,recipient_user_id)&order=created_at`)

const actor = { p_organization_id: ORG, p_actor_user_id: ADMIN }
const ALL_YES = { guards: 'yes', e_stops: 'yes', interlocks: 'yes', loto_removed: 'yes', area_clear: 'yes', housekeeping: 'yes', ppe: 'yes', lighting: 'yes', leaks: 'yes', warning_devices: 'yes' }

const main = async () => {
  let passed = 0
  const ok = label => {
    passed += 1
    console.log('ok - ' + label)
  }
  const today = psql(`select public.forge_mfg_today('${ORG}');`).trim()
  const shift = days => new Date(Date.parse(today + 'T12:00:00Z') + days * 86400_000).toISOString().slice(0, 10)
  const savedSettings = psql(`select row_to_json(s) from public.forge_mfg_settings s where organization_id = '${ORG}';`).trim()
  const subjects = {}

  // Known settings for the run: the defaults (startup check required, 3-day stop review, 14-day reminders), with
  // untrained crew allowed so the gap is recorded instead of refused.
  asReplica(`delete from public.forge_mfg_settings where organization_id = '${ORG}';`)
  await rpc('forge_mfg_save_settings', { ...actor, p_data: { block_untrained_crew: false } })

  try {
    const unauthorized = await cron('wrong-secret')

    assert.equal(unauthorized.status, 401, 'a wrong secret is refused')
    ok('the cron refuses a wrong secret')

    const line = (name, data = {}) => rpc('forge_mfg_line_save', { ...actor, p_line_id: null, p_data: { location_id: LOCATION, name: `${TAG} ${name}`, shifts: '1', ...data } })
    const hazard = lineId => rpc('forge_mfg_hazard_save', { ...actor, p_hazard_id: null, p_data: { line_id: lineId, category: 'caught_in', description: `${TAG} nip point`, severity: '3', likelihood: '3', controls: [] } })
    const startup = (lineId, crew = []) => rpc('forge_mfg_startup_check', { ...actor, p_line_id: lineId, p_data: { shift: '1', answers: ALL_YES, crew } })
    const stop = (lineId, category) => rpc('forge_mfg_report_stop', { ...actor, p_line_id: lineId, p_via: 'app', p_data: { category, description: `${TAG} ${category}` } })

    subjects.hazards = await line('Hazards')
    subjects.hazardDue = await hazard(subjects.hazards)
    subjects.hazardOver = await hazard(subjects.hazards)
    asReplica(`
      update public.forge_mfg_hazards set review_due_on = '${shift(5)}' where id = '${subjects.hazardDue}';
      update public.forge_mfg_hazards set review_due_on = '${shift(-3)}' where id = '${subjects.hazardOver}';`)

    subjects.held = await line('Held')
    await startup(subjects.held)
    subjects.heldStop = await stop(subjects.held, 'guard_bypass')

    subjects.review = await line('Review')
    await startup(subjects.review)
    subjects.reviewStop = await stop(subjects.review, 'near_miss')
    await rpc('forge_mfg_resume_stop', { ...actor, p_stop_id: subjects.reviewStop, p_note: 'Cleared', p_is_manager: true })
    asReplica(`update public.forge_mfg_safety_stops set occurred_at = '${shift(-5)}T11:00:00Z', resumed_at = '${shift(-5)}T12:00:00Z' where id = '${subjects.reviewStop}';`)

    subjects.gap = await line('Gap', { machines: [{ asset_id: SORTER }], course_ids: [HEARING] })
    subjects.gapCheck = await startup(subjects.gap, [UNTRAINED])

    subjects.quiet = await line('Quiet')
    await startup(subjects.quiet)
    subjects.idle = await line('Idle')
    await rpc('forge_mfg_line_save', { ...actor, p_line_id: subjects.idle, p_data: { location_id: LOCATION, name: `${TAG} Idle`, shifts: '1', idle: true } })

    const hour = Number(psql(`select extract(hour from now() at time zone coalesce((select nullif(timezone, '') from public.organizations where id = '${ORG}'), 'America/Chicago'))::int;`).trim())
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

      assert.deepEqual([...new Set(evts.map(row => row.event_type))].sort(), [...new Set(expected.map(item => `mfg_${item.kind}_${item.stage}`))].sort(), label + ': notification event kinds')
      assert.equal(evts.length, rows.length, label + ': one notification event per logged notice')
      for (const event of evts) {
        assert.equal(event.resource_type, 'mfg_line', label + ': the notice points at the line')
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

    const dueEvents = tally(await expectLog(subjects.hazardDue, [{ kind: 'hazard_review', stage: 'due_soon', dueOn: shift(5) }], 'hazard review due'))

    assert.match(dueEvents[0].title, /^Hazard review due: HZ-\d{4} on LN-\d{4}$/)
    tally(await expectLog(subjects.hazardOver, [{ kind: 'hazard_review', stage: 'overdue', dueOn: shift(-3) }], 'hazard review overdue'))
    ok('hazard reviews coming due and overdue are sent')

    const afterHour = hour >= STARTUP_REMINDER_HOUR
    const startupEvents = tally(await expectLog(subjects.hazards, afterHour ? [{ kind: 'startup_missing', stage: 'open', dueOn: today }] : [], 'startup missing'))

    if (afterHour) assert.match(startupEvents[0].title, /^No startup check today: LN-\d{4}$/)
    ok(afterHour ? `a running line with no startup check by ${STARTUP_REMINDER_HOUR}:00 is sent (company hour ${hour})` : `no startup reminder before ${STARTUP_REMINDER_HOUR}:00 (company hour ${hour})`)

    const holdEvents = tally(await expectLog(subjects.held, [{ kind: 'line_hold', stage: 'open', dueOn: today }], 'line hold'))

    assert.match(holdEvents[0].title, /^Line on safety hold: LN-\d{4}$/)
    ok('a line on safety hold is sent')
    tally(await expectLog(subjects.reviewStop, [{ kind: 'stop_review', stage: 'overdue', dueOn: shift(-2) }], 'stop review'))
    ok('a resumed stop not reviewed in 3 days is sent')
    const gapEvents = tally(await expectLog(subjects.gap, [{ kind: 'training_gap', stage: 'open', dueOn: today }], 'training gap'))

    assert.match(gapEvents[0].title, /^Crew without required training: LN-\d{4}$/)
    ok('crew without required training on the latest startup check is sent')

    for (const id of [subjects.quiet, subjects.idle, subjects.review, subjects.heldStop]) {
      assert.deepEqual(await noticeLog(id), [], 'nothing is due for ' + id)
      assert.deepEqual(await events(id), [])
    }
    ok('nothing is sent for a quiet line, an idle line, a line checked today or the held stop itself')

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
      create temp table s25c_lines on commit drop as select id from public.forge_mfg_lines where organization_id = '${ORG}' and name like '${TAG} %';
      create temp table s25c_subjects on commit drop as
        select id from s25c_lines
        union all select id from public.forge_mfg_hazards where line_id in (select id from s25c_lines)
        union all select id from public.forge_mfg_safety_stops where line_id in (select id from s25c_lines);
      create temp table s25c_events on commit drop as
        select id from public.forge_notification_events where source_module = 'manufacturing' and organization_id = '${ORG}' and resource_id in (select id from s25c_lines);
      delete from public.forge_notification_deliveries where event_id in (select id from s25c_events);
      delete from public.forge_notification_events where id in (select id from s25c_events);
      delete from public.forge_mfg_notice_log where subject_id in (select id from s25c_subjects);
      delete from public.forge_mfg_activity where line_id in (select id from s25c_lines);
      delete from public.forge_mfg_changeovers where line_id in (select id from s25c_lines);
      delete from public.forge_mfg_safety_stops where line_id in (select id from s25c_lines);
      delete from public.forge_mfg_startup_checks where line_id in (select id from s25c_lines);
      delete from public.forge_mfg_hazards where line_id in (select id from s25c_lines);
      delete from public.forge_mfg_line_machines where line_id in (select id from s25c_lines);
      delete from public.forge_mfg_line_courses where line_id in (select id from s25c_lines);
      delete from public.forge_mfg_line_jsas where line_id in (select id from s25c_lines);
      delete from public.forge_mfg_lines where id in (select id from s25c_lines);
      delete from public.forge_mfg_settings where organization_id = '${ORG}';
      ${savedSettings ? `insert into public.forge_mfg_settings select * from json_populate_record(null::public.forge_mfg_settings, '${savedSettings.replace(/'/g, "''")}'::json);` : ''}
    `)
  }

  const left = psql(`select count(*) from public.forge_mfg_lines where organization_id = '${ORG}' and name like '${TAG} %';`).trim()

  assert.equal(left, '0', 'clean-up removed the test lines')
  assert.equal(psql(`select count(*) from public.forge_mfg_settings where organization_id = '${ORG}';`).trim(), savedSettings ? '1' : '0', 'settings restored')
  ok('clean-up removed everything it made and restored the settings')
  console.log(`\nport-s25 manufacturing cron checks passed (${passed})`)
}

main().catch(error => {
  console.error(error)
  process.exit(1)
})
