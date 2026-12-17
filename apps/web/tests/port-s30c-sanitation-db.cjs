/**
 * Port slice 30c (Sanitation field reports): database contract checks.
 * Spills (forward-only moves, verify and close in order, a finding once); concern reports (types, notes to resolve or
 * dismiss, turned into a finding, done is done); pest devices (numbering, one number per company, zone at the location)
 * and pest checks (next check moves on, activity becomes a finding at the right severity, "none" can't record pests,
 * kept as recorded); environmental samples (result once, failure opens a finding, critical in a food-contact zone,
 * cancel needs a reason); findings remember their source; guards; no direct access.
 * Run: node apps/web/tests/port-s30c-sanitation-db.cjs   (needs Docker for the local database)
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

const rules = require(path.join(__dirname, '../src/lib/forgeSanitationRules.ts'))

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
const TAG = `DB-S30C ${RUN}`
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

async function main() {
  try {
    const zone = await ok(rpc('forge_sanitation_zone_save', { ...actor, p_zone_id: null, p_data: { location_id: LOCATION, name: `${TAG} Food contact`, code: `C${RUN}`, is_food_contact: true } }), 'zone')
    const area = await ok(rpc('forge_sanitation_area_save', { ...actor, p_area_id: null, p_data: { location_id: LOCATION, zone_id: zone, name: `${TAG} Packing line` } }), 'area')
    const plain = await ok(rpc('forge_sanitation_area_save', { ...actor, p_area_id: null, p_data: { location_id: LOCATION, name: `${TAG} Rail dump` } }), 'plain area')

    // Spills.
    await fails(spill({ product: ' ' }), /what was spilled/, 'no product')
    await fails(spill({ location_id: OTHER_LOCATION, product: 'x' }), /company's locations/, 'other company location')
    const s1 = await ok(spill({ area_id: plain, product: `${TAG} Soybeans`, estimated_quantity: '2 tons', dust_hazard: true, photos: [`${ORG}/reports/${ADMIN}/a.jpg`] }), 'spill')

    assert.match(s1.spill_number, /^SPL-\d{4}-\d{6}$/)
    await fails(spill({ product: `${TAG} x`, photos: [`${ORG}/reports/${USER}/a.jpg`] }), /uploads/, 'someone else\'s photo')
    await fails(spillMove(s1.id, 'verify'), /reported spill can't be verified/, 'verify before cleaned')
    await ok(spillMove(s1.id, 'start'), 'start')
    await fails(spillMove(s1.id, 'start'), /can't be started/, 'start twice')
    assert.equal(await ok(spillMove(s1.id, 'cleaned', 'Swept and vacuumed'), 'cleaned'), 'cleaned')
    await ok(spillMove(s1.id, 'verify'), 'verify')
    const f1 = await ok(rpc('forge_sanitation_spill_finding', { ...actor, p_id: s1.id, p_severity: 'major' }), 'spill finding')

    await fails(rpc('forge_sanitation_spill_finding', { ...actor, p_id: s1.id, p_severity: 'minor' }), /already has a finding/, 'second finding')
    const fRow = await one('forge_sanitation_findings', `id=eq.${f1.id}&select=source_type,source_id,category,area_id,photos`, 'spill finding row')

    assert.deepEqual(fRow, { source_type: 'spill', source_id: s1.id, category: 'spill', area_id: plain, photos: [`${ORG}/reports/${ADMIN}/a.jpg`] })
    await ok(spillMove(s1.id, 'close', 'Done'), 'close')
    assert.match(asPostgres(`update public.forge_sanitation_spills set cause = 'x' where id = '${s1.id}'`, true), /closed spill can't be changed/)
    const s2 = await ok(spill({ product: `${TAG} Corn` }), 'spill 2')

    assert.equal(await ok(spillMove(s2.id, 'cleaned'), 'straight to cleaned'), 'cleaned')
    console.log('ok - spills: forward-only moves, one finding with its source')

    // Concerns.
    await fails(concern({ concern_type: 'aliens', description: 'x' }), /what kind/, 'bad type')
    await fails(concern({ concern_type: 'drain', description: '' }), /Describe/, 'no description')
    const c1 = await ok(concern({ area_id: area, concern_type: 'foreign_material', description: `${TAG} Metal shavings near the line` }), 'concern')

    assert.match(c1.concern_number, /^CON-\d{4}-\d{6}$/)
    await ok(concernMove(c1.id, 'review'), 'review')
    await fails(concernMove(c1.id, 'review'), /already been dealt with/, 'review twice')
    await fails(concernMove(c1.id, 'resolve'), /how it was resolved/, 'resolve without note')
    const f2 = await ok(concernMove(c1.id, 'convert', null, 'major'), 'convert')
    const c1Row = await one('forge_sanitation_concerns', `id=eq.${c1.id}&select=status,finding_id`, 'concern row')

    assert.deepEqual(c1Row, { status: 'converted', finding_id: f2.id })
    assert.equal((await one('forge_sanitation_findings', `id=eq.${f2.id}&select=category`, 'concern finding')).category, 'foreign_material')
    await fails(concernMove(c1.id, 'dismiss', 'x'), /already been dealt with/, 'dismiss after convert')
    const c2 = await ok(concern({ concern_type: 'trash', description: `${TAG} Overflowing bins` }), 'concern 2')

    await fails(concernMove(c2.id, 'dismiss'), /dismissed, and why/, 'dismiss without note')
    await ok(concernMove(c2.id, 'resolve', 'Emptied'), 'resolve')
    console.log('ok - concerns: notes to resolve or dismiss, made into a finding, then done')

    // Pest devices and checks.
    const d1 = await ok(device({ area_id: area, device_type: 'bait_station', target_pest: 'rodent', service_frequency: 'weekly' }), 'device')
    const d1Row = await one('forge_sanitation_pest_devices', `id=eq.${d1}&select=device_number,zone_id`, 'device row')

    assert.match(d1Row.device_number, /^PD-\d{4,}$/)
    assert.equal(d1Row.zone_id, zone)
    await fails(device({ device_number: d1Row.device_number.toLowerCase() }), /already exists/, 'duplicate number')
    await fails(device({ device_type: 'cat' }), /device type/, 'bad type')
    const d2 = await ok(device({ device_number: `T${RUN}-ILT`, device_type: 'light_trap', target_pest: 'insect', service_frequency: 'monthly' }), 'device 2')

    await fails(check({ device_id: d1, activity_level: 'none', number_observed: 3 }), /"none" but pests/, 'none with pests')
    await fails(check({ device_id: d1, activity_level: 'low' }), /kind of pest/, 'no category')
    await fails(check({ location_id: LOCATION, activity_level: 'none' }), /Record pest activity, or check a device/, 'nothing to record')
    const quiet = await ok(check({ device_id: d1, activity_level: 'none', service_performed: 'Bait replaced' }), 'quiet check')

    assert.equal(quiet.finding_id, null)
    const after = await one('forge_sanitation_pest_devices', `id=eq.${d1}&select=last_checked_at,next_check_at`, 'device after')

    assert.ok(after.last_checked_at)
    assert.ok(new Date(after.next_check_at) > new Date(Date.now() + 6 * 86400000), 'next check a week on')
    const busy = await ok(check({ device_id: d1, activity_level: 'high', pest_category: 'rodent', number_observed: 4, droppings: true }), 'high activity')

    assert.equal(busy.severity, 'major')
    const exposed = await ok(check({ device_id: d2, activity_level: 'low', pest_category: 'insect', product_exposure: true }), 'product exposure')

    assert.equal(exposed.severity, 'critical')
    const roaming = await ok(check({ area_id: plain, activity_level: 'moderate', pest_category: 'bird' }), 'no device')

    assert.equal(roaming.severity, 'minor')
    assert.equal((await one('forge_sanitation_findings', `id=eq.${busy.finding_id}&select=source_type,category`, 'pest finding')).category, 'pest')
    assert.match(asPostgres(`update public.forge_sanitation_pest_checks set evidence = 'x' where id = '${busy.id}'`, true), /kept as recorded/)
    assert.equal(rules.pestSeverity({ activity: 'high' }), busy.severity, 'rules match the database')
    console.log('ok - pest devices and checks: numbering, next check, severities, kept as recorded')

    // Environmental samples.
    await fails(collect({ sample_point: '' }), /where the sample was taken/, 'no point')
    await fails(collect({ sample_point: 'x', collected_at: new Date(Date.now() + 86400000).toISOString() }), /future/, 'future')
    const e1 = await ok(collect({ area_id: area, sample_point: `${TAG} Conveyor belt`, sample_type: 'swab', test_name: 'Listeria spp.' }), 'sample')

    assert.match(e1.sample_number, /^EM-\d{4}-\d{6}$/)
    assert.equal((await one('forge_sanitation_samples', `id=eq.${e1.id}&select=zone_id`, 'sample zone')).zone_id, zone)
    await fails(result(e1.id, { outcome: 'failed' }), /Enter the result/, 'no result')
    const r1 = await ok(result(e1.id, { outcome: 'failed', result: 'Positive' }), 'failed')

    assert.equal(r1.severity, 'critical', 'food-contact zone failure is critical')
    await fails(result(e1.id, { outcome: 'passed', result: 'Negative' }), /already recorded/, 'second result')
    assert.match(asPostgres(`update public.forge_sanitation_samples set result = 'Negative' where id = '${e1.id}'`, true), /kept as recorded/)
    const e2 = await ok(collect({ area_id: plain, sample_point: `${TAG} Floor drain`, sample_type: 'atp' }), 'sample 2')
    const r2 = await ok(result(e2.id, { outcome: 'failed', result: '850', result_units: 'RLU' }), 'failed plain')

    assert.equal(r2.severity, 'major')
    const e3 = await ok(collect({ sample_point: `${TAG} Water tap`, sample_type: 'water' }), 'sample 3')

    await fails(result(e3.id, { outcome: 'cancelled' }), /why the sample is cancelled/, 'cancel without reason')
    await ok(result(e3.id, { outcome: 'cancelled', notes: 'Bottle broke' }), 'cancel')
    const e4 = await ok(collect({ sample_point: `${TAG} Air`, sample_type: 'air' }), 'sample 4')
    const r4 = await ok(result(e4.id, { outcome: 'passed', result: '< 10 CFU' }), 'passed')

    assert.equal(r4.finding_id, null)
    console.log('ok - samples: result once, failures open findings at the right severity, cancel with a reason')

    // Guards and access.
    assert.match(asPostgres(`insert into public.forge_sanitation_spills (organization_id, spill_number, location_id, product) values ('${ORG}', 'X', '${LOCATION}', 'x')`), /only through the Sanitation workflow/)
    assert.match(asPostgres(`delete from public.forge_sanitation_concerns where id = '${c2.id}'`, true), /can't be deleted/)
    assert.match(asPostgres(`update public.forge_sanitation_spills set location_id = '${OTHER_LOCATION}' where id = '${s2.id}'`, true), /number, location and reporter|same company/)
    assert.match(asPostgres(`update public.forge_sanitation_findings set source_id = gen_random_uuid() where id = '${f1.id}'`, true), /kept as recorded/)
    assert.match(
      asPostgres(`insert into public.forge_qr_codes (organization_id, qr_number, name, target_type, target_id, default_action) values ('${ORG}', 'X-${RUN}', 'x', 'pest_device', '${OTHER_LOCATION}', 'scan_menu')`),
      /pest device does not belong/
    )
    assert.match(
      asPostgres(`insert into public.forge_qr_codes (organization_id, qr_number, name, target_type, target_id, default_action) values ('${ORG}', 'X-${RUN}', 'x', 'sanitation_area', '${area}', 'asset_record')`),
      /check constraint|violates/
    )
    assert.equal(
      asPostgres(`insert into public.forge_qr_codes (organization_id, qr_number, name, target_type, target_id, default_action) values ('${ORG}', 'X-${RUN}', 'x', 'sanitation_area', '${area}', 'scan_menu')`),
      'ok'
    )
    const signedIn = await signIn('admin@forge2.local')

    for (const table of ['forge_sanitation_spills', 'forge_sanitation_concerns', 'forge_sanitation_pest_devices', 'forge_sanitation_pest_checks', 'forge_sanitation_samples']) {
      const anon = await rest(table, 'select=id&limit=1', { token: ANON_KEY })
      const user = await rest(table, 'select=id&limit=1', { token: signedIn.access_token })

      assert.ok(anon.status >= 400 || (Array.isArray(anon.data) && anon.data.length === 0), table + ' anon')
      assert.ok(user.status >= 400 || (Array.isArray(user.data) && user.data.length === 0), table + ' signed in')
    }
    const blocked = await rpc('forge_sanitation_spill_report', { ...actor, p_data: { location_id: LOCATION, product: 'x' } }, { token: signedIn.access_token })

    assert.ok(blocked.status >= 400, 'signed-in users cannot call workflow functions')
    console.log('ok - guards: workflow only, no deletes, one company, sources kept, QR targets, no direct access')
  } finally {
    psql(
      `begin; set local session_replication_role = replica;
       create temp table t_areas on commit drop as select id from public.forge_sanitation_areas where organization_id = '${ORG}' and name like '${TAG}%';
       create temp table t_zones on commit drop as select id from public.forge_sanitation_zones where organization_id = '${ORG}' and name like '${TAG}%';
       create temp table t_spills on commit drop as select id from public.forge_sanitation_spills where organization_id = '${ORG}' and product like '${TAG}%';
       create temp table t_concerns on commit drop as select id from public.forge_sanitation_concerns where organization_id = '${ORG}' and description like '${TAG}%';
       create temp table t_devices on commit drop as select id from public.forge_sanitation_pest_devices where organization_id = '${ORG}' and placement = '${TAG}';
       create temp table t_checks on commit drop as select id from public.forge_sanitation_pest_checks where organization_id = '${ORG}' and (device_id in (select id from t_devices) or area_id in (select id from t_areas));
       create temp table t_samples on commit drop as select id from public.forge_sanitation_samples where organization_id = '${ORG}' and sample_point like '${TAG}%';
       create temp table t_src on commit drop as select id from t_spills union all select id from t_concerns union all select id from t_checks union all select id from t_samples;
       create temp table t_find on commit drop as select id from public.forge_sanitation_findings where organization_id = '${ORG}' and (source_id in (select id from t_src) or area_id in (select id from t_areas));
       delete from public.forge_sanitation_activity where subject_id in (select id from t_src union all select id from t_devices union all select id from t_find union all select id from t_areas union all select id from t_zones);
       delete from public.forge_sanitation_pest_checks where id in (select id from t_checks);
       delete from public.forge_sanitation_spills where id in (select id from t_spills);
       delete from public.forge_sanitation_concerns where id in (select id from t_concerns);
       delete from public.forge_sanitation_samples where id in (select id from t_samples);
       delete from public.forge_sanitation_findings where id in (select id from t_find);
       delete from public.forge_sanitation_pest_devices where id in (select id from t_devices);
       delete from public.forge_sanitation_areas where id in (select id from t_areas);
       delete from public.forge_sanitation_zones where id in (select id from t_zones);
       commit;`
    )
  }

  console.log('\nport-s30c sanitation database checks passed')
}

main().catch(error => {
  console.error(error)
  process.exit(1)
})
