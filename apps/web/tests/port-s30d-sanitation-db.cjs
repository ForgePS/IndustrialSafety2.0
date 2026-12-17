/**
 * Port slice 30d (Sanitation reports): database contract checks for recording an emailed inspection PDF on the
 * inspection's activity: completed inspections only, one company, sent and failed names in the message and metadata,
 * service role only, and the entries kept as recorded.
 * Run: node apps/web/tests/port-s30d-sanitation-db.cjs   (needs Docker for the local database)
 */
const fs = require('fs')
const path = require('path')
const assert = require('node:assert/strict')
const { execFileSync } = require('child_process')

for (const name of ['.env.local', '.env']) {
  const envPath = path.join(__dirname, '..', name)

  if (!fs.existsSync(envPath)) continue
  for (const line of fs.readFileSync(envPath, 'utf8').split(/\r?\n/)) {
    const match = line.match(/^([A-Z0-9_]+)=(.*)$/)

    if (match && !process.env[match[1]]) process.env[match[1]] = match[2].replace(/^"|"$/g, '')
  }
}


const API_URL = process.env.API_URL || process.env.NEXT_PUBLIC_SUPABASE_URL
const SERVICE_ROLE_KEY = process.env.SERVICE_ROLE_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY
const ANON_KEY = process.env.ANON_KEY || process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY
const DB_CONTAINER = process.env.SUPABASE_DB_CONTAINER || 'supabase_db_forge-industrial-safety-2-0'
const ORG = '20000000-0000-4000-8000-000000000100'
const OTHER_ORG = '40000000-0000-4000-8000-000000000100'
const LOCATION = '20000000-0000-4000-8000-000000000300'
const OTHER_LOCATION = '40000000-0000-4000-8000-000000000300'
const ADMIN = '20000000-0000-4000-8000-000000000001'
const USER = '20000000-0000-4000-8000-000000000002'
const RUN = Date.now().toString().slice(-7)
const TAG = `DB-S30D ${RUN}`
const SIGNATURE = { kind: 'typed', name: 'Dana Inspector' }

async function request(pathname, options = {}) {
  const token = options.token || SERVICE_ROLE_KEY
  const response = await fetch(API_URL + pathname, {
    method: options.method || 'GET',
    headers: {
      apikey: options.token ? ANON_KEY : SERVICE_ROLE_KEY,
      Authorization: 'Bearer ' + token,
      'Content-Type': 'application/json',
      Prefer: 'return=representation'
    },
    body: options.body ? JSON.stringify(options.body) : undefined
  })
  const text = await response.text()
  let data = null

  try {
    data = text ? JSON.parse(text) : null
  } catch {
    data = text
  }

  return { status: response.status, data }
}

const rest = (table, query = '', options = {}) => request('/rest/v1/' + table + (query ? '?' + query : ''), options)
const rpc = (fn, body, options = {}) => request('/rest/v1/rpc/' + fn, { ...options, method: 'POST', body })

async function ok(promise, label) {
  const result = await promise

  if (result.status >= 300) throw new Error(label + ' failed: ' + result.status + ' ' + JSON.stringify(result.data))

  return result.data
}

async function fails(promise, pattern, label) {
  const result = await promise

  assert.ok(result.status >= 400, label + ' should fail but returned ' + result.status + ' ' + JSON.stringify(result.data))
  assert.match(String(result.data?.message || JSON.stringify(result.data)), pattern, label)
}

async function signIn(email) {
  const response = await fetch(API_URL + '/auth/v1/token?grant_type=password', {
    method: 'POST',
    headers: { apikey: ANON_KEY, 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password: 'ForgeDev2!' })
  })
  const data = await response.json()

  if (!data.access_token) throw new Error('Sign-in failed for ' + email)

  return data
}

const psql = sql =>
  execFileSync('docker', ['exec', '-i', DB_CONTAINER, 'psql', '-U', 'supabase_admin', '-d', 'postgres', '-qAt', '-v', 'ON_ERROR_STOP=1'], {
    input: sql,
    encoding: 'utf8',
    stdio: ['pipe', 'pipe', 'ignore']
  })

/** Run SQL as postgres (triggers fire); `workflow` turns the sanitation workflow flag on first. Returns 'ok' or the error. */
const asPostgres = (sql, workflow) => {
  try {
    execFileSync('docker', ['exec', '-i', DB_CONTAINER, 'psql', '-U', 'postgres', '-qAt', '-v', 'ON_ERROR_STOP=1'], {
      input: `begin; ${workflow ? "select set_config('forge.sanitation_workflow', 'on', true);" : ''} ${sql}; rollback;`,
      encoding: 'utf8',
      stdio: ['pipe', 'pipe', 'pipe']
    })

    return 'ok'
  } catch (error) {
    return String(error.stderr || error.message)
  }
}


const actor = { p_organization_id: ORG, p_actor_user_id: ADMIN }
const one = async (table, query, label) => (await ok(rest(table, query), label))[0]
const spill = data => rpc('forge_sanitation_spill_report', { ...actor, p_data: { location_id: LOCATION, ...data } })
const spillMove = (id, action, note = null) => rpc('forge_sanitation_spill_move', { ...actor, p_id: id, p_action: action, p_note: note })
const concern = data => rpc('forge_sanitation_concern_report', { ...actor, p_data: { location_id: LOCATION, ...data } })
const concernMove = (id, action, note = null, severity = null) =>
  rpc('forge_sanitation_concern_move', { ...actor, p_id: id, p_action: action, p_note: note, p_severity: severity })
