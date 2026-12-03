/**
 * Port slice 20 (agent B): cranes & rigging reminders end to end (plain node against the running app and PostgREST).
 *
 * Creates, all tagged "PW-S20B cron <run>":
 *   - a second location, and a throwaway signed-in user (a member of the company with no role) linked to one person;
 *   - cranes (rpc forge_crane_create, with a periodic inspection date):
 *       main location, periodic due in 10 days -> expiring;   main, overdue 3 days -> expired;
 *       main, inspected a month ago -> nothing;               second location, due in 5 days -> expiring
 *   - rigging (inserted with an inspection date): main, due in 10 days -> expiring; shared (no location), overdue ->
 *     expired; main, current -> nothing
 *   - rigger qualifications (rpc forge_crane_qualify, then dated with replica mode): main, expires in 10 days ->
 *     expiring; second location and linked to the throwaway user, expired 3 days ago -> expired; main, a year out ->
 *     nothing; main, suspended, expiring -> nothing
 * user@ gets cranes.manage and cranes.qualify allow overrides at location scope for the run (their scope is the main
 * location only), so main-location notices go to admin and user@; the second location's and shared rigging's to admin
 * only (plus the person's own user for their qualification). Calls /api/cranes/cron with FORGE_CRON_SECRET and checks one
 * notice-log row per subject and kind, in-app (sent) and email (pending) deliveries, nothing on a second run, a new
 * window once the due date changes, and a refused wrong secret.
 *
 * Run from apps/web (dev server running): node tests/port-s20-cranes-cron.cjs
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

const BASE = process.env.SMOKE_BASE_URL || 'http://localhost:3010'
const API_URL = process.env.API_URL || process.env.NEXT_PUBLIC_SUPABASE_URL
const SERVICE_ROLE_KEY = process.env.SERVICE_ROLE_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY
const SECRET = process.env.FORGE_CRON_SECRET
const DB_CONTAINER = process.env.SUPABASE_DB_CONTAINER || 'supabase_db_forge-industrial-safety-2-0'
const ORG = '20000000-0000-4000-8000-000000000100'
const LOCATION = '20000000-0000-4000-8000-000000000300'
const ADMIN = '20000000-0000-4000-8000-000000000001'
const USER = '20000000-0000-4000-8000-000000000002'
const RUN = Date.now().toString().slice(-7)
const TAG = `PW-S20B cron ${RUN}`
const TAG_PREFIX = `PW-S20B-cron-${RUN}`

assert.ok(API_URL && SERVICE_ROLE_KEY, 'Supabase URL and service role key are needed (apps/web/.env.local).')
assert.ok(SECRET, 'FORGE_CRON_SECRET is needed in apps/web/.env.local.')

const headers = (prefer = 'return=representation') => ({ apikey: SERVICE_ROLE_KEY, Authorization: 'Bearer ' + SERVICE_ROLE_KEY, 'Content-Type': 'application/json', Prefer: prefer })

const rest = async (pathname, { method = 'GET', body, prefer } = {}) => {
  const response = await fetch(API_URL + '/rest/v1/' + pathname, { method, headers: headers(prefer), body: body ? JSON.stringify(body) : undefined })
  const text = await response.text()

  if (!response.ok) throw new Error(`${method} ${pathname} → ${response.status} ${text}`)

  return text ? JSON.parse(text) : null
}

const authAdmin = async (pathname, { method = 'GET', body } = {}) => {
  const response = await fetch(API_URL + '/auth/v1/admin/' + pathname, { method, headers: headers(), body: body ? JSON.stringify(body) : undefined })
  const text = await response.text()

  if (!response.ok) throw new Error(`auth ${method} ${pathname} → ${response.status} ${text}`)

  return text ? JSON.parse(text) : null
}

const rpc = (name, args) => rest('rpc/' + name, { method: 'POST', body: args })

/** supabase_admin may switch the guards off (replica mode): test setup (dating) and clean-up only. */
const psql = sql => execFileSync('docker', ['exec', '-i', DB_CONTAINER, 'psql', '-U', 'supabase_admin', '-d', 'postgres', '-qAt', '-v', 'ON_ERROR_STOP=1'], { input: sql, encoding: 'utf8', stdio: ['pipe', 'pipe', 'ignore'] })

