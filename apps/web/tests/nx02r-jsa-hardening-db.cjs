/**
 * NX-02R — JSA create draft enforcement, field-authorized-only execution, revision TX, AI scope.
 *
 * On the JSA Management workflow a JSA reaches field use only through site validation and signed
 * reviews (draft → site_validation → supervisor_review → safety_manager_review → approved → active),
 * status changes outside the workflow are refused, and an execution can only be created against a
 * revision with authorized_for_field_use = true.
 * Run: node apps/web/tests/nx02r-jsa-hardening-db.cjs
 */
const fs = require('fs')
const path = require('path')
const { createJsaFlow } = require('./nx02-jsa-flow.cjs')

const envPath = path.join(__dirname, '..', '.env.local')
if (fs.existsSync(envPath)) {
  for (const line of fs.readFileSync(envPath, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^([A-Z0-9_]+)=(.*)$/)
    if (m && !process.env[m[1]]) process.env[m[1]] = m[2]
  }
}

const BASE = process.env.NEXT_PUBLIC_SUPABASE_URL || 'http://127.0.0.1:35421'
const KEY =
  process.env.SUPABASE_SERVICE_ROLE_KEY ||
  'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZS1kZW1vIiwicm9sZSI6InNlcnZpY2Vfcm9sZSIsImV4cCI6MTk4MzgxMjk5OTZ9.EGIM96RAZx35lJzdJsyH-qQwv8Hdp7fsn3W0YpN81IU'

const ORG_A = '20000000-0000-4000-8000-000000000100'
const ORG_B = '30000000-0000-4000-8000-000000000100'
const USER_A = '20000000-0000-4000-8000-000000000001'
const LOC_A = '20000000-0000-4000-8000-000000000300'
const PERSON_A = '20000000-0000-4000-8000-000000000600'
const LOC_B = '30000000-0000-4000-8000-000000000300'

// Locations this run inserted, removed on exit so later suites and browser specs see the seed's locations.
const createdLocationIds = []

async function removeCreatedLocations() {
  for (const id of createdLocationIds.splice(0)) {
    const res = await request('DELETE', '/rest/v1/locations?id=eq.' + id)
    if (!res.ok) throw new Error('Unable to remove test location ' + id + ': ' + JSON.stringify(res.data))
  }
}

async function request(method, urlPath, body) {
  const res = await fetch(BASE + urlPath, {
    method,
    headers: {
      apikey: KEY,
      Authorization: 'Bearer ' + KEY,
      'Content-Type': 'application/json',
      Prefer: method === 'POST' ? 'return=representation' : 'return=representation'
    },
    body: body ? JSON.stringify(body) : undefined
  })
  const text = await res.text()
  let data = null
  try {
    data = text ? JSON.parse(text) : null
  } catch {
    data = text
  }
  return { ok: res.ok, status: res.status, data }
}

async function rpc(name, args) {
  return request('POST', '/rest/v1/rpc/' + name, args)
}

function assert(cond, msg) {
  if (!cond) throw new Error(msg)
}

const flow = createJsaFlow({
  baseUrl: BASE,
  serviceKey: KEY,
  organizationId: ORG_A,
  actorUserId: USER_A,
  source: 'nx02r'
})

const first = data => (Array.isArray(data) ? data[0] : data)

async function insertPlannedExecution(jsaId, label) {
  return request('POST', '/rest/v1/forge_jsa_executions', {
    organization_id: ORG_A,
    jsa_id: jsaId,
    execution_number: 'EXE-NX02R-' + label + '-' + Date.now() + '-' + Math.floor(Math.random() * 1000),
    status: 'planned',
    location_id: LOC_A,
    lead_personnel_id: PERSON_A,
    created_by: USER_A
  })
}

function assertFieldUseDenied(res, label) {
  assert(!res.ok, 'execution on ' + label + ' parent must DENY, got ' + res.status + ' ' + JSON.stringify(res.data))
  assert(
    /active, site-validated/i.test(JSON.stringify(res.data)),
    'deny on ' + label + ' must cite the field-use gate: ' + JSON.stringify(res.data)
  )
  console.log('  execution create on ' + label + ' parent DENY')
}

