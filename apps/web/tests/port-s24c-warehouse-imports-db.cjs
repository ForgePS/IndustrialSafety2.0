/**
 * Port slice 24c / 24d (Warehouse Safety): database contract checks for rack and dock imports and for collisions.
 * 24c: the two import types are accepted; forge_import_dependents knows racks and docks; forge_warehouse_rack_remove_imported
 * and forge_warehouse_dock_remove_imported refuse a record not created by an import being rolled back, and one with an
 * inspection, damage, a dock check or a QR code; they remove one that has nothing, keeping its activity with a last
 * "removed" entry; no access for signed-in or anonymous users.
 * 24d: damage records its cause (unknown by default) and a forklift only for a forklift impact; a forklift with no
 * cause is a forklift impact; another company's forklift is refused (in the function and by the company guard); a bad
 * cause is refused; cause and forklift are fixed once recorded.
 * Run: node apps/web/tests/port-s24c-warehouse-imports-db.cjs   (needs Docker for the local database)
 */
const fs = require('fs')
const path = require('path')
const crypto = require('crypto')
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
const TAG = `DB-S24c ${RUN}`

async function request(pathname, options = {}) {
  const token = options.token || SERVICE_ROLE_KEY
  const response = await fetch(API_URL + pathname, {
    method: options.method || 'GET',
    headers: { apikey: options.apikey || (options.token ? ANON_KEY : SERVICE_ROLE_KEY), Authorization: 'Bearer ' + token, 'Content-Type': 'application/json', Prefer: 'return=representation' },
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

const rest = (table, query = '') => request('/rest/v1/' + table + (query ? '?' + query : ''))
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

/** Run SQL as supabase_admin in the local database (test setup and clean-up only). */
const psql = sql => execFileSync('docker', ['exec', '-i', DB_CONTAINER, 'psql', '-U', 'supabase_admin', '-d', 'postgres', '-qAt', '-v', 'ON_ERROR_STOP=1'], { input: sql, encoding: 'utf8', stdio: ['pipe', 'pipe', 'ignore'] })

/** Run SQL as postgres and return the error text (or 'ok'). */
const sqlError = sql => {
  try {
    execFileSync('docker', ['exec', '-i', DB_CONTAINER, 'psql', '-U', 'postgres', '-qAt', '-v', 'ON_ERROR_STOP=1'], { input: sql, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] })

    return 'ok'
  } catch (error) {
    return String(error.stderr || error.message)
  }
}

const actor = { p_organization_id: ORG, p_actor_user_id: ADMIN }
const saveRack = (label, extra = {}) => ok(rpc('forge_warehouse_rack_save', { ...actor, p_rack_id: null, p_data: { location_id: LOCATION, label: `${TAG} ${label}`, ...extra } }), 'rack ' + label)
const saveDock = (door, extra = {}) => ok(rpc('forge_warehouse_dock_save', { ...actor, p_dock_id: null, p_data: { location_id: LOCATION, door_number: `${TAG} ${door}`, leveler_type: 'none', ...extra } }), 'dock ' + door)
const removeRack = (rackId, user = ADMIN) => rpc('forge_warehouse_rack_remove_imported', { p_organization_id: ORG, p_actor_user_id: user, p_rack_id: rackId })
const removeDock = dockId => rpc('forge_warehouse_dock_remove_imported', { p_organization_id: ORG, p_actor_user_id: ADMIN, p_dock_id: dockId })

/** A job of the type that created these records (rows recorded as created), finished and then rolling back. */
const rollingBackJob = async (type, table, ids) => {
  const jobId = await ok(
    rpc('forge_import_create_job', { ...actor, p_data: { import_type: type, file_name: `${TAG} ${type}.csv`, headers: ['A'], scan_verdict: 'clean', scan_engine: 'forge-builtin-1' } }),
    'job ' + type
  )

  await ok(
    rpc('forge_import_stage', {
      ...actor,
      p_job_id: jobId,
      p_mapping: { A: 'label' },
      p_options: { duplicate_mode: 'skip' },
      p_rows: ids.map((_, index) => ({ row_number: index + 2, raw: { A: String(index) }, mapped: { label: String(index) }, problems: [], warnings: [], operation: 'create' }))
    }),
    'stage ' + type
  )
  await ok(rpc('forge_import_transition', { ...actor, p_job_id: jobId, p_action: 'start', p_note: null }), 'start ' + type)
  const rows = await ok(rest('forge_import_rows', `job_id=eq.${jobId}&select=id&order=row_number`), 'rows')

  for (const [index, row] of rows.entries()) {
    await ok(
      rpc('forge_import_record_row', {
        p_organization_id: ORG,
        p_job_id: jobId,
        p_row_id: row.id,
        p_outcome: 'created',
        p_target_table: table,
        p_target_id: ids[index],
        p_before: null,
        p_after: { id: ids[index] },
        p_rollback_class: 'reversible',
        p_error: null
      }),
      'record row'
    )
  }

  await ok(rpc('forge_import_transition', { ...actor, p_job_id: jobId, p_action: 'finish', p_note: null }), 'finish ' + type)

  return jobId
}

const beginRollback = jobId => ok(rpc('forge_import_begin_rollback', { ...actor, p_job_id: jobId, p_reason: 'Test' }), 'begin rollback')

const qr = (type, targetId, n) =>
  psql(
    `begin; set local session_replication_role = replica;
     insert into public.forge_qr_codes (organization_id, qr_number, name, target_type, target_id, default_action) values ('${ORG}', '${TAG}-Q${n}', '${TAG} QR ${n}', '${type}', '${targetId}', 'scan_menu');
     commit;`
  )

const damageItem = (extra = {}) => ({ component: 'upright', severity: 'green', description: `${TAG} scrape`, ...extra })

async function main() {
  if (!API_URL || !SERVICE_ROLE_KEY || !ANON_KEY) throw new Error('Set the Supabase URL and keys (see docs/LOCAL_DEVELOPMENT.md).')

  const user = await signIn('user@forge2.local')

  try {
    // -----------------------------------------------------------------------
    // 24c: types and dependents
    // -----------------------------------------------------------------------
    for (const type of ['warehouse_racks', 'warehouse_docks']) {
      assert.equal(psql(`select public.forge_import_type_valid('${type}');`).trim(), 't', type)
    }

    const [clean, inspected, damaged, withQr] = [await saveRack('clean'), await saveRack('inspected'), await saveRack('damaged'), await saveRack('qr')]
    const [dockClean, dockChecked, dockQr] = [await saveDock('D1'), await saveDock('D2'), await saveDock('D3')]

    await ok(
      rpc('forge_warehouse_rack_inspect', {
        ...actor,
        p_rack_id: inspected,
        p_data: { kind: 'internal', checklist: { plaque: 'yes', plumb: 'yes', beams: 'yes', locks: 'yes', anchors: 'yes', braces: 'yes', decking: 'yes', loads: 'yes', flue: 'yes', protection: 'yes' } },
        p_damage: []
      }),
      'inspect'
    )
    await ok(rpc('forge_warehouse_report_damage', { ...actor, p_rack_id: damaged, p_via: 'report', p_item: damageItem() }), 'damage')
    qr('warehouse_rack', withQr, 1)
    qr('warehouse_dock', dockQr, 2)
    await ok(
      rpc('forge_warehouse_dock_check', {
        ...actor,
        p_dock_id: dockChecked,
        p_data: { operation: 'loading', trailer_number: `${TAG} T1`, tractor_attached: true, answers: { restraint: 'yes', trailer_floor: 'yes', lights: 'yes', area_clear: 'yes' } }
      }),
      'dock check'
    )

    const deps = await ok(rpc('forge_import_dependents', { p_table: 'forge_warehouse_racks', p_id: inspected, p_ignore: [] }), 'rack dependents')

    assert.ok(deps.some(item => item.table === 'forge_warehouse_rack_inspections' && item.count === 1), JSON.stringify(deps))
    assert.deepEqual(await ok(rpc('forge_import_dependents', { p_table: 'forge_warehouse_racks', p_id: clean, p_ignore: [] }), 'none'), [])
    const dockDeps = await ok(rpc('forge_import_dependents', { p_table: 'forge_warehouse_docks', p_id: dockChecked, p_ignore: [] }), 'dock dependents')

    assert.ok(dockDeps.some(item => item.table === 'forge_warehouse_dock_checks'))
    console.log('ok - import types valid; dependents of racks and docks')

    // -----------------------------------------------------------------------
    // 24c: removing imported racks and docks
    // -----------------------------------------------------------------------
    await fails(removeRack(clean), /Only a rack added by an import that is being rolled back/, 'rack not from an import')
    await fails(removeDock(dockClean), /Only a dock door added by an import that is being rolled back/, 'dock not from an import')
    const rackJob = await rollingBackJob('warehouse_racks', 'forge_warehouse_racks', [clean, inspected, damaged, withQr])
    const dockJob = await rollingBackJob('warehouse_docks', 'forge_warehouse_docks', [dockClean, dockChecked, dockQr])

    await fails(removeRack(clean), /Only a rack added by an import that is being rolled back/, 'job finished but not rolling back')
    await beginRollback(rackJob)
    await beginRollback(dockJob)
    await fails(removeRack(inspected), /It has been inspected/, 'inspected rack')
    await fails(removeRack(damaged), /Damage is recorded on it/, 'damaged rack')
    await fails(removeRack(withQr), /It has a QR code/, 'rack with a QR code')
    await fails(removeDock(dockChecked), /Dock checks are recorded at it/, 'checked dock')
    await fails(removeDock(dockQr), /It has a QR code/, 'dock with a QR code')
    await ok(removeRack(clean), 'remove the clean rack')
    await ok(removeDock(dockClean), 'remove the clean dock')
    assert.equal((await ok(rest('forge_warehouse_racks', `id=eq.${clean}&select=id`), 'rack gone')).length, 0)
    assert.equal((await ok(rest('forge_warehouse_docks', `id=eq.${dockClean}&select=id`), 'dock gone')).length, 0)
    const history = await ok(rest('forge_warehouse_activity', `subject_id=eq.${clean}&select=action,message&order=created_at`), 'history kept')

    assert.deepEqual(
      history.map(item => item.action),
      ['created', 'removed']
    )
    assert.match(history[1].message, /removed: its import was rolled back/)
    await fails(removeRack(clean), /Rack not found/, 'remove twice')
    // Racks and docks still have no delete path outside the workflow.
    assert.match(sqlError(`delete from public.forge_warehouse_racks where id = '${inspected}';`), /Warehouse Safety workflow/)
    console.log('ok - imported racks and docks removed only while rolling back and only with nothing on them; history kept')

    for (const [fn, body] of [
      ['forge_warehouse_rack_remove_imported', { p_organization_id: ORG, p_actor_user_id: USER, p_rack_id: inspected }],
      ['forge_warehouse_dock_remove_imported', { p_organization_id: ORG, p_actor_user_id: USER, p_dock_id: dockChecked }],
      ['forge_import_dependents', { p_table: 'forge_warehouse_racks', p_id: inspected, p_ignore: [] }]
    ]) {
      await fails(rpc(fn, body, { token: user.access_token }), /permission denied|not find/, `${fn} as a signed-in user`)
      await fails(rpc(fn, body, { token: ANON_KEY, apikey: ANON_KEY }), /permission denied|not find/, `${fn} as anon`)
    }

    console.log('ok - no access for signed-in or anonymous users')

    // -----------------------------------------------------------------------
    // 24d: collisions
    // -----------------------------------------------------------------------
    const forklift = await ok(rpc('forge_forklift_create', { ...actor, p_data: { name: `${TAG} FL`, location_id: LOCATION, truck_class: 'I', power_source: 'electric' } }), 'forklift')
    const otherForklift = await ok(
      rpc('forge_forklift_create', { p_organization_id: OTHER_ORG, p_actor_user_id: null, p_data: { name: `${TAG} other FL`, location_id: OTHER_LOCATION, truck_class: 'I', power_source: 'electric' } }),
      'other company forklift'
    )
    const hit = await saveRack('collisions')
    const report = item => rpc('forge_warehouse_report_damage', { ...actor, p_rack_id: hit, p_via: 'report', p_item: damageItem(item) })
    const damageRow = async id => (await ok(rest('forge_warehouse_rack_damage', `id=eq.${id}&select=cause,forklift_id`), 'damage row'))[0]

    assert.deepEqual(await damageRow(await ok(report({}), 'no cause')), { cause: 'unknown', forklift_id: null })
    assert.deepEqual(await damageRow(await ok(report({ cause: 'product_handling' }), 'handling')), { cause: 'product_handling', forklift_id: null })
    assert.deepEqual(await damageRow(await ok(report({ forklift_id: forklift }), 'forklift, no cause')), { cause: 'forklift_impact', forklift_id: forklift })
    const impact = await ok(report({ cause: 'forklift_impact', forklift_id: forklift, severity: 'amber' }), 'forklift impact')

    assert.deepEqual(await damageRow(impact), { cause: 'forklift_impact', forklift_id: forklift })
    await fails(report({ cause: 'other_vehicle', forklift_id: forklift }), /only for a forklift impact/, 'forklift with another cause')
    await fails(report({ cause: 'meteor' }), /Choose what caused the damage/, 'bad cause')
    await fails(report({ cause: 'forklift_impact', forklift_id: otherForklift }), /isn't one of this company's/, 'another company forklift')
    // The inspection path reads them too.
    const inspection = await ok(
      rpc('forge_warehouse_rack_inspect', {
        ...actor,
        p_rack_id: hit,
        p_data: { kind: 'internal', checklist: { plaque: 'yes', plumb: 'no', beams: 'yes', locks: 'yes', anchors: 'yes', braces: 'yes', decking: 'yes', loads: 'yes', flue: 'yes', protection: 'yes' } },
        p_damage: [damageItem({ cause: 'other_vehicle' })]
      }),
      'inspection with a cause'
    )

    assert.equal((await ok(rest('forge_warehouse_rack_damage', `inspection_id=eq.${inspection}&select=cause`), 'inspection damage'))[0].cause, 'other_vehicle')
    // Recorded damage keeps its cause and forklift; the company guard refuses another company's forklift.
    assert.match(sqlError(`select set_config('forge.warehouse_workflow', 'on', false); update public.forge_warehouse_rack_damage set cause = 'unknown' where id = '${impact}';`), /Recorded damage can't be changed/)
    assert.match(sqlError(`select set_config('forge.warehouse_workflow', 'on', false); update public.forge_warehouse_rack_damage set forklift_id = null where id = '${impact}';`), /Recorded damage can't be changed/)
    assert.match(
      sqlError(
        `select set_config('forge.warehouse_workflow', 'on', false); insert into public.forge_warehouse_rack_damage (organization_id, rack_id, component, severity, description, reported_on, cause, forklift_id) values ('${ORG}', '${hit}', 'beam', 'green', 'x', current_date, 'forklift_impact', '${otherForklift}');`
      ),
      /same company/
    )
    assert.match(sqlError(`select set_config('forge.warehouse_workflow', 'on', false); insert into public.forge_warehouse_rack_damage (organization_id, rack_id, component, severity, description, reported_on, cause, forklift_id) values ('${ORG}', '${hit}', 'beam', 'green', 'x', current_date, 'unknown', '${forklift}');`), /forklift_cause_check/)
    const activity = await ok(rest('forge_warehouse_activity', `subject_id=eq.${impact}&select=message,metadata`), 'impact activity')

    assert.match(activity[0].message, /\(forklift impact\)/)
    assert.equal(activity[0].metadata.forklift_id, forklift)
    console.log('ok - collisions: cause, forklift only for a forklift impact, same company, fixed once recorded')
    void crypto
  } finally {
    psql(
      `begin; set local session_replication_role = replica;
       create temp table c_jobs on commit drop as select id from public.forge_import_jobs where organization_id = '${ORG}' and file_name like '${TAG}%';
       create temp table c_racks on commit drop as
         select id from public.forge_warehouse_racks where organization_id = '${ORG}' and label like '${TAG}%'
         union select target_id from public.forge_import_rows where job_id in (select id from c_jobs) and target_table = 'forge_warehouse_racks';
       create temp table c_docks on commit drop as
         select id from public.forge_warehouse_docks where organization_id = '${ORG}' and door_number like '${TAG}%'
         union select target_id from public.forge_import_rows where job_id in (select id from c_jobs) and target_table = 'forge_warehouse_docks';
       create temp table c_damage on commit drop as select id from public.forge_warehouse_rack_damage where rack_id in (select id from c_racks);
       create temp table c_checks on commit drop as select id from public.forge_warehouse_dock_checks where dock_id in (select id from c_docks);
       create temp table c_trucks on commit drop as select f.id, f.asset_id from public.forge_forklifts f join public.forge_assets a on a.id = f.asset_id where a.name like '${TAG}%';
       delete from public.forge_import_journal where job_id in (select id from c_jobs);
       delete from public.forge_import_rows where job_id in (select id from c_jobs);
       delete from public.forge_import_jobs where id in (select id from c_jobs);
       delete from public.forge_warehouse_activity where rack_id in (select id from c_racks) or subject_id in (select id from c_racks union all select id from c_docks union all select id from c_damage union all select id from c_checks);
       delete from public.forge_warehouse_notice_log where subject_id in (select id from c_racks union all select id from c_damage union all select id from c_checks);
       delete from public.forge_warehouse_rack_damage where id in (select id from c_damage);
       delete from public.forge_warehouse_rack_inspections where rack_id in (select id from c_racks);
       delete from public.forge_warehouse_dock_checks where id in (select id from c_checks);
       delete from public.forge_qr_codes where organization_id = '${ORG}' and name like '${TAG}%';
       delete from public.forge_warehouse_racks where id in (select id from c_racks);
       delete from public.forge_warehouse_docks where id in (select id from c_docks);
       delete from public.forge_forklift_activity where forklift_id in (select id from c_trucks);
       delete from public.forge_forklifts where id in (select id from c_trucks);
       delete from public.forge_asset_activity where asset_id in (select asset_id from c_trucks);
       delete from public.forge_asset_status_history where asset_id in (select asset_id from c_trucks);
       delete from public.forge_assets where id in (select asset_id from c_trucks);
       commit;`
    )
  }

  console.log('\nport-s24c warehouse imports and collisions database checks passed')
}

main().catch(error => {
  console.error(error)
  process.exit(1)
})