const asReplica = sql => psql(`begin; set local session_replication_role = replica; ${sql} commit;`)

const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Chicago', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date())
const shift = days => new Date(Date.parse(today + 'T12:00:00Z') + days * 86400_000).toISOString().slice(0, 10)

/** Same arithmetic as forgeCraneRules.addMonths / the database. */
const addMonths = (iso, months) => {
  const [y, m, d] = iso.split('-').map(Number)
  const target = new Date(Date.UTC(y, m - 1 + months, 1))
  const last = new Date(Date.UTC(target.getUTCFullYear(), target.getUTCMonth() + 1, 0)).getUTCDate()

  target.setUTCDate(Math.min(d, last))

  return target.toISOString().slice(0, 10)
}

/** A last-inspected date whose 12-month due date is `dueOn` (the month end clamps, so search a few days). */
const lastFor = dueOn => {
  for (let back = 0; back < 5; back += 1) {
    const candidate = addMonths(new Date(Date.parse(dueOn + 'T12:00:00Z') - back * 86400_000).toISOString().slice(0, 10), -12)

    if (addMonths(candidate, 12) === dueOn) return candidate
  }

  throw new Error('No inspection date gives ' + dueOn)
}

const cron = async (secret = SECRET) => {
  const response = await fetch(BASE + '/api/cranes/cron', { method: 'GET', headers: { Authorization: 'Bearer ' + secret } })

  return { status: response.status, body: await response.json().catch(() => null) }
}

const noticeLog = async subject => rest(`forge_crane_notice_log?subject_id=eq.${subject.id}&select=subject_kind,kind,due_on&order=sent_at`)

const events = async subject => rest(`forge_notification_events?source_module=eq.cranes&resource_id=eq.${subject.id}&select=id,event_type,title,body,payload&order=created_at`)

const state = { subjects: [], overrides: [] }

