/**
 * Every Sanitation notice, through the real server actions and a real database: who gets it, that each of them gets an
 * in-app and an email delivery (and a push when they have a phone on), and that its link is a page that exists and
 * works under BASEPATH=/v2. Also: a notice that fails leaves the record alone and a trace in the audit log.
 *
 * Only the sign-in is replaced (sanitationSession), and next/cache. Synthetic data in its own company, deleted at the
 * end. Sends nothing: email deliveries stay pending until then.
 *
 * Run: node --experimental-transform-types apps/web/tests/sanitation-notices-db.cjs
 * Needs NEXT_PUBLIC_SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY (read from apps/web/.env.local or .env if not set) and
 * SUPABASE_DB_CONTAINER when the database isn't the default local one.
 */
const fs = require('fs')
const path = require('path')
const assert = require('node:assert/strict')
const { execFileSync } = require('child_process')
const { register } = require('node:module')
const { pathToFileURL } = require('node:url')

for (const name of ['.env.local', '.env']) {
  const envPath = path.join(__dirname, '..', name)

  if (!fs.existsSync(envPath)) continue
  for (const line of fs.readFileSync(envPath, 'utf8').split(/\r?\n/)) {
    const match = line.match(/^([A-Z0-9_]+)=(.*)$/)

    if (match && !process.env[match[1]]) process.env[match[1]] = match[2].replace(/^"|"$/g, '')
  }
}

if (process.env.API_URL) process.env.NEXT_PUBLIC_SUPABASE_URL = process.env.API_URL
if (process.env.SERVICE_ROLE_KEY) process.env.SUPABASE_SERVICE_ROLE_KEY = process.env.SERVICE_ROLE_KEY

const API_URL = process.env.NEXT_PUBLIC_SUPABASE_URL
const KEY = process.env.SUPABASE_SERVICE_ROLE_KEY
const CONTAINER = process.env.SUPABASE_DB_CONTAINER || 'supabase_db_forge-industrial-safety-2-0'
const SRC = path.join(__dirname, '../src')
const RUN = Date.now().toString(36)

// ---------------------------------------------------------------------------------------------------------------------
// The app's code, with the sign-in and the page cache replaced
// ---------------------------------------------------------------------------------------------------------------------

const stub = code => 'data:text/javascript,' + encodeURIComponent(code)

const stubs = {
  'next/cache': stub('export const revalidatePath = () => {}'),
  '@/lib/forgeSanitationServer': stub('export const sanitationSession = () => globalThis.sanitationTestSession()')
}

register(pathToFileURL(path.join(__dirname, 'support/ts-alias-hooks.mjs')).href)
register(stub(`const stubs = ${JSON.stringify(stubs)}
export const resolve = (specifier, context, next) => (stubs[specifier] ? { url: stubs[specifier], shortCircuit: true } : next(specifier, context))`))

const load = file => import(pathToFileURL(path.join(SRC, file)).href)

/** Requests to a table that should fail, to see what a broken notice does. */
let broken = null
const realFetch = globalThis.fetch

globalThis.fetch = async (input, init) => {
  const url = String(input?.url || input)

  if (broken && url.includes('/rest/v1/' + broken.table) && (init?.method || 'GET') === broken.method)
    return new Response(JSON.stringify({ message: 'broken for the test', code: 'XX000' }), { status: 400, headers: { 'content-type': 'application/json' } })

  return realFetch(input, init)
}

async function request(pathname, options = {}) {
  const response = await realFetch(API_URL + pathname, {
    method: options.method || 'GET',
    headers: { apikey: KEY, Authorization: 'Bearer ' + KEY, 'Content-Type': 'application/json', Prefer: 'return=representation' },
    body: options.body ? JSON.stringify(options.body) : undefined
  })
  const text = await response.text()
  const data = text ? JSON.parse(text) : null

  if (!response.ok) throw new Error(`${options.method || 'GET'} ${pathname.split('?')[0]}: ${data?.message || data?.msg || response.status}`)

  return data
}

