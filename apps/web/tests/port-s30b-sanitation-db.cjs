/**
 * Port slice 30b (Sanitation cleaning): database contract checks.
 * Sanitation chemicals (only Chemical Safety approved chemicals, one entry each, food-contact approval, areas kept out);
 * master schedule (validation, food-contact zones, LOTO procedure needs lockout, chemical rules); generating due tasks
 * (one task per due entry, no second while one is open, next due moves past now); cleaning tasks (lockout before start,
 * signature to complete, closes without verification); verifications (independent verifier, ATP reading, failed needs
 * notes and sends back for a reclean with a finding, pass stays verified); compressed-air requests (1910.272(j)(3)
 * checks to approve, deny needs a reason, complete then verify); guards; no access for anon or signed-in users; permissions.
 * Run: node apps/web/tests/port-s30b-sanitation-db.cjs   (needs Docker for the local database)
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
const TAG = `DB-S30B ${RUN}`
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
const asUser = { p_organization_id: ORG, p_actor_user_id: USER }
const one = async (table, query, label) => (await ok(rest(table, query), label))[0]
const scheduleSave = (data, id = null) =>
  rpc('forge_sanitation_schedule_save', { ...actor, p_id: id, p_data: { location_id: LOCATION, ...data, title: `${TAG} ${data.title}` } })
const generate = (now = new Date().toISOString()) =>
  rpc('forge_sanitation_generate_due', { ...actor, p_location_ids: [LOCATION], p_now: now })
const startTask = (id, loto = false, who = actor) => rpc('forge_sanitation_task_start', { ...who, p_task_id: id, p_loto_confirmed: loto })
const completeTask = (id, data, who = actor) => rpc('forge_sanitation_task_complete', { ...who, p_task_id: id, p_data: data })
const verify = (id, data, who = asUser) => rpc('forge_sanitation_verify', { ...who, p_task_id: id, p_data: { signature: SIGNATURE, ...data } })
const air = (id, action, data = {}) => rpc('forge_sanitation_air_move', { ...actor, p_id: id, p_action: action, p_data: data })

async function main() {
  const chem = {
    approved: '30b00000-0000-4000-8000-' + RUN.padStart(12, '0'),
    food: '30b00001-0000-4000-8000-' + RUN.padStart(12, '0'),
    requested: '30b00002-0000-4000-8000-' + RUN.padStart(12, '0'),
    other: '30b00003-0000-4000-8000-' + RUN.padStart(12, '0')
  }

  psql(`begin; set local session_replication_role = replica;
    insert into public.forge_chemicals (id, organization_id, chemical_number, product_name, status) values
      ('${chem.approved}', '${ORG}', 'T30B-${RUN}-1', '${TAG} Degreaser', 'approved'),
      ('${chem.food}', '${ORG}', 'T30B-${RUN}-2', '${TAG} Quat sanitizer', 'approved'),
      ('${chem.requested}', '${ORG}', 'T30B-${RUN}-3', '${TAG} Unreviewed', 'requested'),
      ('${chem.other}', '${OTHER_ORG}', 'T30B-${RUN}-4', '${TAG} Other company', 'approved');
    commit;`)

  try {
    // Zones and areas to clean.
    const zone = await ok(rpc('forge_sanitation_zone_save', { ...actor, p_zone_id: null, p_data: { location_id: LOCATION, name: `${TAG} Food contact`, code: `F${RUN}`, is_food_contact: true } }), 'zone')
    const area = await ok(rpc('forge_sanitation_area_save', { ...actor, p_area_id: null, p_data: { location_id: LOCATION, zone_id: zone, name: `${TAG} Packing line` } }), 'area')
    const plainArea = await ok(rpc('forge_sanitation_area_save', { ...actor, p_area_id: null, p_data: { location_id: LOCATION, name: `${TAG} Tunnel` } }), 'plain area')

    // Sanitation chemicals.
    await fails(rpc('forge_sanitation_chemical_save', { ...actor, p_id: null, p_data: { chemical_id: chem.requested } }), /isn't approved in Chemical Safety/, 'unapproved chemical')
    await fails(rpc('forge_sanitation_chemical_save', { ...actor, p_id: null, p_data: { chemical_id: chem.other } }), /company's chemical list/, 'other company chemical')
    const degreaser = await ok(rpc('forge_sanitation_chemical_save', { ...actor, p_id: null, p_data: { chemical_id: chem.approved, purpose: 'degreaser', restricted_area_ids: [plainArea] } }), 'degreaser')
    const sanitizer = await ok(rpc('forge_sanitation_chemical_save', { ...actor, p_id: null, p_data: { chemical_id: chem.food, purpose: 'sanitizer', concentration: '200 ppm', food_contact_approved: true } }), 'sanitizer')

    await fails(rpc('forge_sanitation_chemical_save', { ...actor, p_id: null, p_data: { chemical_id: chem.food } }), /already on the sanitation chemical list/, 'duplicate chemical')
    console.log('ok - sanitation chemicals come from approved Chemical Safety entries')

    // Master schedule.
    await fails(rpc('forge_sanitation_schedule_save', { ...actor, p_id: null, p_data: { location_id: LOCATION, title: ' ' } }), /title/, 'blank title')
    await fails(scheduleSave({ title: 'x', frequency: 'fortnightly' }), /how often/, 'bad frequency')
    await fails(scheduleSave({ title: 'Line', area_id: area, chemical_ids: [degreaser] }), /food-contact/, 'non food-contact chemical on a food-contact zone')
    await fails(scheduleSave({ title: 'Tunnel', area_id: plainArea, chemical_ids: [degreaser] }), /kept out of this area/, 'chemical kept out of the area')
    const loto = await one('forge_loto_procedures', `organization_id=eq.${ORG}&select=id&limit=1`, 'loto procedure')

    if (loto) await fails(scheduleSave({ title: 'Lockout', loto_procedure_id: loto.id }), /lockout is required/, 'LOTO procedure without lockout')
    const threeDaysAgo = new Date(Date.now() - 3 * 86400000 - 3600000).toISOString()
    const daily = await ok(scheduleSave({ title: 'Packing line daily', area_id: area, frequency: 'daily', chemical_ids: [sanitizer], requires_loto: true, next_due_at: threeDaysAgo }), 'daily schedule')
    const row = await one('forge_sanitation_schedules', `id=eq.${daily}&select=food_contact,location_id,zone_id,revision`, 'schedule row')

    assert.deepEqual(row, { food_contact: true, location_id: LOCATION, zone_id: zone, revision: 1 })
    const noVerify = await ok(scheduleSave({ title: 'Tunnel weekly', area_id: plainArea, frequency: 'weekly', verification_required: false, next_due_at: threeDaysAgo }), 'weekly schedule')
    const future = await ok(scheduleSave({ title: 'Annual deep clean', frequency: 'annual', next_due_at: new Date(Date.now() + 86400000).toISOString() }), 'future schedule')

    await ok(scheduleSave({ title: 'Packing line daily', area_id: area, frequency: 'daily', chemical_ids: [sanitizer], requires_loto: true, procedure: 'Foam, rinse, sanitize' }, daily), 'edit schedule')
    assert.equal((await one('forge_sanitation_schedules', `id=eq.${daily}&select=revision`, 'revision')).revision, 2)
    console.log('ok - master schedule: validation, food-contact zones, chemical rules, revisions')

    // Generating due tasks.
    const made = await ok(generate(), 'generate')
    const mine = made.filter(task => [daily, noVerify, future].includes(task.schedule_id))

    assert.equal(mine.length, 2, 'one task per due entry, not one per missed day')
    const after = await one('forge_sanitation_schedules', `id=eq.${daily}&select=next_due_at`, 'next due')

    assert.ok(new Date(after.next_due_at) > new Date(), 'next due moved past now')
    assert.equal(new Date(after.next_due_at).getTime(), rules.nextAfter(new Date(threeDaysAgo), 'daily', new Date()).getTime(), 'same step as the rules')
    psql(`begin; set local session_replication_role = replica; update public.forge_sanitation_schedules set next_due_at = now() - interval '1 hour' where id = '${daily}'; commit;`)
    const again = (await ok(generate(), 'generate again')).filter(task => task.schedule_id === daily)

    assert.equal(again.length, 0, 'no second task while one is open')
    const task = mine.find(item => item.schedule_id === daily)
    const tunnelTask = mine.find(item => item.schedule_id === noVerify)

    assert.match(task.task_number, /^CLN-\d{4}-\d{6}$/)
    console.log('ok - generating: one task per due entry, none while one is open, next due past now')

    // Cleaning a task.
    await fails(completeTask(task.id, { signature: SIGNATURE }), /Start the task/, 'complete before start')
    await fails(startTask(task.id, false), /needs lockout/, 'start without lockout')
    await ok(startTask(task.id, true), 'start')
    await fails(completeTask(task.id, {}), /cleaner must sign/, 'complete without signature')
    await fails(completeTask(task.id, { signature: SIGNATURE, chemicals_used: [{ id: degreaser }] }), /food-contact/, 'non food-contact chemical used')
    await fails(completeTask(task.id, { signature: SIGNATURE, after_photos: [`${OTHER_ORG}/tasks/${task.id}/a.jpg`] }), /uploads/, 'foreign photo')
    assert.equal(
      await ok(completeTask(task.id, { signature: SIGNATURE, chemicals_used: [{ id: sanitizer, concentration: '200 ppm' }], after_photos: [`${ORG}/tasks/${task.id}/after.jpg`] }), 'complete'),
      'awaiting_verification'
    )
    const done = await one('forge_sanitation_tasks', `id=eq.${task.id}&select=status,loto_confirmed_at,chemicals_used,completed_by`, 'task row')

    assert.ok(done.loto_confirmed_at)
    assert.equal(done.chemicals_used[0].name, `${TAG} Quat sanitizer`)
    assert.ok((await one('forge_sanitation_schedules', `id=eq.${daily}&select=last_completed_at`, 'last completed')).last_completed_at)
    await ok(startTask(tunnelTask.id), 'start tunnel')
    assert.equal(await ok(completeTask(tunnelTask.id, { signature: SIGNATURE }), 'complete tunnel'), 'closed')
    console.log('ok - cleaning: lockout before start, signature and approved chemicals to complete, closes without verification')

    // Verification.
    await fails(verify(task.id, { method: 'visual', result: 'pass' }, actor), /independent verification/, 'cleaner verifying own work')
    await fails(verify(task.id, { method: 'atp', result: 'pass' }), /ATP reading/, 'ATP without a reading')
    await fails(verify(task.id, { method: 'visual', result: 'fail' }), /still needs cleaning/, 'fail without notes')
    await fails(verify(task.id, { method: 'visual', result: 'pass', signature: null }), /verifier must sign/, 'no signature')
    const failed = await ok(verify(task.id, { method: 'atp', atp_rlu: 450, result: 'fail', notes: 'Residue under the guard', finding: { severity: 'major' } }), 'fail')

    assert.equal(failed.status, 'reclean_required')
    assert.match(failed.finding_number, /^FND-/)
    const finding = await one('forge_sanitation_findings', `id=eq.${failed.finding_id}&select=area_id,severity,category`, 'finding')

    assert.deepEqual(finding, { area_id: area, severity: 'major', category: 'cleaning' })
    await ok(startTask(task.id, true), 'reclean start')
    await ok(completeTask(task.id, { signature: SIGNATURE }), 'reclean complete')
    const passed = await ok(verify(task.id, { method: 'visual', result: 'pass' }), 'pass')

    assert.equal(passed.status, 'verified')
    const final = await one('forge_sanitation_tasks', `id=eq.${task.id}&select=status,reclean_count`, 'final task')

    assert.deepEqual(final, { status: 'verified', reclean_count: 1 })
    assert.match(asPostgres(`update public.forge_sanitation_tasks set notes = 'x' where id = '${task.id}'`, true), /verified cleaning task can't be changed/)
    assert.match(asPostgres(`update public.forge_sanitation_verifications set notes = 'x' where task_id = '${task.id}'`, true), /kept as recorded/)
    console.log('ok - verification: independent verifier, ATP reading, reclean with a finding, pass stays verified')

    // Cancel and archive.
    await fails(rpc('forge_sanitation_task_cancel', { ...actor, p_task_id: tunnelTask.id, p_reason: 'x' }), /not yet completed/, 'cancel closed task')
    const oneOff = await ok(rpc('forge_sanitation_task_create', { ...actor, p_data: { area_id: plainArea, title: `${TAG} Spill clean-up` } }), 'one-off task')

    await fails(rpc('forge_sanitation_task_cancel', { ...actor, p_task_id: oneOff, p_reason: ' ' }), /why/, 'cancel without reason')
    await ok(rpc('forge_sanitation_task_cancel', { ...actor, p_task_id: oneOff, p_reason: 'Done by contractor' }), 'cancel')
    await fails(rpc('forge_sanitation_chemical_archive', { ...actor, p_id: sanitizer }), /Schedules still use/, 'archive chemical in use')
    await ok(rpc('forge_sanitation_schedule_archive', { ...actor, p_id: future }), 'archive schedule')
    console.log('ok - one-off tasks, cancelling with a reason, archiving')

    // Compressed air.
    await fails(rpc('forge_sanitation_air_request', { ...actor, p_data: { location_id: LOCATION } }), /which area/, 'no area')
    const request1 = await ok(rpc('forge_sanitation_air_request', { ...actor, p_data: { location_id: LOCATION, area_description: `${TAG} Head house rafters`, equipment_status_confirmed: true } }), 'air request')

    assert.match(request1.request_number, /^CAIR-\d{4}-\d{6}$/)
    await fails(air(request1.id, 'complete'), /Only an approved/, 'complete before approval')
    await fails(air(request1.id, 'approve'), /1910\.272\(j\)\(3\)/, 'approve without ignition checks')
    await ok(air(request1.id, 'approve', { ignition_sources_addressed: true, other_ignition_controlled: true }), 'approve')
    await fails(air(request1.id, 'verify'), /Only completed/, 'verify before complete')
    await ok(air(request1.id, 'complete', { note: 'Blown down top to bottom' }), 'complete air')
    await ok(air(request1.id, 'verify'), 'verify air')
    assert.match(asPostgres(`update public.forge_sanitation_air_requests set reason = 'x' where id = '${request1.id}'`, true), /verified compressed-air request can't be changed/)
    const request2 = await ok(rpc('forge_sanitation_air_request', { ...actor, p_data: { area_id: plainArea } }), 'air request 2')

    await fails(air(request2.id, 'deny'), /why/, 'deny without reason')
    await ok(air(request2.id, 'deny', { note: 'Vacuum instead' }), 'deny')
    console.log('ok - compressed air: ignition checks to approve, deny with a reason, complete then verify')

    // Guards and access.
    assert.match(asPostgres(`insert into public.forge_sanitation_tasks (organization_id, task_number, location_id, title, due_at) values ('${ORG}', 'X', '${LOCATION}', 'x', now())`), /only through the Sanitation workflow/)
    assert.match(asPostgres(`delete from public.forge_sanitation_tasks where id = '${tunnelTask.id}'`, true), /can't be deleted/)
    assert.match(
      asPostgres(`insert into public.forge_sanitation_chemicals (organization_id, chemical_id) values ('${ORG}', '${chem.other}')`, true),
      /same company/
    )
    assert.match(
      asPostgres(`update public.forge_sanitation_schedules set location_id = '${OTHER_LOCATION}' where id = '${noVerify}'`, true),
      /same company/
    )
    const signedIn = await signIn('admin@forge2.local')

    for (const table of ['forge_sanitation_schedules', 'forge_sanitation_tasks', 'forge_sanitation_verifications', 'forge_sanitation_chemicals', 'forge_sanitation_air_requests']) {
      const anon = await rest(table, 'select=id&limit=1', { token: ANON_KEY })
      const user = await rest(table, 'select=id&limit=1', { token: signedIn.access_token })

      assert.ok(anon.status >= 400 || (Array.isArray(anon.data) && anon.data.length === 0), table + ' anon')
      assert.ok(user.status >= 400 || (Array.isArray(user.data) && user.data.length === 0), table + ' signed in')
    }
    const blocked = await rpc('forge_sanitation_generate_due', { ...actor, p_location_ids: null, p_now: new Date().toISOString() }, { token: signedIn.access_token })

    assert.ok(blocked.status >= 400, 'signed-in users cannot call workflow functions')
    console.log('ok - guards: workflow only, no deletes, one company, no direct access')

    const keys = await ok(rest('forge_permission_registry', 'permission_key=in.(sanitation.clean,sanitation.verify)&select=permission_key&order=permission_key'), 'permissions')

    assert.deepEqual(keys.map(key => key.permission_key), ['sanitation.clean', 'sanitation.verify'])
    const supervisor = await ok(
      rest('forge_tenant_role_permissions', 'select=scope,forge_tenant_roles!inner(role_key),forge_permission_registry!inner(permission_key)&forge_tenant_roles.role_key=eq.supervisor&forge_permission_registry.permission_key=eq.sanitation.verify'),
      'supervisor grant'
    )

    assert.equal(supervisor[0]?.scope, 'location')
    console.log('ok - permissions and grants')
  } finally {
    psql(
      `begin; set local session_replication_role = replica;
       create temp table t_sched on commit drop as select id from public.forge_sanitation_schedules where organization_id = '${ORG}' and title like '${TAG}%';
       create temp table t_tasks on commit drop as select id from public.forge_sanitation_tasks where organization_id = '${ORG}' and (title like '${TAG}%' or schedule_id in (select id from t_sched));
       create temp table t_air on commit drop as select id from public.forge_sanitation_air_requests where organization_id = '${ORG}' and (area_description like '${TAG}%');
       create temp table t_chem on commit drop as select s.id from public.forge_sanitation_chemicals s join public.forge_chemicals c on c.id = s.chemical_id where c.product_name like '${TAG}%';
       create temp table t_areas on commit drop as select id from public.forge_sanitation_areas where organization_id = '${ORG}' and name like '${TAG}%';
       create temp table t_zones on commit drop as select id from public.forge_sanitation_zones where organization_id = '${ORG}' and name like '${TAG}%';
       create temp table t_find on commit drop as select id from public.forge_sanitation_findings where organization_id = '${ORG}' and (area_id in (select id from t_areas));
       delete from public.forge_sanitation_activity where subject_id in (select id from t_sched union all select id from t_tasks union all select id from t_air union all select id from t_chem
         union all select id from t_areas union all select id from t_zones union all select id from t_find);
       delete from public.forge_sanitation_verifications where task_id in (select id from t_tasks);
       delete from public.forge_sanitation_findings where id in (select id from t_find);
       delete from public.forge_sanitation_tasks where id in (select id from t_tasks);
       delete from public.forge_sanitation_schedules where id in (select id from t_sched);
       delete from public.forge_sanitation_air_requests where id in (select id from t_air);
       delete from public.forge_sanitation_chemicals where id in (select id from t_chem);
       delete from public.forge_chemicals where product_name like '${TAG}%';
       delete from public.forge_sanitation_areas where id in (select id from t_areas);
       delete from public.forge_sanitation_zones where id in (select id from t_zones);
       commit;`
    )
  }

  console.log('\nport-s30b sanitation database checks passed')
}

main().catch(error => {
  console.error(error)
  process.exit(1)
})
