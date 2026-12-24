/**
 * A real company's size against the real server functions. Seeds a fresh organization with more people, incidents,
 * training assignments and documents than one PostgREST request returns (max_rows = 1000), then calls the server
 * code the pages use and checks that every row comes back, with no "URI too long" from a long .in() list:
 * - getScopedPersonnel (personnel list), getScopedIncidents (incident list), getTrainingOverview (training),
 *   getTrainingPageData and getTrainingCompletionPage (the Training page, which pages completions in the database),
 *   getTrainingDashboardCounts (the dashboard, which counts training in the database),
 *   loadLibraryDocuments (document library);
 * - database function results, which the row cap applies to as well: trainingGapsFromDb (chemical training gaps),
 *   rackStandingFromDb (warehouse rack standing, one row per rack) and tier2FromDb (the Tier II report);
 * - pickers that used to stop at a fixed number: sdsDocumentChoices (SDS from a document) and the cranes
 *   recentIncidents (incidents to link);
 * - getDashboardData: its panels swallow errors and come back null, so each one is checked for a value and a count.
 * - getLotoDashboardCounts (the dashboard, which counts LOTO procedures and open lockouts in the database);
 * - the JSA briefing and corrective action lists (listBriefings, listJsaCorrectiveActions), which used to put every JSA
 *   id in the URL, at each record scope.
 * Synthetic data only. The organization is deleted at the end (its rows cascade).
 *
 * Run: node --experimental-strip-types apps/web/tests/scale-db.cjs
 * Needs NEXT_PUBLIC_SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY (read from apps/web/.env.local or .env if not set),
 * and the database container (SUPABASE_DB_CONTAINER) for seeding JSA briefings.
 */
const { execFileSync } = require('child_process')
const fs = require('fs')
const path = require('path')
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

process.env.NEXT_PUBLIC_SUPABASE_URL ||= process.env.API_URL
process.env.SUPABASE_SERVICE_ROLE_KEY ||= process.env.SERVICE_ROLE_KEY

const API_URL = process.env.NEXT_PUBLIC_SUPABASE_URL
const SERVICE_ROLE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY
const ADMIN = '20000000-0000-4000-8000-000000000001'
const RUN = Date.now().toString().slice(-7)

// Sizes: each one passes the 1,000-row cap; 1,200 people make 8 slices of ids; 7 assignments per person put
// 1,050 rows in one slice of 150 people, so a slice has to be paged too.
const PEOPLE = 1200
const INCIDENTS = 1100
const COURSES = 7
const DOCUMENTS = 1100
const COMPLETIONS_EACH = 2
const RACKS = 1100
const JSAS = 1200
const JSA_ACTIONS = 700
const LOTO_ASSETS = 1200

const DB_CONTAINER = process.env.SUPABASE_DB_CONTAINER || 'supabase_db_forge-industrial-safety-2-0'
const SCHEMA = process.env.FORGE_STACK === 'aurora' ? 'forge2' : 'public'

const psql = sql => execFileSync('docker', ['exec', '-i', DB_CONTAINER, 'psql', '-X', '-U', 'postgres', '-d', 'postgres', '-qAt', '-v', 'ON_ERROR_STOP=1'], { input: sql, encoding: 'utf8' })

register(pathToFileURL(path.join(__dirname, 'support/ts-alias-hooks.mjs')).href)

const lib = name => import(pathToFileURL(path.join(__dirname, '../src/lib', name + '.ts')).href)

async function request(pathname, options = {}) {
  const response = await fetch(API_URL + pathname, {
    method: options.method || 'GET',
    headers: { apikey: SERVICE_ROLE_KEY, Authorization: 'Bearer ' + SERVICE_ROLE_KEY, 'Content-Type': 'application/json', Prefer: options.prefer || 'return=representation' },
    body: options.body ? JSON.stringify(options.body) : undefined
  })
  const text = await response.text()
  const data = text ? JSON.parse(text) : null

  if (!response.ok) throw new Error(`${options.method || 'GET'} ${pathname.split('?')[0]}: ${(data && data.message) || response.status}`)

  return data
}

