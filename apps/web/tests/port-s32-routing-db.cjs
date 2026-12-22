/**
 * Port slice 32d (Labels & Printing: routing, supplies, analytics, Bluetooth): database contract checks. Groups save
 * with their printers in order; groups, rules, supplies and fallbacks stay in one company; a printer isn't its own
 * fallback; a Bluetooth printer is paired once per company; supplies count down as jobs finish (once a job), set
 * their level and tell the people chosen when it gets worse; print analytics count by company date, location,
 * module and printer; no direct access for signed-in users.
 * Run: node apps/web/tests/port-s32-routing-db.cjs   (needs Docker for the local database)
 */
const assert = require('node:assert/strict')
const { execFileSync } = require('child_process')

const DB_CONTAINER = process.env.SUPABASE_DB_CONTAINER || 'supabase_db_forge-industrial-safety-2-0'
const ORG = '20000000-0000-4000-8000-000000000100'
const OTHER_ORG = '40000000-0000-4000-8000-000000000100'
const ADMIN = '20000000-0000-4000-8000-000000000001'
const TAG = `DBS32D-${Date.now().toString().slice(-7)}`

const psql = sql =>
  execFileSync('docker', ['exec', '-i', DB_CONTAINER, 'psql', '-U', 'supabase_admin', '-d', 'postgres', '-qAt', '-v', 'ON_ERROR_STOP=1'], {
    input: sql,
    encoding: 'utf8',
    stdio: ['pipe', 'pipe', 'pipe']
  }).trim()

const fails = (sql, pattern) => {
  try {
    psql(sql)
  } catch (error) {
    assert.match(String(error.stderr || error.message), pattern)

    return
  }

  assert.fail('expected the statement to be refused: ' + sql.slice(0, 80))
}