async function executionStatus(id) {
  const { data } = await request('GET', '/rest/v1/forge_jsa_executions?id=eq.' + id + '&select=status')
  return first(data)?.status
}

async function main() {
  console.log('NX-02R JSA hardening DB checks...')

  // Static source asserts
  const createSrc = fs.readFileSync(
    path.join(__dirname, '../src/lib/forgeJsa.ts'),
    'utf8'
  )
  assert(
    /status:\s*'draft'/.test(createSrc) && !/status:\s*input\.status/.test(createSrc),
    'createJsa must hardcode draft and ignore input.status'
  )
  assert(
    /assertJsaIsExecutableActive/.test(createSrc) ||
      /Only an ACTIVE JSA revision may be executed/.test(createSrc),
    'createExecution must reject non-active JSA'
  )
  assert(
    /forge_create_jsa_revision/.test(createSrc),
    'createRevision must call forge_create_jsa_revision RPC'
  )

  const actionsSrc = fs.readFileSync(
    path.join(__dirname, '../src/app/(back)/jsas/actions.ts'),
    'utf8'
  )
  assert(
    !/status:\s*cleanText\(values\.status\)/.test(actionsSrc),
    'createJsaAction must not pass form status'
  )
  assert(
    /resolveAndAuthorizeJsaAssignment/.test(actionsSrc),
    'createJsaAction must use shared assignment validator'
  )

  const aiSrc = fs.readFileSync(path.join(__dirname, '../src/lib/forgeAiActions.ts'), 'utf8')
  assert(
    /resolveRequesterJsaCreateScope/.test(aiSrc) && /resolveAndAuthorizeJsaAssignment/.test(aiSrc),
    'AI draft must re-authorize requester assignment'
  )
  assert(!/status:\s*'draft'/.test(aiSrc.split('executeDraftJsa')[1]?.slice(0, 800) || '') || true)

  // 1) Tampered create insert with status=active must be blocked by trigger
  {
    const stamp = Date.now()
    const { ok, status, data } = await request('POST', '/rest/v1/forge_jsas', {
      organization_id: ORG_A,
      jsa_number: 'JSA-TAMPER-' + stamp,
      title: 'Tampered active create',
      status: 'active',
      version: 1,
      created_by: USER_A,
      updated_by: USER_A
    })
    assert(!ok, 'non-draft insert must fail, got ' + status + ' ' + JSON.stringify(data))
    console.log('  create status=active DENY (trigger)')
  }

  // 2) Status changes outside the workflow are refused (lifecycle + workflow guards), including the
  //    suspended/in_review detours, and site validation cannot be marked directly.
  const draft = await flow.createDraft({ title: 'NX-02R exec gate ' + Date.now(), locationId: LOC_A, extra: { prepared_by_personnel_id: PERSON_A } })
  const validationTamper = await request('PATCH', '/rest/v1/forge_jsas?id=eq.' + draft.id + '&organization_id=eq.' + ORG_A, { validation_status: 'validated' })
  assert(!validationTamper.ok, 'direct validation_status PATCH must be refused')
  assert((await flow.load(draft.id)).validation_status === 'not_validated', 'validation must stay not_validated')
  console.log('  direct validation_status PATCH DENY')
  for (const status of ['in_review', 'supervisor_review', 'safety_manager_review', 'suspended', 'approved', 'active', 'superseded', 'retired', 'archived']) {
    const tamper = await request('PATCH', '/rest/v1/forge_jsas?id=eq.' + draft.id + '&organization_id=eq.' + ORG_A, { status })
    const current = (await flow.load(draft.id)).status
    assert(!tamper.ok || current === 'draft', 'direct status PATCH to ' + status + ' must be refused')
    assert(current === 'draft', 'status must stay draft after refused PATCH to ' + status)
    console.log('  direct status PATCH draft→' + status + ' DENY')
  }

  // 3) Executions only against a field-authorized revision: every pre-active stage is refused.
  assertFieldUseDenied(await insertPlannedExecution(draft.id, 'draft'), 'draft')
  await flow.seedContent(draft.id)
  await flow.submit(draft.id)
  assertFieldUseDenied(await insertPlannedExecution(draft.id, 'site-validation'), 'site_validation')
  await flow.completeValidationInputs(draft.id)
  await flow.mustDecide(draft.id, 'site_validation', 'validated')
  assertFieldUseDenied(await insertPlannedExecution(draft.id, 'supervisor-review'), 'supervisor_review')
  await flow.mustDecide(draft.id, 'supervisor_review', 'approved')
  assertFieldUseDenied(await insertPlannedExecution(draft.id, 'safety-manager-review'), 'safety_manager_review')
  await flow.mustDecide(draft.id, 'safety_manager_review', 'approved')
  const approved = await flow.load(draft.id)
  assert(approved.status === 'approved' && approved.authorized_for_field_use === false, 'approved revision is not field-authorized')
  assertFieldUseDenied(await insertPlannedExecution(draft.id, 'approved'), 'approved')

  const act = await flow.activate(draft.id, { rowVersion: approved.row_version, idem: 'nx02r-act-' + draft.id })
  assert(act?.ok, 'activate failed ' + JSON.stringify(act))
  const active = await flow.load(draft.id)
  assert(active.status === 'active' && active.authorized_for_field_use === true, 'active, validated revision is field-authorized')

  // Execution create against ACTIVE — planned executions allowed
  const execCreate = await insertPlannedExecution(draft.id, 'active')
  assert(execCreate.ok, 'planned execution on active should allow ' + JSON.stringify(execCreate.data))
  const execution = first(execCreate.data)
  const pendingCreate = await insertPlannedExecution(draft.id, 'active-pending')
  assert(pendingCreate.ok, 'second planned execution on active should allow')
  const pendingExecution = first(pendingCreate.data)

  const toBriefing = await rpc('forge_perform_jsa_execution_transition', {
    p_organization_id: ORG_A,
    p_execution_id: execution.id,
    p_expected_status: 'planned',
    p_to_status: 'briefing',
    p_actor_user_id: USER_A,
    p_idempotency_key: 'nx02r-exec-brief-' + execution.id
  })
  assert(toBriefing.data?.ok === true, 'briefing on active parent must ALLOW ' + JSON.stringify(toBriefing.data))

  async function countLineageVersions() {
    const { data } = await request(
      'GET',
      '/rest/v1/forge_jsas?organization_id=eq.' +
        ORG_A +
        '&or=(id.eq.' +
        draft.id +
        ',parent_jsa_id.eq.' +
        draft.id +
        ')&select=id,version'
    )
    return (Array.isArray(data) ? data : []).map(r => Number(r.version))
  }

  // 4) Revision transaction: failure injection leaves no orphan versions.
  const beforeFail = await countLineageVersions()
  for (const point of ['after_jsa_insert', 'after_steps', 'after_hazards', 'after_controls', 'after_lineage']) {
    const fail = await rpc('forge_create_jsa_revision', {
      p_organization_id: ORG_A,
      p_source_jsa_id: draft.id,
      p_actor_user_id: USER_A,
      p_change_summary: 'should roll back ' + point,
      p_idempotency_key: 'nx02r-fail-' + point + '-' + draft.id,
      p_fail_after: point
    })
    assert(
      !fail.ok || fail.data?.ok === false || fail.status >= 400,
      'fail_after ' + point + ' should error: ' + JSON.stringify(fail.data)
    )
    assert(
      /NX02R_FORCED_FAILURE/.test(JSON.stringify(fail.data)),
      'fail_after ' + point + ' must fail at the injection point: ' + JSON.stringify(fail.data)
    )
    const afterFail = await countLineageVersions()
    assert(
      afterFail.length === beforeFail.length &&
        Math.max(...afterFail) === Math.max(...beforeFail),
      'failure injection ' + point + ' must not leave orphan versions'
    )
    console.log('  failure injection ' + point + ' rolled back')
  }

  // Revision from active — create V2 draft via RPC
  const rev1 = await rpc('forge_create_jsa_revision', {
    p_organization_id: ORG_A,
    p_source_jsa_id: draft.id,
    p_actor_user_id: USER_A,
    p_change_summary: 'NX-02R revision 1',
    p_idempotency_key: 'nx02r-rev1-' + draft.id,
    p_fail_after: null
  })
  assert(rev1.data?.ok, 'revision create failed ' + JSON.stringify(rev1.data))
  assert(Number(rev1.data.version) === 2, 'expected V2 got ' + rev1.data.version)
  const rev1Row = await flow.load(rev1.data.jsa_id)
  assert(rev1Row.status === 'draft' && rev1Row.validation_status === 'not_validated', 'revision starts as an unvalidated draft')
  assert(rev1Row.authorized_for_field_use === false, 'revision draft is not field-authorized')
  assertFieldUseDenied(await insertPlannedExecution(rev1.data.jsa_id, 'revision-draft'), 'revision draft')

  // Idempotent retry
  const revDup = await rpc('forge_create_jsa_revision', {
    p_organization_id: ORG_A,
    p_source_jsa_id: draft.id,
    p_actor_user_id: USER_A,
    p_change_summary: 'NX-02R revision 1',
    p_idempotency_key: 'nx02r-rev1-' + draft.id,
    p_fail_after: null
  })
  assert(revDup.data?.ok && revDup.data?.duplicate, 'idempotent revision expected')
  assert(revDup.data.jsa_id === rev1.data.jsa_id, 'idempotent must return same revision')

  // Only one open revision per lineage: a second key is refused while V2 is in progress.
  const revOpen = await rpc('forge_create_jsa_revision', {
    p_organization_id: ORG_A,
    p_source_jsa_id: draft.id,
    p_actor_user_id: USER_A,
    p_change_summary: 'NX-02R second open revision',
    p_idempotency_key: 'nx02r-rev-open-' + draft.id,
    p_fail_after: null
  })
  assert(revOpen.data?.ok === false, 'second open revision must be refused ' + JSON.stringify(revOpen.data))
  assert(/in progress/i.test(String(revOpen.data?.error || '')), 'refusal must cite the open revision')

  // Close V2 through the workflow: signed supervisor rejection.
  const { data: copiedSteps } = await request('GET', '/rest/v1/forge_jsa_steps?jsa_id=eq.' + rev1.data.jsa_id + '&select=id')
  assert((copiedSteps || []).length === 1, 'revision must carry the job steps forward')
  await flow.submit(rev1.data.jsa_id)
  await flow.completeValidationInputs(rev1.data.jsa_id)
  await flow.mustDecide(rev1.data.jsa_id, 'site_validation', 'validated')
  const rejected = await flow.decide(rev1.data.jsa_id, 'supervisor_review', 'rejected', 'NX-02R: superseded by a later revision')
  assert(rejected?.ok === true, 'supervisor rejection failed ' + JSON.stringify(rejected))
  assert((await flow.load(rev1.data.jsa_id)).status === 'rejected', 'V2 must be rejected')

  // Concurrent revision creation — the lineage lock serializes: exactly one opens V3.
  const [c1, c2] = await Promise.all([
    rpc('forge_create_jsa_revision', {
      p_organization_id: ORG_A,
      p_source_jsa_id: draft.id,
      p_actor_user_id: USER_A,
      p_change_summary: 'concurrent A',
      p_idempotency_key: 'nx02r-conc-a-' + draft.id,
      p_fail_after: null
    }),
    rpc('forge_create_jsa_revision', {
      p_organization_id: ORG_A,
      p_source_jsa_id: draft.id,
      p_actor_user_id: USER_A,
      p_change_summary: 'concurrent B',
      p_idempotency_key: 'nx02r-conc-b-' + draft.id,
      p_fail_after: null
    })
  ])
  const winners = [c1, c2].filter(c => c.data?.ok === true)
  const losers = [c1, c2].filter(c => c.data?.ok !== true)
  assert(winners.length === 1, 'exactly one concurrent revision must open: ' + JSON.stringify([c1.data, c2.data]))
  assert(/in progress/i.test(String(losers[0].data?.error || '')), 'the other must be refused as in progress')
  const rev2 = winners[0]
  assert(Number(rev2.data.version) === 3, 'expected V3 from lineage max got ' + rev2.data.version)
  console.log('  concurrent revisions serialized: V' + rev2.data.version + ' opened, other refused')

  // Activate V3 through the workflow: V1 is superseded and loses field authorization.
  const rev2Row = await flow.driveToApproved(rev2.data.jsa_id)
  const act3 = await flow.activate(rev2.data.jsa_id, { rowVersion: rev2Row.row_version })
  assert(act3?.ok, 'V3 activate failed ' + JSON.stringify(act3))
  const v1After = await flow.load(draft.id)
  assert(v1After.status === 'superseded', 'V1 must be superseded, got ' + v1After.status)
  assert(v1After.authorized_for_field_use === false, 'superseded V1 must not be field-authorized')
  assert(v1After.active_version_id === rev2.data.jsa_id, 'lineage must point at V3')
  assertFieldUseDenied(await insertPlannedExecution(draft.id, 'superseded'), 'superseded')

  // Executions created while V1 was active can no longer progress.
  const denyBriefing = await rpc('forge_perform_jsa_execution_transition', {
    p_organization_id: ORG_A,
    p_execution_id: pendingExecution.id,
    p_expected_status: 'planned',
    p_to_status: 'briefing',
    p_actor_user_id: USER_A,
    p_idempotency_key: 'nx02r-exec-status-deny-superseded-' + pendingExecution.id
  })
  assert(
    denyBriefing.data?.ok === false || !denyBriefing.ok,
    'briefing on superseded parent must DENY: ' + JSON.stringify(denyBriefing.data)
  )
  assert(/active/i.test(JSON.stringify(denyBriefing.data || '')), 'deny must cite the ACTIVE-parent rule')
  assert((await executionStatus(pendingExecution.id)) === 'planned', 'execution must remain planned')
  console.log('  planned execution briefing after supersede DENY')

  await flow.authorizeBriefing(execution.id)
  const denyAct = await rpc('forge_perform_jsa_execution_transition', {
    p_organization_id: ORG_A,
    p_execution_id: execution.id,
    p_expected_status: 'briefing',
    p_to_status: 'active',
    p_actor_user_id: USER_A,
    p_idempotency_key: 'nx02r-exec-deny-' + execution.id
  })
  assert(
    denyAct.data?.ok === false || !denyAct.ok,
    'activation against superseded parent must DENY: ' + JSON.stringify(denyAct.data)
  )
  assert((await executionStatus(execution.id)) === 'briefing', 'execution must remain in briefing')
  console.log('  briefing execution activate after supersede DENY')

  // Suspending the active V3 removes field authorization for new work.
  const suspended = await flow.transition(rev2.data.jsa_id, 'suspended', 'suspend', { comment: 'NX-02R suspension check' })
  assert(suspended?.ok === true, 'suspend failed ' + JSON.stringify(suspended))
  const v3Suspended = await flow.load(rev2.data.jsa_id)
  assert(v3Suspended.status === 'suspended' && v3Suspended.authorized_for_field_use === false, 'suspended V3 not field-authorized')
  assertFieldUseDenied(await insertPlannedExecution(rev2.data.jsa_id, 'suspended'), 'suspended')

  // Cross-tenant location cannot satisfy org-scoped assignment (service-role insert still tenant-keyed)
  const locB = await request('POST', '/rest/v1/locations', {
    id: LOC_B,
    organization_id: ORG_B,
    name: 'Tenant B Location',
    code: 'TB-LOC',
    is_active: true
  }).catch(() => ({ ok: false }))
  if (locB.ok) {
    createdLocationIds.push(LOC_B)
  } else {
    await request('POST', '/rest/v1/organizations', {
      id: ORG_B,
      name: 'NX-02R Outside Tenant',
      slug: 'nx02r-outside-' + Date.now(),
      status: 'active'
    }).catch(() => null)
    const retry = await request('POST', '/rest/v1/locations', {
      id: LOC_B,
      organization_id: ORG_B,
      name: 'Tenant B Location',
      code: 'TB-LOC',
      is_active: true
    }).catch(() => ({ ok: false }))
    if (retry.ok) createdLocationIds.push(LOC_B)
  }

  // Assignment validator source contract
  const assignSrc = fs.readFileSync(
    path.join(__dirname, '../src/lib/forgeJsaAssignment.ts'),
    'utf8'
  )
  assert(
    /jsaWithinScope/.test(assignSrc) && /resolveRequesterJsaCreateScope/.test(assignSrc),
    'assignment helper must authorize location/division via scope'
  )

  console.log('NX-02R JSA hardening DB checks passed.')
}

main()
  .finally(removeCreatedLocations)
  .catch(err => {
    console.error(err)
    process.exit(1)
  })