/** Inserts rows 500 at a time and returns them (ids included) in insert order. */
async function insertMany(table, rows) {
  const out = []

  for (let index = 0; index < rows.length; index += 500) out.push(...(await request('/rest/v1/' + table + '?select=id', { method: 'POST', body: rows.slice(index, index + 500) })))

  return out
}

function assert(condition, message) {
  if (!condition) throw new Error('FAIL: ' + message)
  console.log('  ok - ' + message)
}

const pad = (n, width = 5) => String(n).padStart(width, '0')

/** An organization-wide grant for each key, shaped like getEffectiveTenantAccess's rows. */
const grants = keys =>
  keys.map(permissionKey => ({
    permissionId: permissionKey,
    permissionKey,
    name: permissionKey,
    group: permissionKey.split('.')[0],
    featureKey: null,
    allowed: true,
    scope: 'organization',
    source: 'role',
    assignedRoles: [],
    overrideState: 'inherit'
  }))

/**
 * The JSA lists with more JSAs than fit in a URL. The briefings and the open corrective actions belong to a few JSAs
 * spread through the list, and newer closed actions fill the list's limit, so a cut-off anywhere loses some.
 */
async function checkJsaLists(ORG, locationId, personId) {
  const { BRIEFING_LIST_LIMIT, listBriefings, listJsaCorrectiveActions } = await lib('forgeJsaBriefings')
  const [other] = await request('/rest/v1/locations', { method: 'POST', body: { organization_id: ORG, name: 'Second plant', code: 'SECOND' } })

  // Every fourth JSA is at the main plant and made by someone else; the rest are at the second plant. The first is ADMIN's.
  const jsas = await insertMany(
    'forge_jsas',
    Array.from({ length: JSAS }, (_, i) => ({ organization_id: ORG, jsa_number: `SC-JSA-${pad(i)}`, title: 'Scale JSA ' + i, location_id: i % 4 ? other.id : locationId, created_by: i ? null : ADMIN }))
  )
  const picked = [0, 1, 400, 401, 1100, JSAS - 1].map(i => jsas[i].id)
  const atMain = [0, 400, 1100].length

  // A briefing needs an approved, active JSA, so these are seeded with the lifecycle rules off.
  psql(`begin; set local forge.jsa_lifecycle_bypass = 'on';
    insert into ${SCHEMA}.forge_jsa_executions (organization_id, jsa_id, execution_number, status) values
    ${picked.map((id, i) => `('${ORG}', '${id}', 'SC-EX-${i}', 'planned')`).join(',')}; commit;`)

  const actions = await insertMany(
    'forge_corrective_actions',
    Array.from({ length: JSA_ACTIONS }, (_, i) => ({ organization_id: ORG, action_number: `SC-CA-${pad(i)}`, title: 'Scale action ' + i, status: i < picked.length ? 'open' : 'closed' }))
  )

  await insertMany(
    'forge_jsa_corrective_action_links',
    actions.map((action, i) => ({
      organization_id: ORG,
      jsa_id: i < picked.length ? picked[i] : jsas[i].id,
      corrective_action_id: action.id,
      created_at: i < picked.length ? '2025-01-01T00:00:00Z' : '2026-01-01T00:00:00Z'
    }))
  )

  for (const [scope, expected] of [['organization', picked.length], ['location', atMain], ['own', 1]]) {
    const actor = { organizationId: ORG, userId: ADMIN, email: null, permissions: new Map([['jsa_jha.view', scope]]) }
    const wanted = scope === 'organization' ? picked : scope === 'location' ? [picked[0], picked[2], picked[4]] : [picked[0]]
    const jsaIds = result => (result.rows || []).map(row => row.jsa_id).sort().join()
    const briefings = await listBriefings(actor, { status: 'open' })
    const open = await listJsaCorrectiveActions(actor, { open: true })

    assert(briefings.ok && jsaIds(briefings) === [...wanted].sort().join(), `JSA briefings with ${JSAS} JSAs, ${scope} scope: exactly the ${expected} in scope${briefings.ok ? '' : ' (' + briefings.error + ')'}`)
    assert(open.ok && jsaIds(open) === [...wanted].sort().join(), `open JSA corrective actions, ${scope} scope: exactly the ${expected} in scope, though older than ${JSA_ACTIONS - picked.length} closed ones`)
  }

  // mine=true: the caller's two old briefings (one they created, one they are on the crew of) behind more newer ones
  // than the list shows.
  const [me] = await request('/rest/v1/forge_personnel', { method: 'POST', body: { organization_id: ORG, first_name: 'Scale', last_name: 'Admin', employee_number: 'SC-ME', employment_status: 'active', created_by: ADMIN, updated_by: ADMIN } })

  psql(`begin; set local forge.jsa_lifecycle_bypass = 'on';
    insert into ${SCHEMA}.forge_jsa_executions (organization_id, jsa_id, execution_number, status, created_by, created_at) values
    ('${ORG}', '${jsas[1].id}', 'SC-MINE-CREATED', 'briefing', '${ADMIN}', '2025-01-01'),
    ('${ORG}', '${jsas[400].id}', 'SC-MINE-CREW', 'briefing', null, '2025-01-01');
    insert into ${SCHEMA}.forge_jsa_executions (organization_id, jsa_id, execution_number, status, created_at)
    select '${ORG}', '${jsas[400].id}', 'SC-OTHER-' || n, 'briefing', '2026-01-01' from generate_series(1, ${BRIEFING_LIST_LIMIT + 10}) n;
    insert into ${SCHEMA}.forge_jsa_execution_participants (organization_id, execution_id, personnel_id)
    select '${ORG}', id, p from ${SCHEMA}.forge_jsa_executions, unnest(array['${me.id}', '${personId}']::uuid[]) p
    where organization_id = '${ORG}' and execution_number = 'SC-MINE-CREW'; commit;`)

  const mineFor = async scope => {
    const result = await listBriefings({ organizationId: ORG, userId: ADMIN, email: null, permissions: new Map([['jsa_jha.view', scope]]) }, { status: 'briefing', mine: true })

    if (result.ok) assert(result.rows.every(row => !('my_place' in row)), 'my briefings return the same columns as the full list')

    return result.ok ? result.rows.map(row => row.execution_number).sort().join() : result.error
  }

  assert((await mineFor('organization')) === 'SC-MINE-CREATED', 'my briefings without a personnel record: only the one I created')
  await request(`/rest/v1/forge_personnel?id=eq.${me.id}`, { method: 'PATCH', body: { auth_user_id: ADMIN } })
  assert((await mineFor('organization')) === 'SC-MINE-CREATED,SC-MINE-CREW', `my briefings: the one I created and the one I am on, though older than ${BRIEFING_LIST_LIMIT + 10} others`)
  assert((await mineFor('location')) === 'SC-MINE-CREW', 'my briefings still leave out JSAs outside my locations')
}

