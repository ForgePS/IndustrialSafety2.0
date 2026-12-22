/**
 * Field slice F4 (LOTO, JSAs, permits in the Field app): database contract checks.
 *
 * - Drawn signatures: the image rule, the check on forge_record_acknowledgements, and that a signed acknowledgment
 *   can't be changed.
 * - LOTO: only an approved procedure can be signed; one signature per person per revision; it is stored as drawn
 *   evidence with the person's personnel record.
 * - JSA: only the crew can sign (by login, or by personnel record when the crew row has no login); once; not after
 *   the run is completed; the crew row and the JSA history are updated.
 * - Permits: only people named on the permit (not removed) can sign; once; only while approved, active or suspended
 *   and before the end time; the permit history records it.
 * - Signed-in members can't call the functions.
 *
 * Run: node apps/web/tests/field-f4-safety-db.cjs   (needs Docker for the local database)
 */
const fs = require('fs')
const path = require('path')
const { execSync } = require('child_process')
const { createJsaFlow } = require('./nx02-jsa-flow.cjs')

for (const name of ['.env.local', '.env']) {
  const envPath = path.join(__dirname, '..', name)

  if (!fs.existsSync(envPath)) continue
  for (const line of fs.readFileSync(envPath, 'utf8').split(/\r?\n/)) {
    const match = line.match(/^([A-Z0-9_]+)=(.*)$/)

    if (match && !process.env[match[1]]) process.env[match[1]] = match[2].replace(/^"|"$/g, '')
  }
}

const API_URL = process.env.API_URL || process.env.NEXT_PUBLIC_SUPABASE_URL || 'http://127.0.0.1:54321'
const SERVICE_ROLE_KEY = process.env.SERVICE_ROLE_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY
const ANON_KEY = process.env.ANON_KEY || process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY
const DB_CONTAINER = process.env.SUPABASE_DB_CONTAINER || 'supabase_db_forge-industrial-safety-2-0'
const ORG = '20000000-0000-4000-8000-000000000100'
const LOCATION = '20000000-0000-4000-8000-000000000300'
const ADMIN = '20000000-0000-4000-8000-000000000001'
const USER = '20000000-0000-4000-8000-000000000002'
const RUN = Date.now().toString().slice(-7)
const TAG = `DB-F4 ${RUN}`

// A real (tiny) PNG signature, padded past the 200-character minimum the way a pad's image is.
const SIGNATURE = 'data:image/png;base64,' + 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg' + 'A'.repeat(220) + '=='

async function request(pathname, options = {}) {
  const token = options.token || SERVICE_ROLE_KEY
  const response = await fetch(API_URL + pathname, {
    method: options.method || 'GET',
    headers: { apikey: options.token ? ANON_KEY : SERVICE_ROLE_KEY, Authorization: 'Bearer ' + token, 'Content-Type': 'application/json', Prefer: 'return=representation' },
    body: options.body ? JSON.stringify(options.body) : undefined
  })
  const text = await response.text()
  let data = null

  try {
    data = text ? JSON.parse(text) : null
  } catch {
    data = text
  }

  if (!response.ok) {
    const error = new Error(String((data && data.message) || response.status))

    error.code = data && data.code
    error.status = response.status
    throw error
  }

  return data
}

const rpc = (fn, args, options = {}) => request('/rest/v1/rpc/' + fn, { ...options, method: 'POST', body: args })
const insert = async (table, body) => (await request('/rest/v1/' + table, { method: 'POST', body }))[0]
const select = (table, filter) => request(`/rest/v1/${table}?${filter}`)
const patch = (table, filter, body) => request(`/rest/v1/${table}?${filter}`, { method: 'PATCH', body })

const psql = sql =>
  execSync(`docker exec -i ${DB_CONTAINER} psql -U supabase_admin -d postgres -v ON_ERROR_STOP=1 -q -t -A`, { input: sql, stdio: ['pipe', 'pipe', 'pipe'] }).toString().trim()

let passed = 0

function assert(condition, message) {
  if (!condition) throw new Error('FAIL: ' + message)
  passed += 1
  console.log('  ok - ' + message)
}