const device = (data, id = null) => rpc('forge_sanitation_pest_device_save', { ...actor, p_id: id, p_data: { location_id: LOCATION, placement: TAG, ...data } })
const check = data => rpc('forge_sanitation_pest_check', { ...actor, p_data: data })
const collect = data => rpc('forge_sanitation_sample_collect', { ...actor, p_data: { location_id: LOCATION, ...data } })
const result = (id, data) => rpc('forge_sanitation_sample_result', { ...actor, p_id: id, p_data: data })

const SECTIONS = [{ id: 'walk', title: 'Walk', questions: [{ id: 'floors', label: 'Floors clean', riskLevel: 'major' }] }]
const emailed = (id, sent, failed, metadata = {}, options = {}) =>
  rpc('forge_sanitation_inspection_emailed', { ...actor, p_inspection_id: id, p_sent: sent, p_failed: failed, p_metadata: metadata }, options)

async function main() {
  try {
    const area = await ok(rpc('forge_sanitation_area_save', { ...actor, p_area_id: null, p_data: { location_id: LOCATION, name: `${TAG} Headhouse` } }), 'area')
    const template = await ok(
      rpc('forge_sanitation_template_save', { ...actor, p_template_id: null, p_data: { code: `D${RUN}`, name: `${TAG} Walk`, category: 'general', sections: SECTIONS } }),
      'template'
    )
    const inspection = await ok(rpc('forge_sanitation_inspection_start', { ...actor, p_data: { area_id: area, template_id: template } }), 'start')

    await fails(emailed(inspection, ['Dana'], []), /Only a completed inspection/, 'in progress')
    await ok(
      rpc('forge_sanitation_inspection_complete', { ...actor, p_inspection_id: inspection, p_data: { responses: { floors: { answer: 'pass' } }, signature: SIGNATURE } }),
      'complete'
    )
    await fails(emailed(inspection, [], []), /Nobody to record/, 'nobody')
    await fails(rpc('forge_sanitation_inspection_emailed', { p_organization_id: OTHER_ORG, p_actor_user_id: ADMIN, p_inspection_id: inspection, p_sent: ['x'], p_failed: [] }), /not found/, 'other company')
    await fails(emailed('00000000-0000-4000-8000-000000000999', ['x'], []), /not found/, 'missing inspection')

    await ok(emailed(inspection, ['Dana Lee', 'Sam Ortiz'], ['Pat Kim'], { provider: 'capture', attachment: { file_name: 'x.pdf' } }), 'emailed')
    await ok(emailed(inspection, [], ['Dana Lee'], { reason: 'no_email_provider' }), 'failed')
    const rows = await ok(rest('forge_sanitation_activity', `subject_id=eq.${inspection}&action=in.(emailed,email_failed)&select=action,message,metadata,actor_user_id,subject_type&order=created_at`), 'activity')

    assert.equal(rows.length, 2)
    assert.deepEqual(
      rows.map(row => [row.action, row.message, row.subject_type, row.actor_user_id]),
      [
        ['emailed', 'PDF emailed to Dana Lee, Sam Ortiz. Could not be sent to Pat Kim.', 'inspection', ADMIN],
        ['email_failed', 'Could not be sent to Dana Lee.', 'inspection', ADMIN]
      ]
    )
    assert.deepEqual(rows[0].metadata.sent, ['Dana Lee', 'Sam Ortiz'])
    assert.equal(rows[0].metadata.provider, 'capture')
    assert.equal(rows[1].metadata.reason, 'no_email_provider')
    console.log('ok - emailed PDFs: completed inspections only, one company, recorded on the activity')

    const signedIn = await signIn('admin@forge2.local')
    const blocked = await emailed(inspection, ['x'], [], {}, { token: signedIn.access_token })
    const anon = await emailed(inspection, ['x'], [], {}, { token: ANON_KEY })

    assert.ok(blocked.status >= 400, 'signed-in users cannot call it')
    assert.ok(anon.status >= 400, 'anon cannot call it')
    assert.match(asPostgres(`delete from public.forge_sanitation_activity where subject_id = '${inspection}'`, true), /can't be deleted/)
    console.log('ok - guards: service role only, activity kept as recorded')
  } finally {
    psql(
      `begin; set local session_replication_role = replica;
       create temp table t_areas on commit drop as select id from public.forge_sanitation_areas where organization_id = '${ORG}' and name like '${TAG}%';
       create temp table t_templates on commit drop as select id from public.forge_sanitation_templates where organization_id = '${ORG}' and name like '${TAG}%';
       create temp table t_insp on commit drop as select id from public.forge_sanitation_inspections where organization_id = '${ORG}' and (area_id in (select id from t_areas) or template_id in (select id from t_templates));
       delete from public.forge_sanitation_activity where subject_id in (select id from t_insp union all select id from t_areas union all select id from t_templates);
       delete from public.forge_sanitation_findings where inspection_id in (select id from t_insp);
       delete from public.forge_sanitation_inspections where id in (select id from t_insp);
       delete from public.forge_sanitation_templates where id in (select id from t_templates);
       delete from public.forge_sanitation_areas where id in (select id from t_areas);
       commit;`
    )
  }

  console.log('\nport-s30d sanitation database checks passed')
}

main().catch(error => {
  console.error(error)
  process.exit(1)
})
