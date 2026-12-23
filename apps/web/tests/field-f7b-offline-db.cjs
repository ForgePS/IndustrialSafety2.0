/**
 * Field slice F7b (vehicle inspections, forklift checks, supply requests and equipment problems without a connection),
 * database checks: a resend is recorded once and answered as the first time, even after the first one took the truck
 * out of service; nobody else's id, in this company or another, reads, changes or claims a record; a late check counts
 * for when it was done; late photos go only to the reporter's own report, at most three.
 * Run: node apps/web/tests/field-f7b-offline-db.cjs   (needs Docker for the local database)
 */
const fs = require('fs')
const path = require('path')
const crypto = require('crypto')
const assert = require('node:assert/strict')
const { execFileSync } = require('child_process')

const envPath = path.join(__dirname, '../.env.local')

if (fs.existsSync(envPath)) {
  for (const line of fs.readFileSync(envPath, 'utf8').split(/\r?\n/)) {
    const match = line.match(/^([A-Z0-9_]+)=(.*)$/)

    if (match && !process.env[match[1]]) process.env[match[1]] = match[2]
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
const PERSON = '20000000-0000-4000-8000-000000000600'
const RUN = Date.now().toString().slice(-7)
const TAG = `DB-F7B ${RUN}`
const CODE = `F7B${RUN}`
const HOUR = 3_600_000

const rpc = async (fn, body, key = SERVICE_ROLE_KEY, token = key) => {
  const response = await fetch(`${API_URL}/rest/v1/rpc/${fn}`, { method: 'POST', headers: { apikey: key, Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
  const text = await response.text()

  return { ok: response.ok, status: response.status, data: text ? JSON.parse(text) : null }
}

const psql = sql => execFileSync('docker', ['exec', '-i', DB_CONTAINER, 'psql', '-U', 'supabase_admin', '-d', 'postgres', '-qAt', '-v', 'ON_ERROR_STOP=1'], { input: sql, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] }).trim()

const good = async (promise, label) => {
  const result = await promise

  assert.ok(result.ok, `${label}: ${JSON.stringify(result.data)}`)

  return result.data
}

const refused = async (promise, pattern, label) => {
  const result = await promise

  assert.ok(!result.ok, `${label} should be refused: ${JSON.stringify(result.data)}`)
  assert.match(String(result.data?.message), pattern, label)
}

const results = []
let passed = 0

const check = async (name, fn) => {
  try {
    await fn()
    passed += 1
    results.push('  ok   ' + name)
  } catch (error) {
    results.push('  FAIL ' + name + '\n       ' + error.message)
  }
}

const truck = suffix =>
  psql(`with a as (insert into public.forge_assets (organization_id, asset_number, asset_type, name, status, location_id) values ('${ORG}', '${CODE}-${suffix}', 'equipment', '${TAG} ${suffix}', 'active', '${LOCATION}') returning id)
        insert into public.forge_forklifts (organization_id, asset_id, truck_class, power_source, created_by) select '${ORG}', id, 'I', 'electric', '${ADMIN}' from a returning id;`)

const main = async () => {
  const settings = psql(`select coalesce((select require_authorized_operator::text || ',' || critical_defect_out_of_service::text from public.forge_forklift_settings where organization_id = '${ORG}'), 'none');`)

  psql(`insert into public.forge_forklift_settings (organization_id, require_authorized_operator, critical_defect_out_of_service) values ('${ORG}', false, true)
        on conflict (organization_id) do update set require_authorized_operator = false, critical_defect_out_of_service = true;`)

  const fx = { a: truck('A'), b: truck('B'), meter: truck('M') }

  fx.room = psql(`select set_config('forge.supply_workflow', 'on', false); insert into public.forge_supply_locations (organization_id, location_id, code, name) values ('${ORG}', '${LOCATION}', '${CODE}', '${TAG} room') returning id;`).split('\n').pop()
  fx.item = psql(`select set_config('forge.supply_workflow', 'on', false); insert into public.forge_supply_items (organization_id, item_number, name) values ('${ORG}', '${CODE}', '${TAG} gloves') returning id;`).split('\n').pop()
  fx.qr = psql(`insert into public.forge_qr_codes (organization_id, qr_number, name, target_type, target_id, default_action, access_mode, created_by)
                select '${ORG}', '${CODE}', '${TAG}', 'asset', asset_id, 'scan_menu', 'signed_in', '${ADMIN}' from public.forge_forklifts where id = '${fx.a}' returning id;`)

  const items = JSON.parse(psql(`select json_agg(json_build_object('id', id, 'critical', critical)) from public.forge_forklift_check_items where (organization_id is null or organization_id = '${ORG}') and archived_at is null and (power_sources is null or 'electric' = any (power_sources));`))
  const answers = bad => items.map(item => (item.id === bad ? { item_id: item.id, answer: 'defect', note: 'Broken' } : { item_id: item.id, answer: 'ok' }))
  const critical = items.find(item => item.critical).id

  const record = (truckId, id, extra = {}) =>
    rpc('forge_forklift_record_check', { p_organization_id: ORG, p_forklift_id: truckId, p_operator_personnel_id: PERSON, p_actor_user_id: USER, p_hour_meter: null, p_answers: answers(), p_notes: null, p_source: 'app', p_qr_code_id: null, p_check_id: id, p_performed_at: null, ...extra })

  const request = (id, extra = {}, actor = USER, org = ORG) =>
    rpc('forge_supply_request_submit', { p_organization_id: org, p_actor_user_id: actor, p_data: { id, source: 'app', supply_location_id: fx.room, requester_kind: 'employee', personnel_id: PERSON, lines: [{ item_id: fx.item, quantity: '2' }], ...extra } })

  try {
    const failed = crypto.randomUUID()

    await check('a failed check takes the truck out once; five more sends get the same answer and change nothing', async () => {
      const first = await good(record(fx.a, failed, { p_answers: answers(critical) }), 'first')

      assert.deepEqual([first.check_id, first.result, first.out_of_service, first.defects], [failed, 'fail', true, 1])
      for (const again of await Promise.all(Array.from({ length: 5 }, () => record(fx.a, failed, { p_answers: answers(critical) })))) assert.deepEqual(await good(again, 'again'), first)
      assert.equal(psql(`select (select count(*) from public.forge_forklift_checks where forklift_id = '${fx.a}') || '|' || (select count(*) from public.forge_forklift_defects where forklift_id = '${fx.a}') || '|' ||
        (select count(*) from public.forge_asset_status_history h join public.forge_forklifts f on f.asset_id = h.asset_id where f.id = '${fx.a}' and h.to_status = 'out_of_service');`), '1|1|1')
    })

    await check('a new check on a truck that went out of service meanwhile is refused', () => refused(record(fx.a, crypto.randomUUID()), /out of service/, 'new check'))

    await check('the same check sent ten times at once is recorded once', async () => {
      const id = crypto.randomUUID()

      for (const answer of await Promise.all(Array.from({ length: 10 }, () => record(fx.b, id)))) assert.equal((await good(answer, 'send')).check_id, id)
      assert.equal(psql(`select count(*) from public.forge_forklift_checks where forklift_id = '${fx.b}';`), '1')
    })

    await check('a check’s id is no use to another person, on another truck or in another company', async () => {
      await refused(record(fx.a, failed, { p_actor_user_id: ADMIN }), /could not be saved/, 'another person')
      await refused(record(fx.a, failed, { p_actor_user_id: null }), /could not be saved/, 'nobody')
      await refused(record(fx.b, failed), /could not be saved/, 'another truck')
      await refused(record(fx.a, failed, { p_organization_id: OTHER_ORG }), /not found/i, 'another company')
      assert.equal(psql(`select performed_by_user_id || '|' || organization_id from public.forge_forklift_checks where id = '${failed}';`), `${USER}|${ORG}`)
    })

    await check('a late check counts for when it was done, and its hours are compared with the readings before it', async () => {
      const at = ms => new Date(Date.now() - ms).toISOString()
      const newer = crypto.randomUUID()
      const older = crypto.randomUUID()

      await good(record(fx.meter, newer, { p_hour_meter: 120, p_performed_at: at(HOUR) }), 'an hour ago')
      await good(record(fx.meter, older, { p_hour_meter: 110, p_performed_at: at(30 * HOUR) }), 'yesterday, arriving later')
      await refused(record(fx.meter, crypto.randomUUID(), { p_hour_meter: 100, p_performed_at: at(0) }), /lower than the last reading/, 'lower now')
      assert.equal(psql(`select round(extract(epoch from now() - performed_at) / 3600) from public.forge_forklift_checks where id = '${older}';`), '30')
      assert.equal(psql(`select reading::int from public.forge_asset_meter_readings r join public.forge_forklifts f on f.asset_id = r.asset_id where f.id = '${fx.meter}' order by recorded_at desc limit 1;`), '120')
    })

    await check('a time in the future or long ago is not believed', async () => {
      for (const p_performed_at of [new Date(Date.now() + 5 * HOUR).toISOString(), '2020-01-01T00:00:00Z']) {
        const id = crypto.randomUUID()

        await good(record(fx.b, id, { p_performed_at }), p_performed_at)
        assert.equal(psql(`select performed_at > now() - interval '5 minutes' and performed_at <= now() from public.forge_forklift_checks where id = '${id}';`), 't')
      }
    })

    const asked = crypto.randomUUID()

    await check('a supply request sent ten times at once is made once', async () => {
      const made = await Promise.all((await Promise.all(Array.from({ length: 10 }, () => request(asked)))).map(answer => good(answer, 'send')))

      assert.equal(new Set(made.map(answer => answer.request_number)).size, 1)
      assert.equal(psql(`select count(*) || '|' || (select count(*) from public.forge_supply_request_lines where request_id = '${asked}') from public.forge_supply_requests where supply_location_id = '${fx.room}';`), '1|1')
    })

    await check('a request’s id is no use to another person or company, and a station request can’t choose one', async () => {
      await refused(request(asked, {}, ADMIN), /could not be saved/, 'another person')
      await refused(request(asked, {}, ADMIN, OTHER_ORG), /could not be saved/, 'another company')
      assert.notEqual((await good(request(asked, {}, null), 'nobody signed in')).id, asked, 'the id is ignored without a signed-in person')
      assert.equal(psql(`select requested_by || '|' || organization_id from public.forge_supply_requests where id = '${asked}';`), `${USER}|${ORG}`)
    })

    await check('an item no longer offered is refused, but a request already made is still answered', async () => {
      psql(`select set_config('forge.supply_workflow', 'on', false); update public.forge_supply_items set allow_requests = false where id = '${fx.item}';`)
      await refused(request(crypto.randomUUID()), /can't be requested here/, 'new request')
      assert.equal((await good(request(asked), 'resend')).id, asked)
    })

    const report = crypto.randomUUID()
    const photo = (extra = {}) => rpc('forge_qr_issue_add_photo', { p_organization_id: ORG, p_report_id: report, p_actor_user_id: USER, p_photo_id: crypto.randomUUID(), p_storage_path: `${ORG}/qr_issue/${fx.qr}/${crypto.randomUUID()}`, p_file_name: 'a.png', p_content_type: 'image/png', p_size_bytes: 10, ...extra })

    await check('late photos: the reporter’s own report only, three at most, even all at once', async () => {
      psql(`insert into public.forge_qr_issue_reports (id, organization_id, qr_code_id, target_type, target_id, asset_id, title, description, priority, reporter_user_id, photos)
            select '${report}', '${ORG}', '${fx.qr}', 'asset', asset_id, asset_id, '${TAG}', 'Leak', 'medium', '${USER}', '[]' from public.forge_forklifts where id = '${fx.a}';`)
      assert.equal(await good(photo({ p_actor_user_id: ADMIN }), 'another person'), 'refused')
      assert.equal(await good(photo({ p_actor_user_id: null }), 'nobody'), 'refused')
      assert.equal(await good(photo({ p_organization_id: OTHER_ORG }), 'another company'), 'refused')

      const saved = await Promise.all((await Promise.all(Array.from({ length: 6 }, () => photo()))).map(answer => good(answer, 'photo')))

      assert.deepEqual(saved.sort(), ['full', 'full', 'full', 'saved', 'saved', 'saved'])
      assert.equal(psql(`select jsonb_array_length(photos) || '|' || (select count(*) from public.forge_qr_issue_uploads where report_id = '${report}') from public.forge_qr_issue_reports where id = '${report}';`), '3|3')
    })

    await check('a DVIR and a report keep the phone’s id: a second row with it is impossible', () => {
      for (const table of ['forge_fleet_dvirs', 'forge_qr_issue_reports', 'forge_qr_issue_uploads']) assert.equal(psql(`select count(*) from pg_constraint where conrelid = 'public.${table}'::regclass and contype = 'p' and pg_get_constraintdef(oid) = 'PRIMARY KEY (id)';`), '1', table)
    })

    await check('receipts take the four new kinds and still no online-only one', () => {
      const add = kind => psql(`begin; insert into public.forge_field_sync_receipts (item_key, organization_id, kind, claim_id) values ('${crypto.randomBytes(32).toString('hex')}', '${ORG}', '${kind}', gen_random_uuid()); rollback;`)

      for (const kind of ['dvir.submit', 'forklift.check', 'supply.request', 'equipment.problem']) add(kind)
      assert.throws(() => add('asset.service_status'))
    })

    await check('signed-in and anonymous callers can’t call the functions', async () => {
      const signedIn = await (await fetch(`${API_URL}/auth/v1/token?grant_type=password`, { method: 'POST', headers: { apikey: ANON_KEY, 'Content-Type': 'application/json' }, body: JSON.stringify({ email: 'user@forge2.local', password: 'ForgeDev2!' }) })).json()

      assert.ok(signedIn.access_token)

      for (const token of [signedIn.access_token, ANON_KEY]) {
        for (const [fn, body] of [
          ['forge_forklift_record_check', { p_organization_id: ORG, p_forklift_id: fx.b, p_operator_personnel_id: PERSON, p_actor_user_id: USER, p_hour_meter: null, p_answers: [], p_check_id: failed }],
          ['forge_supply_request_submit', { p_organization_id: ORG, p_actor_user_id: USER, p_data: { id: asked } }],
          ['forge_qr_issue_add_photo', { p_organization_id: ORG, p_report_id: report, p_actor_user_id: USER, p_photo_id: crypto.randomUUID(), p_storage_path: 'x', p_file_name: 'x', p_content_type: 'image/png', p_size_bytes: 1 }]
        ]) assert.ok([401, 403, 404].includes((await rpc(fn, body, ANON_KEY, token)).status), fn)
      }
    })
  } finally {
    psql(`set session_replication_role = replica;
      delete from public.forge_qr_issue_uploads where qr_code_id = '${fx.qr}';
      delete from public.forge_qr_issue_reports where qr_code_id = '${fx.qr}';
      delete from public.forge_qr_codes where id = '${fx.qr}';
      delete from public.forge_supply_request_events where request_id in (select id from public.forge_supply_requests where supply_location_id = '${fx.room}');
      delete from public.forge_supply_request_lines where request_id in (select id from public.forge_supply_requests where supply_location_id = '${fx.room}');
      delete from public.forge_supply_requests where supply_location_id = '${fx.room}';
      delete from public.forge_supply_items where id = '${fx.item}';
      delete from public.forge_supply_locations where id = '${fx.room}';
      delete from public.forge_forklift_defects where forklift_id in ('${fx.a}', '${fx.b}', '${fx.meter}');
      delete from public.forge_forklift_activity where forklift_id in ('${fx.a}', '${fx.b}', '${fx.meter}');
      delete from public.forge_forklift_checks where forklift_id in ('${fx.a}', '${fx.b}', '${fx.meter}');
      delete from public.forge_forklifts where id in ('${fx.a}', '${fx.b}', '${fx.meter}');
      delete from public.forge_asset_meter_readings where asset_id in (select id from public.forge_assets where asset_number like '${CODE}%');
      delete from public.forge_asset_status_history where asset_id in (select id from public.forge_assets where asset_number like '${CODE}%');
      delete from public.forge_asset_activity where asset_id in (select id from public.forge_assets where asset_number like '${CODE}%');
      delete from public.forge_assets where asset_number like '${CODE}%';
      ${settings === 'none' ? `delete from public.forge_forklift_settings where organization_id = '${ORG}';` : `update public.forge_forklift_settings set require_authorized_operator = ${settings.split(',')[0]}, critical_defect_out_of_service = ${settings.split(',')[1]} where organization_id = '${ORG}';`}`)
  }

  console.log(results.join('\n'))
  console.log(`\n${passed}/${results.length} passed`)
  if (passed !== results.length) process.exit(1)
}

main().catch(error => {
  console.log(results.join('\n'))
  console.error(error)
  process.exit(1)
})
