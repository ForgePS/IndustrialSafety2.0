/**
 * Port slice 22: chemical safety reminders end to end (plain node against the running app and PostgREST).
 *
 * Creates, all tagged "PW-S22 cron <run>" (rpc forge_chemical_save / review / add_sds / container_save, then dated in
 * replica mode):
 *   - "Requested": waiting for approval -> chemical_request pending;
 *   - "No SDS": approved while the SDS rule is off, no sheet -> chemical_sds missing;
 *   - "Review": SDS review due in 3 days -> chemical_sds expiring; one container expires in 3 days -> container_expiry
 *     expiring; another was last counted 400 days ago -> container_count expired;
 *   - "Quiet": SDS current, a container counted today with no expiry -> nothing;
 *   - "Trained" (port slice 22c): requires a course and is in use where "Pat" works without it -> chemical_training
 *     missing for Pat, logged with the course.
 * Calls GET /api/chemicals/cron with Bearer FORGE_CRON_SECRET and checks the notice log (once per subject, stage, due
 * date and recipient; admin always among them) and the notification events with in-app and email deliveries; a second
 * run sends nothing new; a wrong secret is refused. Restores the settings and cleans up as supabase_admin in replica
 * mode, children first.
 *
 * Run from apps/web (dev server running): node tests/port-s22-chemicals-cron.cjs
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
const TAG = `PW-S22 cron ${RUN}`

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
  const response = await fetch(BASE + '/api/chemicals/cron', { method: 'GET', headers: { Authorization: 'Bearer ' + secret } })

  return { status: response.status, body: await response.json().catch(() => null) }
}

const noticeLog = subjectId => rest(`forge_chemical_notice_log?subject_id=eq.${subjectId}&select=subject_kind,stage,due_on,recipient_user_id&order=subject_kind,recipient_user_id`)
const events = subjectId =>
  rest(`forge_notification_events?source_module=eq.chemicals&payload->>dedupe_key=like.*${subjectId}*&select=id,event_type,title,payload,forge_notification_deliveries(channel,status,recipient_user_id)&order=created_at`)

const main = async () => {
  let passed = 0
  const ok = label => {
    passed += 1
    console.log('ok - ' + label)
  }
  const startedAt = new Date().toISOString()
  const today = psql(`select public.forge_chemical_today('${ORG}');`).trim()
  const shift = days => new Date(Date.parse(today + 'T12:00:00Z') + days * 86400_000).toISOString().slice(0, 10)
  const savedSettings = psql(`select row_to_json(s) from public.forge_chemical_settings s where organization_id = '${ORG}';`).trim()
  const subjects = {}

  // Known settings for the run: approval and SDS required, 30-day window, 365-day counts.
  psql(`delete from public.forge_chemical_settings where organization_id = '${ORG}';`)

  try {
    const unauthorized = await cron('wrong-secret')

    assert.equal(unauthorized.status, 401, 'a wrong secret is refused')
    ok('the cron refuses a wrong secret')

    const save = name => rpc('forge_chemical_save', { p_organization_id: ORG, p_actor_user_id: ADMIN, p_chemical_id: null, p_data: { product_name: `${TAG} ${name}` }, p_components: [] })
    const approve = id => rpc('forge_chemical_review', { p_organization_id: ORG, p_actor_user_id: ADMIN, p_chemical_id: id, p_decision: 'approve', p_note: null, p_conditions: null, p_allowed_location_ids: [] })
    const sds = id => rpc('forge_chemical_add_sds', { p_organization_id: ORG, p_actor_user_id: ADMIN, p_chemical_id: id, p_data: { revision_date: shift(-30), url: 'https://example.com/sds.pdf' } })
    const container = (id, extra = {}) =>
      rpc('forge_chemical_container_save', { p_organization_id: ORG, p_actor_user_id: ADMIN, p_container_id: null, p_data: { chemical_id: id, location_id: LOCATION, area: `${TAG} store`, size: 1, unit: 'gal', ...extra } })

    subjects.requested = await save('Requested')
    subjects.noSds = await save('No SDS')
    psql(`insert into public.forge_chemical_settings (organization_id, require_sds_for_approval) values ('${ORG}', false);`)
    await approve(subjects.noSds)
    psql(`delete from public.forge_chemical_settings where organization_id = '${ORG}';`)
    subjects.review = await save('Review')
    await sds(subjects.review)
    await approve(subjects.review)
    subjects.expiring = await container(subjects.review, { expires_on: shift(3) })
    subjects.uncounted = await container(subjects.review)
    subjects.quiet = await save('Quiet')
    await sds(subjects.quiet)
    await approve(subjects.quiet)
    subjects.quietBox = await container(subjects.quiet)
    // Port slice 22c: a chemical that requires a course, in use where a person without it works -> chemical_training missing.
    const course = psql(`insert into public.forge_training_courses (organization_id, title, is_active) values ('${ORG}', '${TAG} Corrosives', true) returning id;`).trim().split(/\s+/)[0]
    const [person] = await rest('forge_personnel', { method: 'POST', body: { organization_id: ORG, first_name: 'Pat', last_name: TAG, employment_status: 'active', location_id: LOCATION } })

    subjects.trained = (await rpc('forge_chemical_save', { p_organization_id: ORG, p_actor_user_id: ADMIN, p_chemical_id: null, p_data: { product_name: `${TAG} Trained`, required_course_ids: [course] }, p_components: [] }))
    await sds(subjects.trained)
    await approve(subjects.trained)
    subjects.trainedBox = await container(subjects.trained)
    subjects.person = person.id
    asReplica(`
      update public.forge_chemicals set sds_review_due_on = '${shift(3)}' where id = '${subjects.review}';
      update public.forge_chemical_containers set last_counted_on = '${shift(-400)}' where id = '${subjects.uncounted}';
    `)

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
        assert.match(event.title, new RegExp(TAG))
      }

      return rows.length
    }

    let total = 0

    total += await expectLog(subjects.requested, [{ kind: 'chemical_request', stage: 'pending', dueOn: null }], 'requested')
    ok('a request waiting for approval is sent')
    total += await expectLog(subjects.noSds, [{ kind: 'chemical_sds', stage: 'missing', dueOn: null }], 'no SDS')
    ok('an approved chemical with no SDS is sent')
    total += await expectLog(subjects.review, [{ kind: 'chemical_sds', stage: 'expiring', dueOn: shift(3) }], 'review due')
    ok('an SDS review coming due is sent')
    total += await expectLog(subjects.expiring, [{ kind: 'container_expiry', stage: 'expiring', dueOn: shift(3) }], 'expiring container')
    ok('a container expiring is sent')
    total += await expectLog(subjects.uncounted, [{ kind: 'container_count', stage: 'expired', dueOn: shift(-400 + 365) }], 'uncounted container')
    ok('a container count overdue is sent')
    total += await expectLog(subjects.person, [{ kind: 'chemical_training', stage: 'missing', dueOn: null }], 'training gap')
    const courseIds = [...new Set((await rest(`forge_chemical_notice_log?subject_id=eq.${subjects.person}&select=course_id`)).map(row => row.course_id))]
    const [trainingEvent] = await events(subjects.person)

    assert.equal(courseIds.length, 1, 'the training notice is for the one course')
    assert.match(trainingEvent.title, /^Chemical training missing: Pat /)
    assert.match(trainingEvent.forge_notification_deliveries.find(row => row.channel === 'in_app') ? trainingEvent.title : '', /Pat/)
    assert.equal(courseIds[0], course)
    ok('a person missing a required course is sent once per course')
    for (const id of [subjects.quiet, subjects.quietBox, subjects.trainedBox]) {
      assert.deepEqual(await noticeLog(id), [], 'nothing is due for the quiet chemical')
      assert.deepEqual(await events(id), [])
    }
    ok('a chemical with nothing due gets nothing')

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
      create temp table s22c_chem on commit drop as select id from public.forge_chemicals where organization_id = '${ORG}' and product_name like '${TAG} %';
      create temp table s22c_events on commit drop as
        select id from public.forge_notification_events
        where source_module = 'chemicals' and organization_id = '${ORG}' and created_at >= '${startedAt}';
      delete from public.forge_notification_deliveries where event_id in (select id from s22c_events);
      delete from public.forge_notification_events where id in (select id from s22c_events);
      delete from public.forge_chemical_notice_log where organization_id = '${ORG}' and sent_at >= '${startedAt}';
      delete from public.forge_chemical_activity where chemical_id in (select id from s22c_chem);
      delete from public.forge_chemical_inventory_log where chemical_id in (select id from s22c_chem);
      delete from public.forge_chemical_containers where chemical_id in (select id from s22c_chem);
      delete from public.forge_chemical_sds where chemical_id in (select id from s22c_chem);
      delete from public.forge_chemical_components where chemical_id in (select id from s22c_chem);
      delete from public.forge_chemicals where id in (select id from s22c_chem);
      delete from public.forge_training_courses where organization_id = '${ORG}' and title like '${TAG} %';
      delete from public.forge_personnel_employment_events where personnel_id in (select id from public.forge_personnel where organization_id = '${ORG}' and last_name = '${TAG}');
      delete from public.forge_personnel where organization_id = '${ORG}' and last_name = '${TAG}';
      delete from public.forge_chemical_settings where organization_id = '${ORG}';
      ${savedSettings ? `insert into public.forge_chemical_settings select * from json_populate_record(null::public.forge_chemical_settings, '${savedSettings.replace(/'/g, "''")}'::json);` : ''}
    `)
  }

  const left = psql(`select count(*) from public.forge_chemicals where organization_id = '${ORG}' and product_name like '${TAG} %';`).trim()

  assert.equal(left, '0', 'clean-up removed the test chemicals')
  ok('clean-up removed everything it made')
  console.log(`\nport-s22 chemical cron checks passed (${passed})`)
}

main().catch(error => {
  console.error(error)
  process.exit(1)
})