const insert = (table, body) => request('/rest/v1/' + table, { method: 'POST', body })
const select = (table, query) => request(`/rest/v1/${table}?${query}`)
const psql = sql =>
  execFileSync('docker', ['exec', '-i', CONTAINER, 'psql', '-U', 'postgres', '-d', 'postgres', '-qAt', '-v', 'ON_ERROR_STOP=1'], { input: sql, stdio: ['pipe', 'pipe', 'pipe'] }).toString().trim()

let passed = 0
const failed = []

const check = async (label, work) => {
  try {
    await work()
    passed++
    console.log('  ok - ' + label)
  } catch (error) {
    failed.push(label)
    console.log('  FAIL - ' + label + '\n    ' + String(error.stack || error).slice(0, 1500))
  }
}

async function main() {
  if (!API_URL || !KEY) throw new Error('Set NEXT_PUBLIC_SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY (or apps/web/.env.local).')
  if (!['127.0.0.1', 'localhost'].includes(new URL(API_URL).hostname)) throw new Error('This test writes data: point it at a local database.')

  const people = {}
  let org = null

  try {
    // -----------------------------------------------------------------------------------------------------------------
    // A company with two plants
    // -----------------------------------------------------------------------------------------------------------------

    for (const who of ['reporter', 'siteManager', 'companyManager', 'grantedManager', 'otherSiteManager', 'formerManager']) {
      const user = await request('/auth/v1/admin/users', {
        method: 'POST',
        body: { email: `sannotice-${who.toLowerCase()}-${RUN}@example.test`, password: 'Local-only-' + RUN, email_confirm: true, user_metadata: { name: who } }
      })

      people[who] = user.id
    }

    ;[org] = await insert('organizations', { name: 'Sanitation notices ' + RUN, slug: 'sanitation-notices-' + RUN, status: 'active', created_by: people.companyManager })
    const [plant] = await insert('locations', { organization_id: org.id, name: 'Plant 1', code: 'P1' })
    const [otherPlant] = await insert('locations', { organization_id: org.id, name: 'Plant 2', code: 'P2' })
    const [feature] = await select('forge_feature_registry', 'feature_key=eq.grain_sanitation&select=id')

    await insert('forge_tenant_entitlement_overrides', { organization_id: org.id, feature_id: feature.id, enabled: true })

    // Creating the company already made its creator a member.
    await insert('organization_memberships', Object.entries(people).filter(([who]) => who !== 'companyManager').map(([who, user_id]) => ({ organization_id: org.id, user_id, role: 'member', is_active: who !== 'formerManager' })))

    const permissions = Object.fromEntries((await select('forge_permission_registry', 'permission_key=like.sanitation.*&select=id,permission_key')).map(row => [row.permission_key.split('.')[1], row.id]))

    const role = async (key, rights, scope, users) => {
      const [row] = await insert('forge_tenant_roles', { organization_id: org.id, role_key: `${key}-${RUN}`, name: key, is_active: true })

      await insert('forge_tenant_role_permissions', rights.map(right => ({ role_id: row.id, permission_id: permissions[right], allowed: true, scope })))
      await insert('forge_tenant_user_roles', users.map(user_id => ({ organization_id: org.id, user_id, role_id: row.id })))
    }

    const all = ['view', 'inspect', 'clean', 'verify', 'manage']

    await role('worker', ['view', 'inspect', 'clean'], 'location', [people.reporter, people.grantedManager])
    await role('site', all, 'location', [people.siteManager, people.otherSiteManager])
    await role('company', all, 'organization', [people.companyManager, people.formerManager])
    await insert('forge_user_permission_overrides', { organization_id: org.id, user_id: people.grantedManager, permission_id: permissions.manage, override_state: 'allow', scope: 'location' })
    await insert('forge_tenant_user_location_access', [
      { organization_id: org.id, user_id: people.reporter, location_id: plant.id },
      { organization_id: org.id, user_id: people.siteManager, location_id: plant.id },
      { organization_id: org.id, user_id: people.grantedManager, location_id: plant.id },
      { organization_id: org.id, user_id: people.otherSiteManager, location_id: otherPlant.id }
    ])
    const [worker] = await insert('forge_personnel', {
      organization_id: org.id, location_id: plant.id, first_name: 'Rae', last_name: 'Porter', employee_number: 'R1', employment_status: 'active',
      auth_user_id: people.reporter, created_by: people.companyManager, updated_by: people.companyManager
    })

    // The company manager has a phone on, so the same notices are also pushed to it.
    await insert('forge_push_subscriptions', {
      organization_id: org.id, user_id: people.companyManager, endpoint: 'https://fcm.googleapis.com/fcm/send/sannotice-' + RUN, p256dh: 'B' + 'a'.repeat(86), auth: 'c'.repeat(22), server_key: 'B' + 'a'.repeat(86)
    })

    const { sanitationRights } = await load('lib/forgeSanitation.ts')
    const { getEffectiveTenantAccess } = await load('lib/forgeEffectiveAccess.ts')
    const { queueSanitationNotice } = await load('lib/forgeSanitationNotify.ts')
    const { SANITATION_NOTICES } = await load('lib/forgeSanitationRules.ts')
    const actions = await load('app/(back)/sanitation/actions.ts')

    /** Runs an action as someone; an error the page would show fails the test. */
    const as = async (who, work) => {
      const userId = people[who]

      globalThis.sanitationTestSession = async () => ({
        organizationId: org.id, userId, userName: who, organizationName: org.name,
        rights: await sanitationRights(org.id, userId, await getEffectiveTenantAccess({ organizationId: org.id, userId }))
      })
      const result = await work()

      assert.equal(result.error, undefined, result.error)

      return result
    }

    const MANAGERS = ['companyManager', 'grantedManager', 'siteManager']
    const seen = new Set()
    const nameOf = id => Object.keys(people).find(who => people[who] === id) || id

    /** One event about the record, delivered to exactly these people, with a link to a real page. */
    const delivered = async (eventType, resourceId, recipients, actor) => {
      const events = await select('forge_notification_events', `organization_id=eq.${org.id}&event_type=eq.${eventType}&resource_id=eq.${resourceId}&select=*,forge_notification_deliveries(*)`)

      assert.equal(events.length, 1, `${events.length} ${eventType} events`)
      const [event] = events

      assert.deepEqual([event.source_module, event.visibility, event.actor_user_id], ['sanitation', 'customer', people[actor]])
      const rows = event.forge_notification_deliveries

      assert.deepEqual(
        rows.map(row => `${nameOf(row.recipient_user_id)} ${row.channel} ${row.status}`).sort(),
        recipients.flatMap(who => [`${who} email pending`, `${who} in_app sent`, ...(who === 'companyManager' ? [`${who} push pending`] : [])]).sort()
      )

      for (const row of rows) {
        assert.equal(row.title, event.title)
        if (row.channel !== 'push') assert.equal(row.body, event.body)
        const [, section, id] = row.link_path.match(/^\/sanitation\/([a-z]+)\/([0-9a-f-]{36})$/) || []

        assert.ok(section && fs.existsSync(path.join(SRC, `app/(back)/sanitation/${section}/[id]/page.tsx`)), 'no page at ' + row.link_path)
        assert.equal((await select({ findings: 'forge_sanitation_findings', samples: 'forge_sanitation_samples', spills: 'forge_sanitation_spills', concerns: 'forge_sanitation_concerns', tasks: 'forge_sanitation_tasks', air: 'forge_sanitation_air_requests' }[section], `organization_id=eq.${org.id}&id=eq.${id}&select=id`)).length, 1, 'no record at ' + row.link_path)
      }

      seen.add(eventType)

      return event
    }

    const here = { location_id: plant.id, area_id: '' }

    // -----------------------------------------------------------------------------------------------------------------
    console.log('To the managers of the plant: company-wide, at the plant, and by a personal grant')
    // -----------------------------------------------------------------------------------------------------------------

    await check('dust over the action level', async () => {
      const { id, exceeds, warning } = await as('reporter', () => actions.recordDust({ ...here, depth: '0.5', unit: 'in', is_priority: true, surface: 'Beam', photos: [] }))

      assert.equal(exceeds, true)
      assert.equal(warning, undefined)
      const event = await delivered('dust_alert', id, MANAGERS, 'reporter')

      assert.match(event.title, /^Dust over the action level/)
    })

    await check('a critical finding', async () => {
      const { id } = await as('reporter', () => actions.createFinding({ ...here, category: 'general', title: 'Metal in the scalper', description: 'Found on the magnet', severity: 'critical', regulation: '', stop_work: true, product_hold: true }))
      const event = await delivered('critical_finding', id, MANAGERS, 'reporter')

      assert.match(event.body, /Stop work/)
    })

    await check('a major finding tells nobody (it opens a corrective action)', async () => {
      const { id } = await as('reporter', () => actions.createFinding({ ...here, category: 'general', title: 'Torn boot', description: 'Leaking', severity: 'major', regulation: '', stop_work: false, product_hold: false }))

      assert.deepEqual(await select('forge_notification_events', `resource_id=eq.${id}&source_module=eq.sanitation&select=id`), [])
    })

    await check('a failed environmental sample', async () => {
      const { id } = await as('reporter', () => actions.collectSample({ ...here, zone_id: '', sample_point: 'Belt', sample_type: 'swab', test_name: 'Listeria spp.', laboratory: '', lot_batch: '', collected_at: '', notes: '' }))

      await as('reporter', () => actions.recordSampleResult(id, { outcome: 'failed', result: 'Detected', result_units: '', detection_limit: '', notes: '', severity: 'major', photos: [] }))
      await delivered('sample_failed', id, MANAGERS, 'reporter')
    })

    await check('a failed sample with a critical finding is one notice, not two', async () => {
      const { id } = await as('reporter', () => actions.collectSample({ ...here, zone_id: '', sample_point: 'Drain', sample_type: 'swab', test_name: 'Salmonella', laboratory: '', lot_batch: '', collected_at: '', notes: '' }))

      await as('reporter', () => actions.recordSampleResult(id, { outcome: 'failed', result: 'Detected', result_units: '', detection_limit: '', notes: '', severity: 'critical', photos: [] }))
      const [{ finding_id: finding }] = await select('forge_sanitation_samples', `id=eq.${id}&select=finding_id`)

      await delivered('critical_finding', finding, MANAGERS, 'reporter')
      assert.deepEqual(await select('forge_notification_events', `resource_id=eq.${id}&select=id`), [])
    })

    await check('a spill', async () => {
      const { id } = await as('reporter', () => actions.reportSpill({ ...here, asset_id: '', exact_location: 'Dock 2', product: 'Soybeans', estimated_quantity: '2 tons', cause: '', dust_hazard: true, photos: [] }))

      await delivered('spill_reported', id, MANAGERS, 'reporter')
    })

    let concern = null

    await check('a concern', async () => {
      concern = (await as('reporter', () => actions.reportConcern({ ...here, concern_type: 'drain', description: 'Standing water', photos: [] }))).id
      await delivered('concern_reported', concern, MANAGERS, 'reporter')
    })

    let air = null
    const ready = { equipment_status_confirmed: true, ignition_sources_addressed: true, other_ignition_controlled: true }

    await check('a compressed-air request', async () => {
      air = (await as('reporter', () => actions.requestAir({ ...here, area_description: 'Head house', reason: 'Dust on beams', planned_at: '', ...ready }))).id
      await delivered('air_requested', air, MANAGERS, 'reporter')
    })

    await check('not to the manager who reported it', async () => {
      const { id } = await as('siteManager', () => actions.reportSpill({ ...here, asset_id: '', exact_location: '', product: 'Corn', estimated_quantity: '', cause: '', photos: [] }))

      await delivered('spill_reported', id, ['companyManager', 'grantedManager'], 'siteManager')
    })

    // -----------------------------------------------------------------------------------------------------------------
    console.log('To the person it concerns')
    // -----------------------------------------------------------------------------------------------------------------

    await check('their concern was resolved', async () => {
      await as('siteManager', () => actions.moveConcern(concern, 'resolve', 'Drain cleared', ''))
      await delivered('concern_closed', concern, ['reporter'], 'siteManager')
    })

    await check('their compressed-air request was approved, and another denied', async () => {
      await as('siteManager', () => actions.moveAir(air, 'approve', { note: '', ...ready }))
      await delivered('air_approved', air, ['reporter'], 'siteManager')
      const { id } = await as('reporter', () => actions.requestAir({ ...here, area_description: 'Pit', reason: 'Dust', planned_at: '', ...ready }))

      await as('siteManager', () => actions.moveAir(id, 'deny', { note: 'Vacuum instead' }))
      await delivered('air_denied', id, ['reporter'], 'siteManager')
    })

    let task = null

    await check('a cleaning task was assigned to them', async () => {
      task = (await as('siteManager', () => actions.createTask({ ...here, schedule_id: '', title: 'Boot pit', procedure: 'Sweep', due_at: new Date().toISOString(), assigned_personnel_id: worker.id, verification_required: true, verification_method: 'visual' }))).id
      await delivered('task_assigned', task, ['reporter'], 'siteManager')
    })

    await check('a scheduled cleaning task came due', async () => {
      await as('siteManager', () => actions.saveSchedule(null, { ...here, title: 'Weekly sweep', procedure: 'Sweep', frequency: 'weekly', assigned_personnel_id: worker.id, chemical_ids: [], verification_required: true, verification_method: 'visual', next_due_at: '2026-01-05T06:00:00Z', status: 'active' }))
      await as('siteManager', () => actions.generateDueTasks())
      const [due] = await select('forge_sanitation_tasks', `organization_id=eq.${org.id}&schedule_id=not.is.null&select=id`)

      await delivered('task_assigned', due.id, ['reporter'], 'siteManager')
    })

    await check('their cleaning failed verification', async () => {
      await as('reporter', () => actions.startCleaning(task, false))
      await as('reporter', () => actions.completeCleaning(task, { chemicals_used: [], before_photos: [], after_photos: [], issues_found: '', notes: 'Done', signature: { kind: 'typed', name: 'Rae Porter' } }))
      await as('siteManager', () => actions.verifyCleaning(task, { method: 'visual', result: 'fail', atp_rlu: '', notes: 'Residue left', photos: [], signature: { kind: 'typed', name: 'Val Site' }, finding_severity: '' }))
      await delivered('reclean_required', task, ['reporter'], 'siteManager')
    })

    await check('every Sanitation notice was covered', () => assert.deepEqual([...seen].sort(), [...SANITATION_NOTICES].sort()))

    // -----------------------------------------------------------------------------------------------------------------
    console.log('Links and failures')
    // -----------------------------------------------------------------------------------------------------------------

    await check('the email opens the record under /v2', async () => {
      process.env.NEXT_PUBLIC_APP_URL = 'https://app.example.test/v2'
      process.env.NEXT_PUBLIC_FORGE_BASEPATH = '/v2'
      const { renderNotificationEmail } = await load('lib/forgeNotifications.ts')
      const [row] = await select('forge_notification_deliveries', `organization_id=eq.${org.id}&channel=eq.email&link_path=like./sanitation/findings/*&limit=1`)

      assert.ok(renderNotificationEmail(row).html.includes(`href="https://app.example.test/v2${row.link_path}"`))
    })

    const failures = id => select('forge_creator_audit_log', `organization_id=eq.${org.id}&action=eq.sanitation_notice.failed&entity_id=eq.${id}&select=entity_type,actor_user_id,after_value,reason`)

    for (const [label, fault] of [
      ['the event can’t be written', { table: 'forge_notification_events', method: 'POST' }],
      ['the deliveries can’t be written', { table: 'forge_notification_deliveries', method: 'POST' }],
      ['who manages sanitation can’t be read', { table: 'forge_tenant_role_permissions', method: 'GET' }]
    ]) {
      await check(`${label}: the record stays, the person is told, and the audit log says so`, async () => {
        const rights = await sanitationRights(org.id, people.reporter, await getEffectiveTenantAccess({ organizationId: org.id, userId: people.reporter }))

        globalThis.sanitationTestSession = async () => ({ organizationId: org.id, userId: people.reporter, userName: 'reporter', organizationName: org.name, rights })
        broken = fault
        const quiet = console.error
        const logged = []

        console.error = (...args) => logged.push(args.join(' '))
        const result = await actions.recordDust({ ...here, depth: '0.5', unit: 'in', is_priority: true, surface: 'Beam', photos: [] }).finally(() => {
          broken = null
          console.error = quiet
        })

        assert.equal(result.error, undefined)
        assert.equal(result.warning, 'The sanitation managers could not be notified. Tell them yourself.')
        assert.equal((await select('forge_sanitation_dust', `id=eq.${result.id}&select=exceeds`))[0].exceeds, true)
        assert.deepEqual(await select('forge_notification_events', `resource_id=eq.${result.id}&select=id`), [], 'an event nobody gets')
        const [trace, ...more] = await failures(result.id)

        assert.equal(more.length, 0)
        assert.deepEqual([trace.entity_type, trace.actor_user_id, trace.after_value], ['sanitation_dust', people.reporter, { notice: 'dust_alert' }])
        assert.match(trace.reason, /broken for the test/)
        assert.match(logged.join('\n'), /\[sanitation\] notice dust_alert/)
      })
    }

    await check('someone who has left the company gets nothing, and that is no failure', async () => {
      const id = concern

      assert.deepEqual(await queueSanitationNotice({ organizationId: org.id, eventType: 'concern_closed', resource: { type: 'sanitation_concern', id }, notice: { title: 't', body: '', link: '/sanitation/concerns/' + id }, recipients: [people.formerManager], actorUserId: null }), { ok: true, sent: 0 })
      assert.deepEqual(await failures(id), [])
    })
  } finally {
    broken = null

    // The workflow guards protect finished records, so this company goes with the triggers off, table by table.
    if (org)
      psql(`do $$ declare t record; begin
        set local session_replication_role = replica;
        delete from public.forge_tenant_role_permissions where role_id in (select id from public.forge_tenant_roles where organization_id = '${org.id}');
        for t in select c.table_name from information_schema.columns c join information_schema.tables i using (table_schema, table_name)
          where c.table_schema = 'public' and c.column_name = 'organization_id' and i.table_type = 'BASE TABLE' loop
          execute format('delete from public.%I where organization_id = %L', t.table_name, '${org.id}');
        end loop;
        delete from public.organizations where id = '${org.id}';
      end $$;`)
    for (const id of Object.values(people)) await request('/auth/v1/admin/users/' + id, { method: 'DELETE' }).catch(error => console.log('  not cleaned up: ' + error.message))
  }

  console.log(`\n${passed} passed, ${failed.length} failed`)
  if (failed.length) process.exitCode = 1
}

main().catch(error => {
  console.error(error)
  process.exitCode = 1
})