async function expectFailure(promise, message, pattern) {
  try {
    await promise
  } catch (error) {
    if (pattern && !pattern.test(error.message)) throw new Error(`FAIL: ${message} (unexpected message: ${error.message})`)
    passed += 1
    console.log('  ok - ' + message)

    return error
  }

  throw new Error('FAIL: ' + message + ' (unexpectedly succeeded)')
}

const created = { assets: [], procedures: [], personnel: [], jsas: [], executions: [], permits: [] }

const hours = n => new Date(Date.now() + n * 3600_000).toISOString()

async function userPersonnelId() {
  const rows = await select('forge_personnel', `select=id&organization_id=eq.${ORG}&auth_user_id=eq.${USER}&archived_at=is.null&order=created_at&limit=1`)

  if (!rows.length) throw new Error('The seeded employee (user@forge2.local) has no personnel record.')

  return rows[0].id
}

async function person(label) {
  const row = await insert('forge_personnel', { organization_id: ORG, first_name: 'F4', last_name: `${label} ${RUN}`, location_id: LOCATION })

  created.personnel.push(row.id)

  return row.id
}

async function main() {
  const mePersonnel = await userPersonnelId()

  console.log('Signature images')
  const imageOk = async value => (await rpc('forge_signature_image_ok', { p_image: value })) === true

  assert(await imageOk(SIGNATURE), 'a PNG data URL from the pad is accepted')
  assert(!(await imageOk('data:image/jpeg;base64,' + 'A'.repeat(300))), 'other image types are refused')
  assert(!(await imageOk('data:image/png;base64,AAAA')), 'an empty pad (too short) is refused')
  assert(!(await imageOk('data:image/png;base64,' + 'A'.repeat(400001))), 'an oversized image is refused')
  assert(!(await imageOk('https://example.com/sig.png')), 'a link is not a signature')
  await expectFailure(
    insert('forge_record_acknowledgements', {
      organization_id: ORG, resource_type: 'loto_procedure', resource_id: ORG, acknowledgement_type: 'procedure_read', user_id: USER, signature_method: 'drawn', signature_metadata: { note: 'no image' }
    }),
    'a drawn acknowledgment without an image is refused by the table check',
    /drawn_image/
  )

  console.log('LOTO: sign an approved procedure')
  const asset = await insert('forge_assets', { organization_id: ORG, asset_number: `F4-${RUN}`, name: `F4 press ${RUN}`, location_id: LOCATION, created_by: ADMIN, updated_by: ADMIN })

  created.assets.push(asset.id)
  const procedureNumber = await rpc('next_forge_loto_number', { p_organization_id: ORG })
  const procedure = await insert('forge_loto_procedures', {
    organization_id: ORG, procedure_number: procedureNumber, asset_id: asset.id, title: `${TAG} press`, status: 'draft', revision_number: 3, created_by: ADMIN, updated_by: ADMIN
  })

  created.procedures.push(procedure.id)
  const signLoto = (actor = USER, signature = SIGNATURE) => rpc('forge_field_acknowledge_loto', { p_organization_id: ORG, p_procedure_id: procedure.id, p_actor_user_id: actor, p_signature: signature })

  await expectFailure(signLoto(), 'a draft procedure cannot be signed', /approved procedure/)
  await patch('forge_loto_procedures', 'id=eq.' + procedure.id, { status: 'approved', approved_at: new Date().toISOString(), approved_by: ADMIN })
  await expectFailure(signLoto(USER, 'data:image/png;base64,AAAA'), 'signing needs a real signature', /Sign in the box/)
  await expectFailure(rpc('forge_field_acknowledge_loto', { p_organization_id: ORG, p_procedure_id: ADMIN, p_actor_user_id: USER, p_signature: SIGNATURE }), 'an unknown procedure is refused', /not found/)
  const lotoAck = await signLoto()
  const [lotoRow] = await select('forge_record_acknowledgements', 'select=*&id=eq.' + lotoAck)

  assert(lotoRow.resource_type === 'loto_procedure' && lotoRow.resource_id === procedure.id && lotoRow.acknowledgement_type === 'procedure_read', 'the sign-off is an acknowledgment of the procedure')
  assert(lotoRow.resource_version === 'rev 3' && lotoRow.signature_metadata.revision === 3, 'it is kept against the current revision')
  assert(lotoRow.signature_method === 'drawn' && lotoRow.signature_metadata.image === SIGNATURE, 'the drawn image is kept as evidence')
  assert(lotoRow.personnel_id === mePersonnel && lotoRow.user_id === USER, 'with the signer and their personnel record')
  await expectFailure(signLoto(), 'the same person cannot sign the same revision twice', /already signed/)
  await expectFailure(patch('forge_record_acknowledgements', 'id=eq.' + lotoAck, { signature_metadata: { image: SIGNATURE, forged: true } }), 'a signed acknowledgment cannot be edited', /can't be changed/)
  await expectFailure(patch('forge_record_acknowledgements', 'id=eq.' + lotoAck, { user_id: ADMIN }), 'nor moved to another person', /can't be changed/)
  await patch('forge_loto_procedures', 'id=eq.' + procedure.id, { revision_number: 4 })
  const nextRevision = await signLoto()

  assert(nextRevision !== lotoAck, 'a new revision needs (and takes) a new signature')

  console.log('JSA: sign a run you are on the crew of')
  // Runs only start against an active, site-validated JSA. The fixture goes through the real
  // lifecycle (site validation, signed supervisor and safety manager reviews, activation) with the
  // shared helper, as jsa-management-db.cjs does; no lifecycle bypass.
  const flow = createJsaFlow({ baseUrl: API_URL, serviceKey: SERVICE_ROLE_KEY, organizationId: ORG, actorUserId: ADMIN, source: 'field_f4_db' })
  const draft = await flow.createDraft({ title: `${TAG} tank cleaning`, locationId: LOCATION })

  created.jsas.push(draft.id)
  await flow.seedContent(draft.id, { stepTitle: 'Drain the tank', hazard: 'Chemical splash' })
  await expectFailure(
    insert('forge_jsa_executions', { organization_id: ORG, jsa_id: draft.id, execution_number: `F4-${RUN}-DRAFT`, status: 'planned', location_id: LOCATION, created_by: ADMIN }),
    'a run cannot start on a draft JSA',
    /active, site-validated/
  )
  const jsa = await flow.driveToActive(draft.id)

  assert(jsa.status === 'active' && jsa.authorized_for_field_use === true, 'the JSA is active and authorized for field use after the signed reviews')
  const run = async (suffix, status = 'briefing') => {
    const row = await insert('forge_jsa_executions', { organization_id: ORG, jsa_id: jsa.id, execution_number: `F4-${RUN}-${suffix}`, status, authorization_status: 'authorized', location_id: LOCATION, created_by: ADMIN })

    created.executions.push(row.id)

    return row
  }
  const other = await person('Crew')
  const first = await run('A')

  await insert('forge_jsa_execution_participants', { organization_id: ORG, execution_id: first.id, personnel_id: mePersonnel, user_id: USER, role: 'crew', requires_acknowledgement: true })
  await insert('forge_jsa_execution_participants', { organization_id: ORG, execution_id: first.id, personnel_id: other, role: 'crew', requires_acknowledgement: true })
  await patch('forge_jsa_executions', 'id=eq.' + first.id, { status: 'active' })
  const signJsa = (executionId, actor = USER, signature = SIGNATURE) => rpc('forge_field_acknowledge_jsa', { p_organization_id: ORG, p_execution_id: executionId, p_actor_user_id: actor, p_signature: signature })

  await expectFailure(signJsa(first.id, ADMIN), 'someone not on the crew cannot sign', /not on the crew/)
  await expectFailure(signJsa(first.id, USER, 'nope'), 'the crew member must draw a signature', /Sign in the box/)
  const jsaAck = await signJsa(first.id)
  const [crewRow] = await select('forge_jsa_execution_participants', `select=acknowledged_at,acknowledgment_id&execution_id=eq.${first.id}&personnel_id=eq.${mePersonnel}`)

  assert(crewRow.acknowledged_at && crewRow.acknowledgment_id === jsaAck, 'the crew row is signed off and points at the acknowledgment')
  const [jsaRow] = await select('forge_record_acknowledgements', 'select=*&id=eq.' + jsaAck)

  assert(jsaRow.resource_type === 'jsa' && jsaRow.resource_id === jsa.id && jsaRow.resource_version === first.id, 'the acknowledgment is the JSA briefing for this run')
  assert(jsaRow.signature_method === 'drawn' && jsaRow.signature_metadata.image === SIGNATURE, 'with the drawn image')
  const history = await select('forge_jsa_activity', `select=activity_type,metadata&jsa_id=eq.${jsa.id}&activity_type=eq.participant_acknowledged`)

  assert(history.some(row => row.metadata.acknowledgment_id === jsaAck), 'the JSA history records the signature')
  await expectFailure(signJsa(first.id), 'a crew member signs once', /already signed/)

  const second = await run('B')

  await insert('forge_jsa_execution_participants', { organization_id: ORG, execution_id: second.id, personnel_id: mePersonnel, user_id: null, role: 'crew', requires_acknowledgement: true })
  assert(Boolean(await signJsa(second.id)), 'a crew row without a login is matched through the personnel record')

  const third = await run('C')

  await insert('forge_jsa_execution_participants', { organization_id: ORG, execution_id: third.id, personnel_id: mePersonnel, user_id: USER, role: 'crew', requires_acknowledgement: true })
  await patch('forge_jsa_executions', 'id=eq.' + third.id, { status: 'completed', completed_at: new Date().toISOString() })
  await expectFailure(signJsa(third.id), 'a completed run cannot be signed', /closed/)

  console.log('Permits: sign a permit you are named on')
  const makePermit = async (label, { from = hours(-1), until = hours(6) } = {}) => {
    const number = await rpc('next_forge_permit_number', { p_organization_id: ORG, p_type: 'hot_work' })
    const row = await insert('forge_permits', {
      organization_id: ORG, permit_number: number, permit_type: 'hot_work', location_id: LOCATION, title: `${TAG} ${label}`, work_description: 'Weld bracket', valid_from: from, valid_until: until, created_by: ADMIN
    })

    created.permits.push(row.id)

    return row
  }
  const setStatus = (id, status) =>
    psql(`begin; select set_config('forge.permit_workflow', 'on', true); update public.forge_permits set status = '${status}', requested_at = coalesce(requested_at, now()), approved_at = coalesce(approved_at, now()), issued_at = case when '${status}' in ('active', 'suspended') then coalesce(issued_at, now()) else issued_at end where id = '${id}'; commit;`)

  const permit = await makePermit('weld')
  const watch = await person('Watch')
  const myRow = await insert('forge_permit_people', { organization_id: ORG, permit_id: permit.id, role: 'hot_work_operator', personnel_id: mePersonnel, added_by: ADMIN })

  await insert('forge_permit_people', { organization_id: ORG, permit_id: permit.id, role: 'fire_watch', personnel_id: watch, added_by: ADMIN })
  const signPermit = (id, actor = USER, signature = SIGNATURE) => rpc('forge_permit_acknowledge', { p_organization_id: ORG, p_permit_id: id, p_actor_user_id: actor, p_signature: signature })

  await expectFailure(signPermit(permit.id), 'a draft permit cannot be signed', /once it is approved/)
  setStatus(permit.id, 'active')
  await expectFailure(signPermit(permit.id, ADMIN), 'someone not named on the permit cannot sign it', /named on the permit/)
  await expectFailure(signPermit(permit.id, USER, 'x'), 'a named person must draw a signature', /Sign in the box/)
  const permitAck = await signPermit(permit.id)
  const [permitRow] = await select('forge_record_acknowledgements', 'select=*&id=eq.' + permitAck)

  assert(permitRow.resource_type === 'permit' && permitRow.resource_id === permit.id && permitRow.personnel_id === mePersonnel, 'the signature is kept against the permit and the person')
  assert(JSON.stringify(permitRow.signature_metadata.roles) === JSON.stringify(['hot_work_operator']) && permitRow.signature_metadata.status === 'active', 'with their roles and the permit status at signing')
  const permitHistory = await select('forge_permit_activity', `select=action,detail&permit_id=eq.${permit.id}&action=eq.signed`)

  assert(permitHistory.length === 1, 'the permit history records the signature')
  await expectFailure(signPermit(permit.id), 'a person signs a permit once', /already signed/)

  const removed = await makePermit('removed')
  const removedRow = await insert('forge_permit_people', { organization_id: ORG, permit_id: removed.id, role: 'hot_work_operator', personnel_id: mePersonnel, added_by: ADMIN })

  await patch('forge_permit_people', 'id=eq.' + removedRow.id, { removed_at: new Date().toISOString(), removed_by: ADMIN })
  setStatus(removed.id, 'approved')
  await expectFailure(signPermit(removed.id), 'someone removed from the permit cannot sign it', /named on the permit/)

  const expired = await makePermit('expired', { from: hours(-8), until: hours(-1) })

  await insert('forge_permit_people', { organization_id: ORG, permit_id: expired.id, role: 'hot_work_operator', personnel_id: mePersonnel, added_by: ADMIN })
  setStatus(expired.id, 'active')
  await expectFailure(signPermit(expired.id), 'an expired permit cannot be signed', /expired/)
  assert(Boolean(myRow.id), 'the named person row exists')

  console.log('No direct access for signed-in members')
  const tokenResponse = await fetch(API_URL + '/auth/v1/token?grant_type=password', {
    method: 'POST',
    headers: { apikey: ANON_KEY, 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: 'user@forge2.local', password: 'ForgeDev2!' })
  })
  const { access_token: token } = await tokenResponse.json()

  assert(Boolean(token), 'the employee can sign in')
  await expectFailure(rpc('forge_field_acknowledge_loto', { p_organization_id: ORG, p_procedure_id: procedure.id, p_actor_user_id: USER, p_signature: SIGNATURE }, { token }), 'members cannot call the LOTO sign-off directly')
  await expectFailure(rpc('forge_field_acknowledge_jsa', { p_organization_id: ORG, p_execution_id: first.id, p_actor_user_id: USER, p_signature: SIGNATURE }, { token }), 'members cannot call the JSA sign-off directly')
  await expectFailure(rpc('forge_permit_acknowledge', { p_organization_id: ORG, p_permit_id: permit.id, p_actor_user_id: USER, p_signature: SIGNATURE }, { token }), 'members cannot call the permit sign-off directly')
  await expectFailure(rpc('forge_field_signer', { p_organization_id: ORG, p_user_id: USER }, { token }), 'members cannot look up signers directly')
}

function cleanup() {
  const list = ids => ids.map(id => `'${id}'`).join(',') || 'null'

  psql(`begin;
set local session_replication_role = replica;
delete from public.forge_record_acknowledgements where organization_id = '${ORG}' and resource_id in (${list([...created.procedures, ...created.jsas, ...created.permits])});
delete from public.forge_permit_activity where permit_id in (${list(created.permits)});
delete from public.forge_permit_people where permit_id in (${list(created.permits)});
delete from public.forge_permits where id in (${list(created.permits)});
delete from public.forge_jsa_activity where jsa_id in (${list(created.jsas)});
delete from public.forge_workflow_idempotency_keys where workflow_instance_id in (select id from public.forge_workflow_instances where resource_id in (${list(created.jsas)}));
delete from public.forge_workflow_events where resource_id in (${list(created.jsas)});
delete from public.forge_workflow_instances where resource_id in (${list(created.jsas)});
delete from public.forge_jsa_approvals where jsa_id in (${list(created.jsas)});
delete from public.forge_jsa_controls where jsa_id in (${list(created.jsas)});
delete from public.forge_jsa_hazards where jsa_id in (${list(created.jsas)});
delete from public.forge_jsa_steps where jsa_id in (${list(created.jsas)});
delete from public.forge_jsa_revisions where jsa_id in (${list(created.jsas)});
delete from public.forge_jsa_risk_history where jsa_id in (${list(created.jsas)});
delete from public.forge_jsa_execution_participants where execution_id in (${list(created.executions)});
delete from public.forge_jsa_executions where id in (${list(created.executions)}) or jsa_id in (${list(created.jsas)});
delete from public.forge_jsas where id in (${list(created.jsas)});
delete from public.forge_loto_procedures where id in (${list(created.procedures)});
delete from public.forge_assets where id in (${list(created.assets)});
delete from public.forge_personnel where id in (${list(created.personnel)});
commit;`)
}

main()
  .then(() => {
    cleanup()
    console.log(`\nField F4 database checks: ${passed} passed`)
  })
  .catch(error => {
    try {
      cleanup()
    } catch (cleanupError) {
      console.error('cleanup failed: ' + cleanupError.message)
    }

    console.error(error.message)
    process.exit(1)
  })
