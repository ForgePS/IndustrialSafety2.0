/**
 * Port slice 28d database checks: Safety Supplies settings for reminders and the monthly department report; the
 * Import Center's supply types (valid types, dependents, removing an imported item, reversing imported stock); the
 * reminder log (one row per person, subject, stage and due date; service role only); the 1.0 copy's cutover module.
 * Run: node apps/web/tests/port-s28d-supply-reports-db.cjs   (needs Docker for the local database)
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
const ADMIN = '20000000-0000-4000-8000-000000000001'
const USER = '20000000-0000-4000-8000-000000000002'
const PERSON = '60000000-0000-4000-8000-000000003002'
const RUN = Date.now().toString().slice(-7)
const TAG = `DB-S28D ${RUN}`
const CODE = `S8D${RUN}`
const SIGNATURE = 'data:image/png;base64,iVBORw0KGgo='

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

  assert.ok(
    result.status >= 400,
    label + ' should fail but returned ' + result.status + ' ' + JSON.stringify(result.data)
  )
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
  execFileSync(
    'docker',
    ['exec', '-i', DB_CONTAINER, 'psql', '-U', 'supabase_admin', '-d', 'postgres', '-qAt', '-v', 'ON_ERROR_STOP=1'],
    { input: sql, encoding: 'utf8', stdio: ['pipe', 'pipe', 'ignore'] }
  )

/** Run SQL as postgres (triggers fire); `workflow` turns the supply workflow flag on first. Returns 'ok' or the error. */
const asPostgres = (sql, workflow) => {
  try {
    execFileSync('docker', ['exec', '-i', DB_CONTAINER, 'psql', '-U', 'postgres', '-qAt', '-v', 'ON_ERROR_STOP=1'], {
      input: `begin; ${workflow ? "select set_config('forge.supply_workflow', 'on', true);" : ''} ${sql}; rollback;`,
      encoding: 'utf8',
      stdio: ['pipe', 'pipe', 'pipe']
    })

    return 'ok'
  } catch (error) {
    return String(error.stderr || error.message)
  }
}

const actor = { p_organization_id: ORG, p_actor_user_id: ADMIN }
const roomSave = data =>
  rpc('forge_supply_location_save', {
    ...actor,
    p_supply_location_id: null,
    p_data: { location_id: LOCATION, ...data, name: `${TAG} ${data.name}` }
  })
const itemSave = data =>
  rpc('forge_supply_item_save', { ...actor, p_item_id: null, p_data: { ...data, name: `${TAG} ${data.name}` } })
const receive = data => rpc('forge_supply_receive', { ...actor, p_data: data })
const settings = data => rpc('forge_supply_save_settings', { ...actor, p_data: data })
const settingsNow = () =>
  JSON.parse(psql(`select row_to_json(s) from public.forge_supply_settings_for('${ORG}') s;`).trim())
const num = value => (value === null || value === undefined ? null : Number(value))
const onHand = async (itemId, roomId) => {
  const rows = await ok(
    rest(
      'forge_supply_stock',
      `item_id=eq.${itemId}&supply_location_id=eq.${roomId}&variant_id=is.null&select=on_hand`
    ),
    'stock'
  )

  return rows[0] ? num(rows[0].on_hand) : null
}
const removeItem = (itemId, user = ADMIN) =>
  rpc('forge_supply_item_remove_imported', { p_organization_id: ORG, p_actor_user_id: user, p_item_id: itemId })
const reverseReceipt = movementId =>
  rpc('forge_supply_receipt_remove_imported', {
    p_organization_id: ORG,
    p_actor_user_id: ADMIN,
    p_movement_id: movementId
  })

/** A job of the type that created these records (rows recorded as created), finished and then rolling back. */
const rollingBackJob = async (type, table, ids, rollbackClass = 'reversible') => {
  const jobId = await ok(
    rpc('forge_import_create_job', {
      ...actor,
      p_data: {
        import_type: type,
        file_name: `${TAG} ${type}.csv`,
        headers: ['A'],
        scan_verdict: 'clean',
        scan_engine: 'forge-builtin-1'
      }
    }),
    'job ' + type
  )

  await ok(
    rpc('forge_import_stage', {
      ...actor,
      p_job_id: jobId,
      p_mapping: { A: type === 'supply_items' ? 'name' : 'item' },
      p_options: { duplicate_mode: 'skip' },
      p_rows: ids.map((_, index) => ({
        row_number: index + 2,
        raw: { A: String(index) },
        mapped: { name: String(index) },
        problems: [],
        warnings: [],
        operation: 'create'
      }))
    }),
    'stage ' + type
  )
  await ok(
    rpc('forge_import_transition', { ...actor, p_job_id: jobId, p_action: 'start', p_note: null }),
    'start ' + type
  )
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
        p_rollback_class: rollbackClass,
        p_error: null
      }),
      'record row'
    )
  }

  await ok(
    rpc('forge_import_transition', { ...actor, p_job_id: jobId, p_action: 'finish', p_note: null }),
    'finish ' + type
  )

  return jobId
}