/**
 * The dashboard counts LOTO procedures and open lockouts in the database: the same numbers as the lists give, at each
 * record scope.
 */
async function checkLotoCounts(ORG, mainPlant, today) {
  const { getLotoDashboardCounts, getScopedLockouts, getScopedLotoProcedures } = await lib('forgeLoto')
  const { lotoReviewOverdue, lotoReviewUnscheduled } = await lib('forgeLotoRules')
  const [division] = await request('/rest/v1/divisions', { method: 'POST', body: { organization_id: ORG, name: 'LOTO division', code: 'LOTO' } })

  await request('/rest/v1/forge_tenant_user_division_access', { method: 'POST', body: { organization_id: ORG, user_id: ADMIN, division_id: division.id } })

  const day = days => new Date(Date.parse(today) + days * 86400000).toISOString().slice(0, 10)

  // Every third machine is at the main plant, every fifth in the division, every seventh ADMIN's, every tenth retired.
  const assets = await insertMany(
    'forge_assets',
    Array.from({ length: LOTO_ASSETS }, (_, i) => ({
      organization_id: ORG,
      asset_number: `SC-LA-${pad(i)}`,
      name: 'Scale machine ' + i,
      location_id: i % 3 ? null : mainPlant,
      division_id: i % 5 ? null : division.id,
      custodian_user_id: i % 7 ? null : ADMIN,
      status: i % 10 ? 'active' : 'retired',
      retired_at: i % 10 ? null : today + 'T00:00:00Z'
    }))
  )

  // Review dates either side of today, and none; statuses in steps that fall across every group above.
  const statuses = ['approved', 'approved', 'review', 'draft', 'approved', 'review', 'retired', 'approved']
  const dates = [day(-1), today, day(1), null, day(-400)]
  const procedures = await insertMany(
    'forge_loto_procedures',
    assets.map((asset, i) => ({ organization_id: ORG, asset_id: asset.id, procedure_number: `SC-LP-${pad(i)}`, title: 'Scale procedure ' + i, status: statuses[i % 8], next_review_date: dates[Math.floor(i / 8) % 5] }))
  )

  await insertMany(
    'forge_loto_applications',
    procedures.map((procedure, i) => ({ organization_id: ORG, procedure_id: procedure.id, asset_id: assets[i].id, status: ['in_progress', 'verified', 'completed', 'canceled'][Math.floor(i / 4) % 4] }))
  )

  const at = async (scope, userId = ADMIN) => {
    const input = { organizationId: ORG, userId, permission: { ...grants(['loto.view'])[0], scope } }
    const [counts, list, open] = await Promise.all([getLotoDashboardCounts({ ...input, today }), getScopedLotoProcedures(input), getScopedLockouts({ ...input, view: 'open' })])
    const expected = { pastReview: list.filter(row => lotoReviewOverdue(row, today)).length, noReviewDate: list.filter(lotoReviewUnscheduled).length, inReview: list.filter(row => row.status === 'review').length, openLockouts: open.length }

    assert(JSON.stringify(counts) === JSON.stringify(expected), `dashboard LOTO counts match the lists, ${scope} scope (${Object.values(counts).join(', ')})`)

    return counts
  }

  const all = await at('organization')

  assert(all.pastReview > 0 && all.inReview > 0 && all.openLockouts > 0, 'there are LOTO procedures and lockouts to count')

  for (const scope of ['location', 'division', 'own']) {
    const part = await at(scope)

    assert(['pastReview', 'inReview', 'openLockouts'].every(key => part[key] > 0 && part[key] < all[key]), `${scope} scope counts only part of the company`)
  }

  const nobody = '00000000-0000-4000-8000-000000000001'

  for (const scope of ['location', 'division', 'own']) assert(Object.values(await at(scope, nobody)).every(value => value === 0), `a viewer with nothing in ${scope} scope counts nothing`)

  return all
}