function main() {
  const location = psql(`select id from public.locations where organization_id = '${ORG}' order by id limit 1;`)
  const bridge = psql(`insert into public.forge_printer_bridges (organization_id, name, device_id) values ('${ORG}', '${TAG} bridge', '${TAG}') returning id;`)

  const printer = (name, org = ORG, bridgeId = bridge) =>
    psql(
      `insert into public.forge_printers (organization_id, bridge_id, device_identifier, name, enabled, location_id)
       values ('${org}', ${bridgeId ? `'${bridgeId}'` : 'null'}, '${TAG}-${name}', '${TAG} ${name}', true, ${org === ORG ? `'${location}'` : 'null'}) returning id;`
    )

  const [a, b, c] = ['a', 'b', 'c'].map(name => printer(name))
  const otherBridge = psql(`insert into public.forge_printer_bridges (organization_id, name, device_id) values ('${OTHER_ORG}', '${TAG} bridge', '${TAG}-x') returning id;`)
  const foreign = printer('foreign', OTHER_ORG, otherBridge)

  const job = (printerId, fields = {}) =>
    psql(
      `insert into public.forge_print_jobs (organization_id, printer_id, bridge_id, label_name, width_in, height_in, dpi, copies, source_module, location_id, created_at, queued_at)
       values ('${ORG}', '${printerId}', '${bridge}', '${TAG} job', 2, 1, 300, ${fields.copies || 1}, ${fields.module ? `'${fields.module}'` : 'null'},
         ${fields.location === null ? 'null' : `'${location}'`}, ${fields.at ? `'${fields.at}'` : 'now()'}, ${fields.at ? `'${fields.at}'` : 'now()'}) returning id;`
    )

  const finish = (id, status = 'COMPLETED', extra = '') =>
    psql(`update public.forge_print_jobs set status = 'PRINTING', started_at = queued_at + interval '10 seconds' where id = '${id}';
          update public.forge_print_jobs set status = '${status}', ${status === 'FAILED' ? "failed_at = started_at + interval '20 seconds', error_code = 'OUT_OF_MEDIA'" : "completed_at = started_at + interval '20 seconds'"}${extra} where id = '${id}';`)

  try {
    // Groups ------------------------------------------------------------------
    const group = psql(`select public.forge_printer_group_save('${ORG}', null, '${TAG} group', '${location}', true, array['${b}', '${a}']::uuid[], '${ADMIN}');`)

    assert.equal(psql(`select string_agg(printer_id::text, ',' order by position) from public.forge_printer_group_members where group_id = '${group}';`), `${b},${a}`)
    psql(`select public.forge_printer_group_save('${ORG}', '${group}', '${TAG} group 2', null, false, array['${a}', '${c}', '${b}']::uuid[], '${ADMIN}');`)
    assert.equal(psql(`select name || ' ' || enabled || ' ' || (location_id is null) from public.forge_printer_groups where id = '${group}';`), `${TAG} group 2 false true`)
    assert.equal(psql(`select string_agg(position::text, ',' order by position) from public.forge_printer_group_members where group_id = '${group}';`), '1,2,3')
    fails(`select public.forge_printer_group_save('${ORG}', '${group}', 'x', null, true, array[]::uuid[], '${ADMIN}');`, /needs a printer/)
    fails(`select public.forge_printer_group_save('${OTHER_ORG}', '${group}', 'x', null, true, array['${a}']::uuid[], '${ADMIN}');`, /wasn't found/)
    fails(`select public.forge_printer_group_save('${ORG}', '${group}', 'x', null, true, array['${a}', '${foreign}']::uuid[], '${ADMIN}');`, /another company/)
    assert.equal(psql(`select count(*) from public.forge_printer_group_members where group_id = '${group}';`), '3', 'a refused save changes nothing')
    console.log('ok - groups save with their printers in order')

    // Rules and fallbacks -----------------------------------------------------
    psql(`insert into public.forge_print_routing_rules (organization_id, name, priority, printer_id) values ('${ORG}', '${TAG} rule', 10, '${a}');`)
    psql(`insert into public.forge_print_routing_rules (organization_id, name, group_id, source_module) values ('${ORG}', '${TAG} group rule', '${group}', 'equipment');`)
    fails(`insert into public.forge_print_routing_rules (organization_id, name, printer_id, group_id) values ('${ORG}', '${TAG} both', '${a}', '${group}');`, /check/)
    fails(`insert into public.forge_print_routing_rules (organization_id, name) values ('${ORG}', '${TAG} neither');`, /check/)
    fails(`insert into public.forge_print_routing_rules (organization_id, name, printer_id) values ('${ORG}', '${TAG} foreign', '${foreign}');`, /another company/)
    fails(`insert into public.forge_print_routing_rules (organization_id, name, priority, printer_id) values ('${ORG}', '${TAG} high', 5000, '${a}');`, /check/)
    fails(`insert into public.forge_print_routing_rules (organization_id, name, group_id) values ('${OTHER_ORG}', '${TAG} theirs', '${group}');`, /another company/)
    psql(`update public.forge_printers set fallback_printer_id = '${b}' where id = '${a}';`)
    fails(`update public.forge_printers set fallback_printer_id = '${a}' where id = '${a}';`, /check/)
    fails(`update public.forge_printers set fallback_printer_id = '${foreign}' where id = '${a}';`, /another company/)
    psql(`delete from public.forge_printers where id = '${c}';`)
    assert.equal(psql(`select string_agg(position::text, ',' order by position) from public.forge_printer_group_members where group_id = '${group}';`), '1,3', 'a deleted printer leaves its group')
    console.log('ok - rules, groups and fallbacks stay in one company')

    // Bluetooth ---------------------------------------------------------------
    const pair = name =>
      `insert into public.forge_printers (organization_id, device_identifier, bluetooth_saved_id, name, transport_type, connection_type, enabled)
       values ('${ORG}', '${TAG}-own', '${TAG}-own', '${TAG} ${name}', 'BRADY_WEB_BLUETOOTH', 'BLUETOOTH_BLE', true) returning id;`
    const paired = psql(pair('Brady'))

    fails(pair('Brady again'), /forge_printers_bluetooth_uidx|duplicate/)
    psql(`update public.forge_printers set archived_at = now() where id = '${paired}';`)
    psql(pair('Brady repaired'))
    console.log('ok - a Bluetooth printer is paired once per company')

    // Supplies ----------------------------------------------------------------
    const supply = psql(
      `insert into public.forge_print_supplies (organization_id, printer_id, supply_type, name, starting_quantity, estimated_remaining, warning_threshold, critical_threshold, alert_user_ids)
       values ('${ORG}', '${a}', 'LABELS', '${TAG} labels', 100, 60, 50, 15, array['${ADMIN}', '30000000-0000-4000-8000-00000000dead']::uuid[]) returning id;`
    )
    const all = psql(
      `insert into public.forge_print_supplies (organization_id, all_printers, supply_type, name, starting_quantity, estimated_remaining) values ('${ORG}', true, 'PAPER', '${TAG} paper', 500, 500) returning id;`
    )
    const toner = psql(
      `insert into public.forge_print_supplies (organization_id, printer_id, supply_type, name, starting_quantity, estimated_remaining, warning_threshold, critical_threshold) values ('${ORG}', '${a}', 'TONER', '${TAG} toner', 10, 10, 2, 1) returning id;`
    )
    const level = id => psql(`select alert_level || ' ' || estimated_remaining || ' ' || units_consumed from public.forge_print_supplies where id = '${id}';`)
    const told = () => psql(`select count(*) from public.forge_notification_events where resource_id = '${supply}';`)

    assert.equal(level(supply), 'NONE 60 0')
    fails(`update public.forge_print_supplies set critical_threshold = 70 where id = '${supply}';`, /check/)
    fails(`insert into public.forge_print_supplies (organization_id, printer_id, supply_type, name, starting_quantity, estimated_remaining) values ('${ORG}', '${foreign}', 'LABELS', '${TAG} x', 1, 1);`, /another company/)

    const first = job(a, { copies: 15 })

    finish(first, 'SENT_TO_PRINTER')
    assert.equal(level(supply), 'LOW 45 15')
    assert.equal(level(all), 'NONE 485 15', 'company-wide supplies count every printer')
    assert.equal(level(toner), 'NONE 10 0', 'toner isn’t used label by label')
    assert.equal(told(), '1')
    assert.equal(
      psql(`select string_agg(recipient_user_id::text || ' ' || link_path || ' ' || channel, ',') from public.forge_notification_deliveries d join public.forge_notification_events e on e.id = d.event_id where e.resource_id = '${supply}';`),
      `${ADMIN} /printing/supplies in_app`,
      'only active members of the company are told'
    )

    finish(job(a, { copies: 5 }))
    assert.equal(told(), '1', 'no new alert while the level stays the same')
    finish(job(a, { copies: 30 }))
    assert.equal(level(supply), 'CRITICAL 10 50')
    finish(job(a, { copies: 99 }), 'FAILED')
    assert.equal(level(supply), 'CRITICAL 10 50', 'failed jobs use nothing')
    finish(job(b, { copies: 50 }))
    assert.equal(level(supply), 'CRITICAL 10 50', 'another printer’s jobs use nothing')
    finish(job(a, { copies: 40 }))
    assert.equal(level(supply), 'EMPTY 0 90')
    assert.equal(told(), '3')
    psql(`update public.forge_print_supplies set estimated_remaining = 100, units_consumed = 0, last_replaced_at = now() where id = '${supply}';`)
    assert.equal(level(supply), 'NONE 100 0', 'a new roll clears the alert')
    console.log('ok - supplies count down, set their level and tell people')

    // Analytics ---------------------------------------------------------------
    const zone = 'America/Chicago'
    const report = (from, to, extra = '') => JSON.parse(psql(`select public.forge_print_analytics('${ORG}', '${from}', '${to}', '${zone}'${extra})::text;`))

    psql(`delete from public.forge_print_jobs where organization_id = '${ORG}' and label_name = '${TAG} job';`)
    // 23:30 Chicago on 1 Dec is 05:30 UTC on 2 Dec: it counts on 1 Dec.
    finish(job(a, { copies: 3, module: 'equipment', at: '2026-12-02T05:30:00Z' }))
    finish(job(a, { copies: 2, module: 'loto', at: '2026-12-02T15:00:00Z' }), 'FAILED')
    finish(job(b, { copies: 4, module: 'equipment', at: '2026-12-03T15:00:00Z' }))
    finish(job(b, { copies: 1, module: 'equipment', at: '2026-12-03T16:00:00Z', location: null }))
    finish(job(b, { copies: 9, at: '2026-12-10T15:00:00Z' }))

    const before = report('2026-12-01', '2026-12-03')
    const mine = report('2026-12-01', '2026-12-03', `, array['${location}']::uuid[]`)

    // Other people's jobs in the test company may share these dates; count only the change from ours.
    assert.ok(before.jobs >= 4)
    assert.equal(mine.days.find(row => row.date === '2026-12-01')?.labels >= 3, true, 'a late-evening job counts on its company date')
    const ours = JSON.parse(
      psql(`select public.forge_print_analytics('${ORG}', '2026-12-01', '2026-12-03', '${zone}', array['${location}']::uuid[], null, '${a}')::text;`)
    )

    assert.equal(ours.jobs, 2)
    assert.equal(ours.completed, 1)
    assert.equal(ours.failed, 1)
    assert.equal(ours.labels, 3)
    assert.equal(Math.round(ours.print_seconds), 20)
    assert.ok(ours.queue_seconds > 0, 'the wait is reported (the job trigger stamps the start, so it isn’t 10 s here)')
    assert.deepEqual(ours.errors, [{ code: 'OUT_OF_MEDIA', count: 1 }])
    assert.deepEqual(
      ours.days.map(row => [row.date, row.jobs, row.labels, row.failed]),
      [
        ['2026-12-01', 1, 3, 0],
        ['2026-12-02', 1, 0, 1]
      ]
    )
    assert.deepEqual(ours.printers.map(row => [row.name, row.jobs, row.failed, row.labels]), [[`${TAG} a`, 2, 1, 3]])

    const equipment = JSON.parse(
      psql(`select public.forge_print_analytics('${ORG}', '2026-12-01', '2026-12-03', '${zone}', array['${location}']::uuid[], 'equipment', '${b}')::text;`)
    )

    assert.equal(equipment.jobs, 1, 'a location filter leaves out jobs with no location')
    assert.equal(equipment.labels, 4)
    const empty = JSON.parse(psql(`select public.forge_print_analytics('${ORG}', '2026-12-01', '2026-12-03', '${zone}', array[]::uuid[])::text;`))

    assert.equal(empty.jobs, 0, 'no locations means nothing')
    assert.deepEqual([empty.modules, empty.days, empty.errors, empty.printers], [[], [], [], []])
    console.log('ok - analytics count by company date, location, module and printer')

    // Access ------------------------------------------------------------------
    for (const table of ['forge_printer_groups', 'forge_printer_group_members', 'forge_print_routing_rules', 'forge_print_supplies']) {
      assert.equal(psql(`select has_table_privilege('authenticated', 'public.${table}', 'select')::text;`), 'false', table)
      assert.equal(psql(`select has_table_privilege('anon', 'public.${table}', 'select')::text;`), 'false', table)
      assert.equal(psql(`select relrowsecurity::text from pg_class where oid = 'public.${table}'::regclass;`), 'true', table)
    }

    for (const fn of ['forge_printer_group_save(uuid,uuid,text,uuid,boolean,uuid[],uuid)', 'forge_print_analytics(uuid,date,date,text,uuid[],text,uuid)']) {
      assert.equal(psql(`select has_function_privilege('authenticated', 'public.${fn}', 'execute')::text;`), 'false', fn)
      assert.equal(psql(`select has_function_privilege('anon', 'public.${fn}', 'execute')::text;`), 'false', fn)
    }

    console.log('ok - no direct access')
  } finally {
    psql(
      `delete from public.forge_notification_events where organization_id = '${ORG}' and resource_type = 'print_supply' and title like 'Print supply%'
         and resource_id in (select id from public.forge_print_supplies where name like '${TAG}%');
       delete from public.forge_print_supplies where name like '${TAG}%';
       delete from public.forge_print_routing_rules where name like '${TAG}%';
       delete from public.forge_printer_groups where name like '${TAG}%';
       delete from public.forge_print_jobs where label_name = '${TAG} job';
       delete from public.forge_printers where name like '${TAG}%';
       delete from public.forge_printer_bridges where name like '${TAG}%';`
    )
  }

  console.log('\nport-s32 routing database checks passed')
}

main()