const beginRollback = jobId =>
  ok(rpc('forge_import_begin_rollback', { ...actor, p_job_id: jobId, p_reason: 'Test' }), 'begin rollback')

async function main() {
  if (!API_URL || !SERVICE_ROLE_KEY || !ANON_KEY)
    throw new Error('Set the Supabase URL and keys (see docs/LOCAL_DEVELOPMENT.md).')

  const user = await signIn('user@forge2.local')
  const hadSettings =
    psql(`select count(*) from public.forge_supply_settings where organization_id = '${ORG}';`).trim() === '1'
  const originalSettings = psql(`select row_to_json(s) from public.forge_supply_settings_for('${ORG}') s;`).trim()
  let reportId = null
  let otherReportId = null

  try {
    // -----------------------------------------------------------------------
    // Settings: reminders, PPE warning days, the monthly department report
    // -----------------------------------------------------------------------
    const defaults = JSON.parse(
      psql(`select row_to_json(s) from public.forge_supply_settings_for('${OTHER_ORG}') s;`).trim()
    )

    assert.equal(defaults.reminders_enabled, true, 'reminders on by default')
    assert.equal(defaults.ppe_replacement_warning_days, 30)
    assert.equal(defaults.monthly_department_report, false)
    assert.equal(defaults.monthly_report_id, null)

    reportId = psql(
      `insert into public.forge_saved_reports (organization_id, owner_user_id, report_key, name, params, visibility)
       values ('${ORG}', '${ADMIN}', 'supplies.department_usage', '${TAG} monthly', '{"preset":"last_month"}', 'organization') returning id;`
    )
      .trim()
      .split('\n')[0]

    {
      otherReportId = psql(
        `insert into public.forge_saved_reports (organization_id, owner_user_id, report_key, name, params)
         values ('${OTHER_ORG}', '${ADMIN}', 'supplies.department_usage', '${TAG} other', '{}') returning id;`
      )
        .trim()
        .split('\n')[0]
    }

    await ok(
      settings({
        reminders_enabled: false,
        ppe_replacement_warning_days: 14,
        monthly_department_report: true,
        monthly_report_id: reportId
      }),
      'settings'
    )
    let saved = settingsNow()

    assert.equal(saved.reminders_enabled, false)
    assert.equal(saved.ppe_replacement_warning_days, 14)
    assert.equal(saved.monthly_department_report, true)
    assert.equal(saved.monthly_report_id, reportId)

    await ok(settings({ expiry_warning_days: 45 }), 'settings without the report key')
    saved = settingsNow()
    assert.equal(saved.monthly_report_id, reportId, 'leaving the key out keeps the report')
    assert.equal(saved.ppe_replacement_warning_days, 14, 'leaving a key out keeps its value')

    await fails(settings({ ppe_replacement_warning_days: 0 }), /.+/, 'PPE warning days under 1')
    await fails(settings({ ppe_replacement_warning_days: 366 }), /.+/, 'PPE warning days over 365')
    if (otherReportId)
      await fails(settings({ monthly_report_id: otherReportId }), /.+/, "another company's saved report")

    await ok(settings({ monthly_report_id: '' }), 'clear the report')
    assert.equal(settingsNow().monthly_report_id, null, 'an empty id clears it')
    await ok(settings({ monthly_report_id: reportId }), 'report again')
    psql(`delete from public.forge_saved_reports where id = '${reportId}';`)
    reportId = null
    assert.equal(settingsNow().monthly_report_id, null, 'deleting the saved report clears the setting')
    console.log('ok - settings: reminders, PPE warning days, monthly report (same company, cleared with the report)')

    // -----------------------------------------------------------------------
    // Import Center: supply types and dependents
    // -----------------------------------------------------------------------
    assert.equal(
      psql(
        `select public.forge_import_type_valid('supply_items')::text || public.forge_import_type_valid('supply_stock')::text;`
      ).trim(),
      'truetrue'
    )
    assert.equal(psql(`select public.forge_import_type_valid('supply_kits')::text;`).trim(), 'false')

    const room = await ok(roomSave({ name: 'Main crib', code: `${CODE}-M` }), 'room')
    const gloves = await ok(itemSave({ name: 'Gloves', inventory_type: 'consumable', unit_of_measure: 'PR' }), 'gloves')
    const vests = await ok(itemSave({ name: 'Vests', inventory_type: 'consumable' }), 'vests')
    const archived = await ok(itemSave({ name: 'Old caps', inventory_type: 'consumable' }), 'caps')
    const eyewash = await ok(
      itemSave({ name: 'Eyewash', inventory_type: 'lot_controlled', expiration_tracking: true }),
      'eyewash'
    )

    assert.equal(psql(`select public.forge_import_dependents('forge_supply_items', '${vests}')::text;`).trim(), '[]')
    await ok(receive({ supply_location_id: room, item_id: gloves, quantity: '5' }), 'gloves received')
    assert.match(
      psql(`select public.forge_import_dependents('forge_supply_items', '${gloves}')::text;`),
      /forge_supply_stock/
    )
    console.log('ok - import types and dependents')

    // -----------------------------------------------------------------------
    // Removing imported items
    // -----------------------------------------------------------------------
    await fails(removeItem(vests), /being rolled back/, 'no import, no removal')
    const itemJob = await rollingBackJob('supply_items', 'forge_supply_items', [vests, gloves, archived])

    await fails(removeItem(vests), /being rolled back/, 'the job must be rolling back')
    await beginRollback(itemJob)
    await ok(rpc('forge_supply_item_archive', { ...actor, p_item_id: archived, p_restore: false }), 'archive caps')
    await fails(removeItem(archived), /archived/, 'archived after the import')
    await fails(removeItem(gloves), /Safety Supplies records use it \(.*stock/, 'stock uses it')
    await ok(removeItem(vests), 'remove vests')
    assert.equal((await ok(rest('forge_supply_items', `id=eq.${vests}&select=id`), 'gone')).length, 0)
    assert.equal(
      psql(
        `select count(*) from public.forge_supply_activity where subject_id = '${vests}' and message like '%import was rolled back';`
      ).trim(),
      '1',
      'the removal is logged'
    )
    await fails(removeItem(eyewash), /being rolled back/, 'only items the job created')
    console.log('ok - imported items: only while rolling back, not archived, nothing using them')

    // -----------------------------------------------------------------------
    // Reversing imported stock
    // -----------------------------------------------------------------------
    const first = await ok(
      receive({
        supply_location_id: room,
        item_id: eyewash,
        quantity: '6',
        lot_number: `${CODE}-L1`,
        expires_on: '2030-01-01'
      }),
      'eyewash lot'
    )
    const second = await ok(
      receive({
        supply_location_id: room,
        item_id: eyewash,
        quantity: '4',
        lot_number: `${CODE}-L2`,
        expires_on: '2030-06-01'
      }),
      'eyewash lot 2'
    )

    assert.equal(await onHand(eyewash, room), 10)
    const stockJob = await rollingBackJob(
      'supply_stock',
      'forge_supply_movements',
      [first.movement_id, second.movement_id],
      'compensating'
    )

    await beginRollback(stockJob)
    await fails(
      reverseReceipt(first.movement_id),
      /moved since it was imported/,
      'a later receipt in the room blocks the earlier one'
    )
    const back = await ok(reverseReceipt(second.movement_id), 'reverse the last receipt')
    const adjust = (
      await ok(rest('forge_supply_movements', `id=eq.${back}&select=kind,quantity,reason,lot_id`), 'adjust')
    )[0]

    assert.deepEqual(
      {
        kind: adjust.kind,
        quantity: num(adjust.quantity),
        reason: adjust.reason,
        lot: adjust.lot_id === second.lot_id
      },
      { kind: 'adjust', quantity: -4, reason: 'Import rolled back', lot: true }
    )
    assert.equal(await onHand(eyewash, room), 6)
    assert.equal(
      psql(
        `select quantity::numeric::text || '|' || status from public.forge_supply_lots where id = '${second.lot_id}';`
      ).trim(),
      '0.0000|depleted'
    )
    await fails(reverseReceipt(back), /Receipt not found/, 'only receipts')
    await fails(
      reverseReceipt(first.movement_id),
      /moved since it was imported/,
      'the reversal itself counts as a later movement'
    )

    const later = await ok(receive({ supply_location_id: room, item_id: gloves, quantity: '2' }), 'gloves again')

    await fails(reverseReceipt(later.movement_id), /being rolled back/, 'stock not from the import')
    console.log(
      'ok - imported stock: reversed by an adjustment, newest first, lot emptied; never past a later movement'
    )

    // -----------------------------------------------------------------------
    // The reminder log and the copy's cutover module
    // -----------------------------------------------------------------------
    const subject = gloves
    const insertLog = (stage, dueKey = '') =>
      `insert into public.forge_supply_notice_log (organization_id, user_id, subject_kind, subject_id, stage, due_key) values ('${ORG}', '${ADMIN}', 'stock', '${subject}', '${stage}', '${dueKey}')`

    psql(`${insertLog('low')};`)
    assert.match(asPostgres(insertLog('low')), /duplicate key/, 'one row per person, subject, stage and due date')
    assert.equal(asPostgres(insertLog('out')), 'ok', 'another stage is another row')
    assert.match(
      asPostgres(
        `insert into public.forge_supply_notice_log (organization_id, user_id, subject_kind, subject_id, stage) values ('${ORG}', '${ADMIN}', 'room', '${subject}', 'low')`
      ),
      /check/,
      'known kinds only'
    )
    assert.match(
      asPostgres(
        `insert into public.forge_supply_notice_log (organization_id, user_id, subject_kind, subject_id, stage) values ('${ORG}', '${ADMIN}', 'stock', '${subject}', 'late')`
      ),
      /check/,
      'known stages only'
    )

    for (const token of [ANON_KEY, user.access_token]) {
      const read = await rest('forge_supply_notice_log', 'select=id&limit=1', { token })

      assert.ok(
        read.status >= 400 || (Array.isArray(read.data) && read.data.length === 0),
        'no direct access to the reminder log'
      )
    }

    const signedRpc = await rpc(
      'forge_supply_item_remove_imported',
      { p_organization_id: ORG, p_actor_user_id: ADMIN, p_item_id: gloves },
      { token: user.access_token }
    )

    assert.ok(signedRpc.status >= 400, 'signed-in users cannot call the import functions')
    assert.match(
      psql(
        `select pg_get_constraintdef(oid) from pg_constraint where conname = 'forge_legacy_module_cutover_module_check';`
      ),
      /'supplies'/
    )
    console.log('ok - reminder log: unique, known kinds and stages, service role only; supplies can be switched over')
  } finally {
    psql(
      `begin; set local session_replication_role = replica;
       create temp table s28_rooms on commit drop as select id from public.forge_supply_locations where organization_id = '${ORG}' and name like '${TAG}%';
       create temp table s28_items on commit drop as select id from public.forge_supply_items where organization_id = '${ORG}' and name like '${TAG}%';
       create temp table s28_jobs on commit drop as select id from public.forge_import_jobs where organization_id = '${ORG}' and file_name like '${TAG}%';
       delete from public.forge_supply_notice_log where subject_id in (select id from s28_items);
       delete from public.forge_import_rows where job_id in (select id from s28_jobs);
       delete from public.forge_import_jobs where id in (select id from s28_jobs);
       delete from public.forge_supply_movements where item_id in (select id from s28_items);
       delete from public.forge_supply_activity where subject_id in (select id from public.forge_supply_lots where item_id in (select id from s28_items));
       delete from public.forge_supply_lots where item_id in (select id from s28_items);
       delete from public.forge_supply_stock where item_id in (select id from s28_items);
       delete from public.forge_supply_activity where organization_id = '${ORG}' and (subject_id in (select id from s28_items union all select id from s28_rooms) or message like '%import was rolled back');
       delete from public.forge_supply_items where id in (select id from s28_items);
       delete from public.forge_supply_locations where id in (select id from s28_rooms);
       delete from public.forge_saved_reports where name like '${TAG}%';
       ${
         hadSettings
           ? `update public.forge_supply_settings s set expiry_warning_days = o.expiry_warning_days, reminders_enabled = o.reminders_enabled, ppe_replacement_warning_days = o.ppe_replacement_warning_days, monthly_department_report = o.monthly_department_report, monthly_report_id = o.monthly_report_id from json_populate_record(null::public.forge_supply_settings, '${originalSettings.replace(/'/g, "''")}') o where s.organization_id = '${ORG}';`
           : `delete from public.forge_supply_settings where organization_id = '${ORG}';`
       }
       delete from public.forge_supply_activity where organization_id = '${ORG}' and subject_kind = 'settings' and created_at > now() - interval '1 hour' and actor_user_id = '${ADMIN}';
       commit;`
    )
  }

  console.log('\nport-s28d supply reports database checks passed')
}

main().catch(error => {
  console.error(error)
  process.exit(1)
})