const main = async () => {
  let passed = 0
  const ok = label => {
    passed += 1
    console.log('ok - ' + label)
  }

  const startedAt = new Date().toISOString()
  const settings = (await rest(`forge_crane_settings?organization_id=eq.${ORG}&select=*`))[0]

  // The subjects below are dated for 12-month periods and any reminder window from 13 to 120 days.
  assert.ok(!settings || (settings.periodic_months === 12 && settings.rigging_inspection_months === 12 && settings.expiry_notice_days >= 13), 'expects 12-month inspection periods')

  const permissions = await rest('forge_permission_registry?permission_key=in.(cranes.manage,cranes.qualify)&select=id,permission_key')

  // Company-wide holders (by role) are told about everything; admin is one of them.
  const wideRoles = await rest(`forge_tenant_role_permissions?permission_id=in.(${permissions.map(row => row.id).join(',')})&allowed=eq.true&scope=eq.organization&select=role_id`)
  const roleUsers = wideRoles.length ? await rest(`forge_tenant_user_roles?organization_id=eq.${ORG}&role_id=in.(${[...new Set(wideRoles.map(row => row.role_id))].join(',')})&select=user_id`) : []
  const members = await rest(`organization_memberships?organization_id=eq.${ORG}&is_active=eq.true&select=user_id`)
  const WIDE = [...new Set(roleUsers.map(row => row.user_id))].filter(userId => members.some(row => row.user_id === userId) && userId !== USER)

  assert.ok(WIDE.includes(ADMIN), 'admin manages cranes company-wide')

  try {
    const unauthorized = await cron('wrong-secret')

    assert.equal(unauthorized.status, 401, 'a wrong secret is refused')
    ok('the cron refuses a wrong secret')

    for (const permission of permissions) {
      const existing = await rest(`forge_user_permission_overrides?organization_id=eq.${ORG}&user_id=eq.${USER}&permission_id=eq.${permission.id}&select=user_id`)

      if (existing.length) continue
      await rest('forge_user_permission_overrides', { method: 'POST', body: { organization_id: ORG, user_id: USER, permission_id: permission.id, override_state: 'allow', scope: 'location' } })
      state.overrides.push(permission.id)
    }

    const [location] = await rest('locations', { method: 'POST', body: { organization_id: ORG, name: `${TAG} Annex`, code: `S20${RUN.slice(-4)}`, is_active: true } })

    state.location = location

    const created = await authAdmin('users', { method: 'POST', body: { email: `s20b-cron-${RUN}@forge2.local`, password: `Cron-${RUN}-pw!`, email_confirm: true } })

    state.ownUser = created.id || created.user?.id
    await rest('organization_memberships', { method: 'POST', body: { organization_id: ORG, user_id: state.ownUser, is_active: true } })

    // Cranes.
    const crane = async (label, locationId, dueOn, expect) => {
      const id = await rpc('forge_crane_create', {
        p_organization_id: ORG,
        p_actor_user_id: ADMIN,
        p_data: { name: `${TAG} ${label}`, location_id: locationId, crane_type: 'jib', rated_capacity_lb: 2000, periodic_inspected_on: dueOn ? lastFor(dueOn) : shift(-30) }
      })
      const subject = { id, label: `crane ${label}`, kind: 'crane_periodic', dueOn, expect }

      state.subjects.push(subject)

      return subject
    }

    const craneSoon = await crane('Soon', LOCATION, shift(10), 'expiring')
    const craneLate = await crane('Late', LOCATION, shift(-3), 'expired')
    const craneQuiet = await crane('Quiet', LOCATION, null, null)
    const craneAnnex = await crane('Annex', location.id, shift(5), 'expiring')

    // Rigging.
    const rigging = async (label, locationId, dueOn, expect) => {
      const [row] = await rest('forge_rigging_items', {
        method: 'POST',
        body: {
          organization_id: ORG,
          location_id: locationId,
          tag_number: `${TAG_PREFIX}-${label}`,
          item_type: 'web_sling',
          category: 'sling',
          wll_lb: 3200,
          last_inspected_on: dueOn ? lastFor(dueOn) : shift(-20),
          created_by: ADMIN
        }
      })
      const subject = { id: row.id, label: `rigging ${label}`, kind: 'rigging_inspection', dueOn, expect }

      state.subjects.push(subject)

      return subject
    }

    const riggingSoon = await rigging('SOON', LOCATION, shift(10), 'expiring')
    const riggingShared = await rigging('SHARED', null, shift(-3), 'expired')
    const riggingQuiet = await rigging('QUIET', LOCATION, null, null)

    // Qualifications.
    const people = await rest('forge_personnel', {
      method: 'POST',
      body: [
        { organization_id: ORG, first_name: 'Expiring', last_name: TAG, employment_status: 'active', location_id: LOCATION, auth_user_id: null },
        { organization_id: ORG, first_name: 'Annex', last_name: TAG, employment_status: 'active', location_id: location.id, auth_user_id: state.ownUser },
        { organization_id: ORG, first_name: 'Quiet', last_name: TAG, employment_status: 'active', location_id: LOCATION, auth_user_id: null },
        { organization_id: ORG, first_name: 'Suspended', last_name: TAG, employment_status: 'active', location_id: LOCATION, auth_user_id: null }
      ]
    })
    const byName = name => people.find(row => row.first_name === name)

    const qualify = async (name, expiresOn, expect, status = 'active') => {
      const id = await rpc('forge_crane_qualify', {
        p_organization_id: ORG,
        p_actor_user_id: ADMIN,
        p_personnel_id: byName(name).id,
        p_role: 'rigger',
        p_crane_types: null,
        p_basis: 'employer',
        p_certifying_body: null,
        p_certificate_number: null,
        p_issued_on: null,
        p_expires_on: null,
        p_evaluated_on: shift(-5),
        p_evaluator_name: 'Cron evaluator'
      })

      asReplica(
        `update public.forge_crane_qualifications set expires_on = '${expiresOn}'${status === 'suspended' ? ", status = 'suspended', suspended_at = now(), suspend_reason = 'test'" : ''} where id = '${id}';`
      )
      const subject = { id, label: `qualification ${name}`, kind: 'qualification', dueOn: expiresOn, expect, name: `${name} ${TAG}` }

      state.subjects.push(subject)

      return subject
    }

    const qualSoon = await qualify('Expiring', shift(10), 'expiring')
    const qualAnnex = await qualify('Annex', shift(-3), 'expired')
    const qualQuiet = await qualify('Quiet', shift(365), null)
    const qualSuspended = await qualify('Suspended', shift(8), null, 'suspended')

    const first = await cron()

    assert.equal(first.status, 200, 'cron runs: ' + JSON.stringify(first.body))
    const orgResult = first.body.results.find(row => row.organizationId === ORG)

    assert.ok(orgResult && !orgResult.error, 'org processed: ' + JSON.stringify(orgResult))
    ok('the cron runs for the company')

    const LINKS = { crane_periodic: id => `/cranes/${id}`, rigging_inspection: id => `/cranes/rigging/${id}`, qualification: id => `/cranes/crew/${id}` }

    const check = async (subject, { includes, excludes }) => {
      const log = await noticeLog(subject)

      assert.deepEqual(
        log.map(row => [row.subject_kind, row.kind, row.due_on]),
        [[subject.kind, subject.expect, subject.dueOn]],
        `${subject.label}: one ${subject.expect} notice for its due date`
      )

      const notices = (await events(subject)).filter(row => row.event_type === `${subject.kind}_${subject.expect}`)
      const recipients = notices.map(row => row.payload.recipient_user_id)

      for (const userId of includes) assert.ok(recipients.includes(userId), `${subject.label}: ${userId} is told`)
      for (const userId of excludes) assert.ok(!recipients.includes(userId), `${subject.label}: ${userId} is not told`)
      assert.equal(new Set(recipients).size, recipients.length, `${subject.label}: one notice per person`)
      assert.equal(recipients.length, includes.length, `${subject.label}: only the right people (${recipients.join(', ')})`)

      const deliveries = await rest(`forge_notification_deliveries?event_id=in.(${notices.map(row => row.id).join(',')})&select=channel,status,link_path`)

      assert.equal(deliveries.filter(row => row.channel === 'in_app' && row.status === 'sent').length, notices.length, `${subject.label}: in-app sent`)
      assert.equal(deliveries.filter(row => row.channel === 'email' && row.status === 'pending').length, notices.length, `${subject.label}: email pending`)
      assert.ok(
        deliveries.every(row => row.link_path === LINKS[subject.kind](subject.id)),
        `${subject.label}: links to the subject`
      )

      return notices
    }

    const soonNotices = await check(craneSoon, { includes: [...WIDE, USER], excludes: [state.ownUser] })

    assert.ok(soonNotices.every(row => row.title.startsWith('Crane periodic inspection due:') && row.title.includes(`${TAG} Soon`)), 'the title names the crane')
    const lateNotices = await check(craneLate, { includes: [...WIDE, USER], excludes: [] })

    assert.ok(lateNotices.every(row => row.title.startsWith('Crane periodic inspection overdue:')))
    ok('cranes: the managers at the location are told, due soon and overdue')

    await check(craneAnnex, { includes: [...WIDE], excludes: [USER, state.ownUser] })
    ok('a crane at another location: only managers whose scope covers it')

    await check(riggingSoon, { includes: [...WIDE, USER], excludes: [] })
    const sharedNotices = await check(riggingShared, { includes: [...WIDE], excludes: [USER] })

    assert.ok(sharedNotices.every(row => row.title.startsWith('Rigging inspection overdue:')))
    ok('rigging: managers at its location; shared gear only company-wide managers')

    const qualNotices = await check(qualSoon, { includes: [...WIDE, USER], excludes: [state.ownUser] })

    assert.ok(qualNotices.every(row => row.title === `Crane crew qualification expiring: ${qualSoon.name}`))
    const annexNotices = await check(qualAnnex, { includes: [...WIDE, state.ownUser], excludes: [USER] })

    assert.match(annexNotices.find(row => row.payload.recipient_user_id === state.ownUser).title, /Your rigger qualification expired/)
    ok('qualifications: qualifiers at the person’s location, and the person themself')

    for (const subject of [craneQuiet, riggingQuiet, qualQuiet, qualSuspended]) {
      assert.equal((await noticeLog(subject)).length, 0, `nothing for ${subject.label}`)
      assert.equal((await events(subject)).length, 0, `no notice for ${subject.label}`)
    }
    ok('nothing for subjects not yet due, or suspended')

    const countAll = async () => {
      let logs = 0
      let notices = 0

      for (const subject of state.subjects) {
        logs += (await noticeLog(subject)).length
        notices += (await events(subject)).length
      }

      return { logs, notices }
    }

    const before = await countAll()
    const second = await cron()

    assert.equal(second.status, 200)
    assert.deepEqual(await countAll(), before, 'a second run sends nothing new')
    ok('second run is deduped')

    // A new due date (for example after a renewal that is due again) is a new window.
    asReplica(`update public.forge_crane_qualifications set expires_on = '${shift(12)}' where id = '${qualSoon.id}';`)
    await cron()
    assert.deepEqual(
      (await noticeLog(qualSoon)).map(row => row.due_on),
      [shift(10), shift(12)],
      'a new expiry date gets a new reminder'
    )
    ok('a new due date is a new reminder window')
  } finally {
    for (const permissionId of state.overrides) {
      await rest(`forge_user_permission_overrides?organization_id=eq.${ORG}&user_id=eq.${USER}&permission_id=eq.${permissionId}`, { method: 'DELETE', prefer: 'return=minimal' }).catch(() => {})
    }

    asReplica(`
      create temp table s20c_people on commit drop as select id from public.forge_personnel where organization_id = '${ORG}' and last_name = '${TAG}';
      create temp table s20c_quals on commit drop as select id from public.forge_crane_qualifications where personnel_id in (select id from s20c_people);
      create temp table s20c_cranes on commit drop as select c.id, c.asset_id from public.forge_cranes c join public.forge_assets a on a.id = c.asset_id where a.organization_id = '${ORG}' and a.name like '${TAG} %';
      create temp table s20c_rigging on commit drop as select id from public.forge_rigging_items where organization_id = '${ORG}' and tag_number like '${TAG_PREFIX}-%';
      create temp table s20c_subjects on commit drop as select id from s20c_quals union select id from s20c_cranes union select id from s20c_rigging;
      -- Notices this run's cron calls made, for these subjects or anything else in the company that happened to be due.
      create temp table s20c_events on commit drop as
        select id from public.forge_notification_events
        where source_module = 'cranes' and (resource_id in (select id from s20c_subjects)
          or (organization_id = '${ORG}' and actor_user_id is null and created_at >= '${startedAt}' and event_type ~ '_(expiring|expired)$'));
      delete from public.forge_notification_deliveries where event_id in (select id from s20c_events);
      delete from public.forge_notification_events where id in (select id from s20c_events);
      delete from public.forge_crane_notice_log where subject_id in (select id from s20c_subjects) or (organization_id = '${ORG}' and sent_at >= '${startedAt}');
      delete from public.forge_crane_activity where crane_id in (select id from s20c_cranes) or rigging_item_id in (select id from s20c_rigging) or qualification_id in (select id from s20c_quals);
      delete from public.forge_rigging_inspections where rigging_item_id in (select id from s20c_rigging);
      delete from public.forge_rigging_items where id in (select id from s20c_rigging);
      delete from public.forge_crane_qualifications where id in (select id from s20c_quals);
      delete from public.forge_crane_inspections where crane_id in (select id from s20c_cranes);
      delete from public.forge_cranes where id in (select id from s20c_cranes);
      delete from public.forge_asset_status_history where asset_id in (select asset_id from s20c_cranes);
      delete from public.forge_asset_activity where asset_id in (select asset_id from s20c_cranes);
      delete from public.forge_assets where id in (select asset_id from s20c_cranes);
      delete from public.forge_personnel_employment_events where personnel_id in (select id from s20c_people);
      delete from public.forge_personnel where id in (select id from s20c_people);
      delete from public.locations where organization_id = '${ORG}' and name = '${TAG} Annex';
    `)

    if (state.ownUser) {
      await rest(`organization_memberships?organization_id=eq.${ORG}&user_id=eq.${state.ownUser}`, { method: 'DELETE', prefer: 'return=minimal' }).catch(() => {})
      await authAdmin('users/' + state.ownUser, { method: 'DELETE' }).catch(() => {})
    }
  }

  console.log(`\nport-s20 crane cron checks passed (${passed})`)
}

main().catch(error => {
  console.error(error)
  process.exit(1)
})