async function main() {
  if (!API_URL || !SERVICE_ROLE_KEY) throw new Error('Set NEXT_PUBLIC_SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY (or apps/web/.env.local).')

  console.log('Scale checks: a company past the 1,000-row cap')

  const [org] = await request('/rest/v1/organizations', { method: 'POST', body: { name: 'Scale Check ' + RUN, slug: 'scale-check-' + RUN, status: 'active', created_by: ADMIN } })
  const ORG = org.id

  try {
    // The dashboard's day, not UTC's: they differ every evening in US time zones.
    const { trainingTodayIso } = await lib('forgeTrainingLms')
    const today = trainingTodayIso()
    const year = today.slice(0, 4)
    const [location] = await request('/rest/v1/locations', { method: 'POST', body: { organization_id: ORG, name: 'Main plant', code: 'MAIN' } })

    console.log(`  seeding ${PEOPLE} people, ${INCIDENTS} incidents, ${PEOPLE * COURSES} assignments, ${DOCUMENTS} documents, ${RACKS} racks ...`)

    const people = await insertMany(
      'forge_personnel',
      Array.from({ length: PEOPLE }, (_, i) => ({
        organization_id: ORG,
        location_id: location.id,
        first_name: 'Person',
        last_name: 'Scale ' + pad(i),
        employee_number: 'S' + pad(i),
        employment_status: 'active',
        created_by: ADMIN,
        updated_by: ADMIN
      }))
    )

    // Injuries this year, each awaiting review: the dashboard counts them and checks every one for an OSHA decision.
    await insertMany(
      'forge_incidents',
      Array.from({ length: INCIDENTS }, (_, i) => ({
        organization_id: ORG,
        location_id: location.id,
        incident_number: `SC-${RUN}-${pad(i)}`,
        occurred_at: `${year}-01-01T00:00:00Z`,
        summary: 'Scale incident ' + i,
        status: 'submitted',
        incident_type: 'injury',
        involves_injury: true,
        reported_by_user_id: ADMIN
      }))
    )

    const courses = await insertMany(
      'forge_training_courses',
      Array.from({ length: COURSES }, (_, i) => ({ organization_id: ORG, title: `Scale course ${i}`, created_by: ADMIN, updated_by: ADMIN }))
    )

    // Every assignment is overdue, so the dashboard's overdue count must equal all of them.
    await insertMany(
      'forge_training_assignments',
      people.flatMap(person => courses.map(course => ({ organization_id: ORG, course_id: course.id, personnel_id: person.id, status: 'assigned', due_date: '2020-01-01', assigned_by: ADMIN })))
    )

    // Two completions each, on the second and third courses (the first stays a chemical training gap). Many share a
    // time, so paging has to break ties the same way every time.
    await insertMany(
      'forge_training_completions',
      people.flatMap((person, i) =>
        Array.from({ length: COMPLETIONS_EACH }, (_, n) => ({
          organization_id: ORG,
          course_id: courses[n + 1].id,
          personnel_id: person.id,
          completed_at: `${Number(year) - 1}-0${1 + (i % 9)}-15T12:00:00Z`,
          result: n ? 'passed' : 'completed',
          approval_status: 'approved',
          notes: 'Scale note ' + 'x'.repeat(200)
        }))
      )
    )

    // A chemical in use at the plant that needs the first course: every person lacks it, one gap each.
    const rpc = (name, body) => request('/rest/v1/rpc/' + name, { method: 'POST', body })
    const chemicalId = await rpc('forge_chemical_save', {
      p_organization_id: ORG,
      p_actor_user_id: ADMIN,
      p_chemical_id: null,
      p_data: { product_name: 'Scale solvent', required_course_ids: [courses[0].id] },
      p_components: []
    })

    await rpc('forge_chemical_add_sds', { p_organization_id: ORG, p_actor_user_id: ADMIN, p_chemical_id: chemicalId, p_data: { revision_date: '2025-01-01', url: 'https://example.com/sds.pdf' } })
    await rpc('forge_chemical_review', {
      p_organization_id: ORG,
      p_actor_user_id: ADMIN,
      p_chemical_id: chemicalId,
      p_decision: 'approve',
      p_note: null,
      p_conditions: null,
      p_allowed_location_ids: []
    })
    await rpc('forge_chemical_container_save', {
      p_organization_id: ORG,
      p_actor_user_id: ADMIN,
      p_container_id: null,
      p_data: { chemical_id: chemicalId, location_id: location.id, area: 'Tank farm', size: 1, unit: 'gal' }
    })

    // Racks go through their save function (direct writes are refused), ten at a time.
    for (let index = 0; index < RACKS; index += 10) {
      await Promise.all(
        Array.from({ length: Math.min(10, RACKS - index) }, (_, i) =>
          rpc('forge_warehouse_rack_save', { p_organization_id: ORG, p_actor_user_id: ADMIN, p_rack_id: null, p_data: { location_id: location.id, label: `Scale rack ${pad(index + i)}` } })
        )
      )
    }

    await insertMany(
      'forge_documents',
      Array.from({ length: DOCUMENTS }, (_, i) => ({ organization_id: ORG, document_number: `SC-${pad(i)}`, name: `Scale document ${pad(i)}`, created_by: ADMIN, updated_by: ADMIN }))
    )

    const [{ getScopedPersonnel }, { getScopedIncidents }, { getTrainingOverview, getTrainingPageData, getTrainingCompletionPage, getTrainingDashboardCounts, COMPLETIONS_PAGE_SIZE }, { loadLibraryDocuments }, { getDashboardData }, { trainingGapsFromDb, tier2FromDb, sdsDocumentChoices }, { rackStandingFromDb }, { recentIncidents }, { trainingRenewals }, { assignmentOverdue }] =
      await Promise.all([
      lib('forgePersonnel'),
      lib('forgeIncidents'),
      lib('forgeTraining'),
      lib('forgeDocumentLibraryServer'),
      lib('forgeDashboard'),
      lib('forgeChemicalAccess'),
      lib('forgeWarehouseAccess'),
      lib('forgeCraneAccess'),
      lib('forgeDashboardRules'),
      lib('forgeTrainingManageRules')
    ])
    const permission = grants(['x'])[0]
    const scope = { organizationId: ORG, userId: ADMIN, permission }

    const personnel = await getScopedPersonnel(scope)

    assert(personnel.length === PEOPLE && new Set(personnel.map(row => row.id)).size === PEOPLE, `personnel list returns all ${PEOPLE} people, once each`)
    assert(personnel.every((row, i) => i === 0 || personnel[i - 1].last_name <= row.last_name), 'personnel stay in name order across pages')

    const incidents = await getScopedIncidents(scope)

    assert(incidents.length === INCIDENTS && new Set(incidents.map(row => row.id)).size === INCIDENTS, `incident list returns all ${INCIDENTS} incidents, once each`)

    const training = await getTrainingOverview(scope)

    assert(training.assignments.length === PEOPLE * COURSES, `training returns all ${PEOPLE * COURSES} assignments (${PEOPLE} people in slices, each slice paged)`)
    assert(new Set(training.assignments.map(row => row.id)).size === PEOPLE * COURSES, 'no assignment repeats across slices or pages')
    assert(training.courses.length === COURSES, 'training returns the courses')

    // The Training page: the same records as the full list, but completions a page at a time.
    const resultLabels = { completed: 'Completed', passed: 'Met standard' }
    const COMPLETIONS = PEOPLE * COMPLETIONS_EACH
    const pageData = await getTrainingPageData({ ...scope, resultLabels })

    assert(pageData.assignments.length === PEOPLE * COURSES && new Set(pageData.assignments.map(row => row.id)).size === PEOPLE * COURSES, 'the Training page gets every assignment, once each')
    assert(pageData.courses.length === COURSES, 'the Training page gets the courses')
    assert(pageData.completions.rows.length === COMPLETIONS_PAGE_SIZE && pageData.completions.total === COMPLETIONS, `the Training page gets ${COMPLETIONS_PAGE_SIZE} completions and the count of all ${COMPLETIONS}`)

    const allPages = async (input = {}) => {
      const rows = []

      for (;;) {
        const next = await getTrainingCompletionPage({ ...scope, resultLabels, ...input, offset: rows.length })

        rows.push(...next.rows)
        if (!next.rows.length || rows.length >= next.total) return { rows, total: next.total }
      }
    }

    const paged = await allPages()
    const ids = rows => rows.map(row => row.id).sort().join()

    assert(training.completions.length === COMPLETIONS && ids(paged.rows) === ids(training.completions), 'paging through completions gives exactly the full list, once each')
    assert(paged.rows.every((row, i) => i === 0 || Date.parse(paged.rows[i - 1].completed_at) >= Date.parse(row.completed_at)), 'completions stay newest first across pages')

    const totalFor = async q => (await getTrainingCompletionPage({ ...scope, resultLabels, q })).total

    assert((await totalFor('  person SCALE 00007 ')) === COMPLETIONS_EACH, 'a completion search finds a person by full name')
    assert((await totalFor('scale course 1')) === PEOPLE, 'a completion search finds a course')
    assert((await totalFor('met stand')) === PEOPLE, 'a completion search finds a result by its label')
    assert((await totalFor('%')) === 0 && (await totalFor('_')) === 0, 'a completion search treats % and _ as plain text')

    const own = { ...scope, resultLabels, permission: { ...permission, scope: 'own' } }

    assert((await getTrainingCompletionPage(own)).total === 0 && (await getTrainingPageData(own)).assignments.length === 0, 'a viewer limited to their own records sees no one else')
    await request(`/rest/v1/forge_personnel?id=eq.${people[7].id}`, { method: 'PATCH', body: { auth_user_id: ADMIN } })

    const mine = await getTrainingPageData(own)

    assert(mine.completions.total === COMPLETIONS_EACH && mine.assignments.length === COURSES && mine.assignments.every(row => row.personnel_id === people[7].id), 'a viewer limited to their own records sees only those')

    await request(`/rest/v1/forge_personnel?id=eq.${people[0].id}`, { method: 'PATCH', body: { archived_at: new Date().toISOString() } })

    const without = await getTrainingPageData({ ...scope, resultLabels })

    assert(without.completions.total === COMPLETIONS - COMPLETIONS_EACH && without.assignments.length === (PEOPLE - 1) * COURSES, 'the Training page leaves out archived people')
    await request(`/rest/v1/forge_personnel?id=eq.${people[0].id}`, { method: 'PATCH', body: { archived_at: null } })
    await request(`/rest/v1/forge_personnel?id=eq.${people[7].id}`, { method: 'PATCH', body: { auth_user_id: null } })

    // The dashboard counts training in the database: the same numbers as the rules applied to the full list. Adds
    // certifications that are expiring, expired, replaced by a newer record, tied, not approved and not passed.
    const dayFrom = days => new Date(Date.parse(today) + days * 86400000).toISOString().slice(0, 10)
    const extra = [
      [0, -10, 5], [1, -10, 30], [2, -10, 31], [3, -10, 0], [4, -10, -1],
      [5, -400, -35], [5, -20, 300],
      [6, -400, 300], [6, -20, -2],
      [7, -20, 10], [7, -20, 200],
      [8, -20, 10, { approval_status: 'pending' }], [9, -20, 10, { result: 'failed' }],
      [10, -182, null], [11, -183, null], [12, -365, null], [13, -366, null]
    ]

    await insertMany(
      'forge_training_completions',
      extra.map(([person, completed, expires, more]) => ({
        organization_id: ORG,
        course_id: courses[4].id,
        personnel_id: people[person].id,
        completed_at: dayFrom(completed) + 'T00:00:00Z',
        expires_at: expires === null ? null : dayFrom(expires),
        result: 'passed',
        approval_status: 'approved',
        ...more
      }))
    )

    const dates = { today, renewBy: dayFrom(30), since: [dayFrom(-182), dayFrom(-365)] }

    const expectedCounts = async input => {
      const full = await getTrainingOverview(input)

      return {
        overdue: full.assignments.filter(row => assignmentOverdue(row, today)).length,
        ...trainingRenewals(full.completions, today, 30),
        completed: dates.since.map(from => full.completions.filter(row => row.completed_at.slice(0, 10) >= from && row.completed_at.slice(0, 10) <= today).length)
      }
    }

    const sameCounts = async (input, message) => {
      const [actual, expected] = [await getTrainingDashboardCounts({ ...input, ...dates }), await expectedCounts(input)]
      const list = value => JSON.stringify([value.overdue, value.expiring, value.expired, value.completed])

      assert(list(actual) === list(expected), `${message} (${list(actual)})`)

      return actual
    }

    const everyone = await sameCounts(scope, 'dashboard training counts match the full list')

    assert(everyone.expiring >= 3 && everyone.expired >= 2, 'expiring and expired certifications are both counted')
    await request(`/rest/v1/forge_personnel?id=eq.${people[0].id}`, { method: 'PATCH', body: { archived_at: new Date().toISOString() } })
    assert((await sameCounts(scope, 'dashboard training counts leave out archived people')).expiring === everyone.expiring - 1, "an archived person's certification is no longer counted")
    await request(`/rest/v1/forge_personnel?id=eq.${people[0].id}`, { method: 'PATCH', body: { archived_at: null } })

    const ownScope = { ...scope, permission: { ...permission, scope: 'own' } }

    assert((await sameCounts(ownScope, 'a viewer with no one in scope')).overdue === 0, 'a viewer with no one in scope counts nothing')
    await request(`/rest/v1/forge_personnel?id=eq.${people[6].id}`, { method: 'PATCH', body: { auth_user_id: ADMIN } })
    assert((await sameCounts(ownScope, 'a viewer limited to their own records')).expired === 1, 'a viewer limited to their own records counts only those')
    await request(`/rest/v1/forge_personnel?id=eq.${people[6].id}`, { method: 'PATCH', body: { auth_user_id: null } })

    const documents = await loadLibraryDocuments({
      user: { id: ADMIN },
      activeOrganization: { id: ORG },
      permission: { scope: 'organization' },
      access: { effective: grants(['documents.view', 'documents.manage']) }
    })

    assert(documents.length === DOCUMENTS && new Set(documents.map(row => row.id)).size === DOCUMENTS, `document library returns all ${DOCUMENTS} documents, once each`)
    assert(documents.every((row, i) => i === 0 || documents[i - 1].name <= row.name), 'documents stay in name order across pages')

    const gaps = (await trainingGapsFromDb(ORG)).filter(gap => gap.course_id === courses[0].id)

    assert(gaps.length === PEOPLE && new Set(gaps.map(gap => gap.personnel_id)).size === PEOPLE, `chemical training gaps return all ${PEOPLE} people lacking the course`)
    assert(gaps.every((gap, i) => i === 0 || gaps[i - 1].person_name <= gap.person_name), 'gaps stay in name order across pages')

    const standing = await rackStandingFromDb(ORG)

    assert(standing.size === RACKS, `warehouse rack standing returns all ${RACKS} racks`)

    const tier2 = await tier2FromDb(ORG, location.id, Number(year))

    assert(tier2.length === 1 && tier2[0].chemical_id === chemicalId, 'the Tier II report reads its function page by page (one chemical on site)')

    const sdsChoices = await sdsDocumentChoices(ORG)

    assert(sdsChoices.length === DOCUMENTS && new Set(sdsChoices.map(row => row.id)).size === DOCUMENTS, `the SDS document picker offers all ${DOCUMENTS} documents`)

    const incidentChoices = await recentIncidents(ORG)

    assert(incidentChoices.length === INCIDENTS && new Set(incidentChoices.map(row => row.id)).size === INCIDENTS, `the incident link picker offers all ${INCIDENTS} incidents (was cut at 200)`)

    // ADMIN's own locations, for the checks at location scope.
    await request('/rest/v1/forge_tenant_user_location_access', { method: 'POST', body: { organization_id: ORG, user_id: ADMIN, location_id: location.id } })
    const loto = await checkLotoCounts(ORG, location.id, today)

    const dashboard = await getDashboardData({
      organizationId: ORG,
      userId: ADMIN,
      access: { effective: grants(['incidents.view', 'training.view', 'osha.view', 'tasks.view', 'corrective_actions.view', 'inspections.view', 'observations.view', 'loto.view']) },
      modules: []
    })
    const attention = Object.fromEntries((dashboard.attention || []).map(item => [item.key, item.count]))

    assert(attention['incidents-review'] === INCIDENTS, `dashboard counts all ${INCIDENTS} incidents awaiting review`)
    assert(attention['training-overdue'] === PEOPLE * COURSES, `dashboard counts all ${PEOPLE * COURSES} overdue assignments`)
    assert(attention['osha-awaiting'] === INCIDENTS, `dashboard checks all ${INCIDENTS} injuries for an OSHA decision (a long id list, in slices)`)
    assert(attention['loto-review'] === loto.pastReview && attention['loto-no-review-date'] === loto.noReviewDate && attention['loto-review-queue'] === loto.inReview && attention['loto-open'] === loto.openLockouts, 'dashboard LOTO cards show those counts')
    assert(dashboard.incidentTrend && dashboard.incidentYears && dashboard.injuryHistory, 'dashboard incident panels load')
    assert(dashboard.taskScheduler && dashboard.safetyIndex, 'dashboard task and safety index panels load')

    await checkJsaLists(ORG, location.id, people[1].id)

    console.log('All scale checks passed.')
  } finally {
    // One cascading delete of the organization passes the statement timeout at this size: empty the big tables first.
    for (const table of ['forge_loto_applications', 'forge_loto_procedures', 'forge_assets', 'forge_jsa_corrective_action_links', 'forge_corrective_actions', 'forge_jsas', 'forge_training_completions', 'forge_training_assignments', 'forge_training_courses', 'forge_documents', 'forge_incidents', 'forge_personnel']) {
      await request(`/rest/v1/${table}?organization_id=eq.${ORG}`, { method: 'DELETE', prefer: 'return=minimal' }).catch(error => console.error('cleanup: ' + error.message))
    }
    await request(`/rest/v1/organizations?id=eq.${ORG}`, { method: 'DELETE', prefer: 'return=minimal' }).catch(error => console.error('cleanup: ' + error.message))
  }
}

main().catch(error => {
  console.error(error.message)
  process.exit(1)
})
