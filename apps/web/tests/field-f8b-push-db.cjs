/**
 * Field slice F8b (push notifications), database checks:
 * - only the server can see or change phones, or call the functions;
 * - a phone belongs to one person, who can have it on for several companies; the last one to turn it on has it;
 * - an in-app notice adds one push row for someone with a phone on in that company, and none otherwise; a problem there
 *   never undoes the notice;
 * - claiming: emergencies first, no row twice, nothing too old, already read or replaced by a newer emergency message.
 *
 * Everything is rolled back, except the race, which cleans up. Run from apps/web:
 *   SUPABASE_DB_CONTAINER=<container> node tests/field-f8b-push-db.cjs
 */
const { execFileSync, spawn } = require('child_process')
const fs = require('fs')
const path = require('path')
const assert = require('node:assert/strict')

const envPath = path.join(__dirname, '../.env.local')

if (fs.existsSync(envPath)) {
  for (const line of fs.readFileSync(envPath, 'utf8').split(/\r?\n/)) {
    const match = line.match(/^([A-Z0-9_]+)=(.*)$/)

    if (match && !process.env[match[1]]) process.env[match[1]] = match[2]
  }
}

const CONTAINER = process.env.SUPABASE_DB_CONTAINER || 'supabase_db_forge-industrial-safety-2-0'
const ORG = '20000000-0000-4000-8000-000000000100'
const ORG2 = '20000000-0000-4000-8000-0000000f8b02'
const ANN = '20000000-0000-4000-8000-000000000001'
const BEN = '20000000-0000-4000-8000-000000000002'
const KEY = 'B' + 'a'.repeat(86)
const AUTH = 'c'.repeat(22)
const args = ['exec', '-i', CONTAINER, 'psql', '-U', 'postgres', '-d', 'postgres', '-v', 'ON_ERROR_STOP=1', '-q', '-t', '-A']
const run = sql => execFileSync('docker', args, { input: sql, stdio: ['pipe', 'pipe', 'pipe'] }).toString().trim()

/** In a transaction that is rolled back, with a second company Ann belongs to. */
const inside = sql =>
  run(`begin;
    delete from public.forge_push_subscriptions;
    update public.forge_notification_deliveries set status = 'skipped' where channel = 'push' and status = 'pending';
    insert into public.organizations (id, name, slug, status, created_by) values ('${ORG2}', 'PW-F8B two', 'pw-f8b-two', 'active', '${ANN}');
    insert into public.organization_memberships (organization_id, user_id, is_active) values ('${ORG2}', '${ANN}', true) on conflict do nothing;
    ${sql}
    rollback;`)

const url = name => `https://fcm.googleapis.com/fcm/send/pw-f8b-${name}`
const on = (user, name, { org = ORG, replaces = null, key = KEY } = {}) => `do $t$ begin perform public.forge_push_subscribe('${org}', '${user}', '${url(name)}', '${KEY}', '${AUTH}', '${key}', ${replaces ? `'${url(replaces)}'` : 'null'}); end $t$;`
const phones = `select coalesce(string_agg(right(endpoint, 1) || ':' || right(user_id::text, 1) || ':' || right(organization_id::text, 2), ',' order by endpoint, organization_id), 'none') from public.forge_push_subscriptions;`

/** A notice as every module writes it: an event, then its in-app and email rows. */
const notice = (n, { users = [ANN], module = 'corrective_actions', type = 'assigned', org = ORG, resource = 'null', age = '0 seconds', audience = 'customer', actor = `'${ANN}'` } = {}) => {
  const id = `00000000-0000-4000-8000-0000000f8${String(n).padStart(3, '0')}`

  return `
    insert into public.forge_notification_events (id, organization_id, source_module, event_type, visibility, resource_type, resource_id, actor_user_id, title, created_at, payload)
    values ('${id}', '${org}', '${module}', '${type}', '${audience}', 'thing', ${resource}, ${actor}, 'n${n}', now() - interval '${age}', '{"is_drill": true}');
    insert into public.forge_notification_deliveries (event_id, organization_id, recipient_user_id, recipient_audience, channel, status, title, body, created_at)
    select '${id}', '${org}', u::uuid, '${audience}', c, case c when 'in_app' then 'sent' else 'pending' end, 'n${n}', 'private', now() from unnest(array[${users.map(user => `'${user}'`)}]) u, unnest(array['in_app', 'email']) c;
    update public.forge_notification_deliveries set created_at = now() - interval '${age}' where event_id = '${id}';`
}

const pushes = `select coalesce(string_agg(e.title || ':' || right(d.recipient_user_id::text, 1) || ':' || d.status || coalesce(':' || d.last_error, ''), ',' order by e.title, d.recipient_user_id), 'none') from public.forge_notification_deliveries d join public.forge_notification_events e on e.id = d.event_id where d.channel = 'push' and e.id::text like '00000000-0000-4000-8000-0000000f8%';`
const claim = (limit = 10, id = 'null') => `select 'claimed ' || coalesce(string_agg(right(event_id::text, 3), ',' order by n), 'none') from (select event_id, row_number() over () n from public.forge_push_claim(${limit}, ${id})) c;`
const refused = (sql, pattern) => assert.throws(() => inside(sql), error => pattern.test(String(error.stderr)))

let passed = 0
let failed = 0

const check = async (label, work) => {
  try {
    await work()
    passed++
    console.log('ok   ' + label)
  } catch (error) {
    failed++
    console.log('FAIL ' + label + '\n     ' + String(error.stderr || error.stack || error).slice(0, 1200))
  }
}

const main = async () => {
  await check('nobody but the server can see phones or call the functions', () => {
    for (const role of ['anon', 'authenticated']) {
      refused(`set local role ${role}; select * from public.forge_push_subscriptions;`, /permission denied/)
      refused(`set local role ${role}; insert into public.forge_push_subscriptions (organization_id, user_id, endpoint, p256dh, auth, server_key) values ('${ORG}', '${ANN}', '${url('a')}', '${KEY}', '${AUTH}', '${KEY}');`, /permission denied/)
      refused(`set local role ${role}; select * from public.forge_push_claim(1, null);`, /permission denied/)
      refused(`set local role ${role}; ${on(ANN, 'a')}`, /permission denied/)
    }

    assert.equal(inside(`set local role service_role; ${on(ANN, 'a')} ${phones} ${claim()}`), 'a:1:00\nclaimed none')
    assert.equal(run(`select relrowsecurity from pg_class where oid = 'public.forge_push_subscriptions'::regclass;`), 't')
  })

  await check('only an active member, an HTTPS address and well-formed keys', () => {
    refused(on(BEN, 'a', { org: ORG2 }), /Not an active member/)
    refused(`update public.organization_memberships set is_active = false where user_id = '${BEN}'; ${on(BEN, 'a')}`, /Not an active member/)
    const insert = (endpoint, key = KEY) => `insert into public.forge_push_subscriptions (organization_id, user_id, endpoint, p256dh, auth, server_key) values ('${ORG}', '${ANN}', '${endpoint}', '${key}', '${AUTH}', '${KEY}');`

    for (const endpoint of ['http://fcm.googleapis.com/x', 'https://a@b/x', 'https://host', 'x']) refused(insert(endpoint), /check constraint/)
    refused(insert(url('a'), 'short'), /check constraint/)
  })

  await check('a phone has one owner: the last person to turn it on', () => {
    assert.equal(inside(`${on(ANN, 'a')} ${on(ANN, 'a', { org: ORG2 })} ${phones} ${on(BEN, 'a')} ${phones}`), 'a:1:00,a:1:02\na:2:00')
  })

  await check('renewing moves every company to the new address, and never touches someone else’s phone', () => {
    assert.equal(inside(`${on(ANN, 'a')} ${on(ANN, 'a', { org: ORG2 })} ${on(ANN, 'b', { replaces: 'a' })} ${phones}`), 'b:1:00,b:1:02')
    assert.equal(inside(`${on(BEN, 'a')} ${on(ANN, 'b', { replaces: 'a' })} ${phones}`), 'a:2:00,b:1:00')
    assert.equal(inside(`${on(ANN, 'a')} ${on(ANN, 'a')} ${phones}`), 'a:1:00')
  })

  await check('at most ten phones a person', () => {
    const many = Array.from({ length: 12 }, (_, n) => `${on(ANN, 'p' + (n + 10))} update public.forge_push_subscriptions set confirmed_at = now() - interval '1 hour' + ${n} * interval '1 minute' where endpoint = '${url('p' + (n + 10))}';`)

    assert.equal(inside(`${many.join('\n')} select count(*), min(endpoint) from public.forge_push_subscriptions;`), `10|${url('p12')}`)
  })

  await check('an in-app notice adds one push for people with a phone on in that company, without its text', () => {
    assert.equal(inside(`${on(ANN, 'a')} ${on(ANN, 'b')} ${notice(1, { users: [ANN, BEN] })} ${pushes}`), 'n1:1:pending')
    assert.equal(inside(`${on(ANN, 'a', { org: ORG2 })} ${notice(1)} ${pushes}`), 'none')
    assert.equal(inside(`${notice(1)} ${pushes}`), 'none')
    assert.equal(inside(`${on(ANN, 'a')} ${notice(1)} select count(*) from public.forge_notification_deliveries where channel = 'push' and body is not null;`), '0')
    assert.equal(inside(`${on(ANN, 'a')} ${notice(1, { audience: 'internal' })} ${pushes}`), 'none', 'help desk staff notices')
  })

  await check('a push problem never undoes the notice', () => {
    assert.equal(inside(`${on(ANN, 'a')} alter table public.forge_notification_deliveries add constraint pw_no_push check (channel <> 'push') not valid; ${notice(1)} select count(*) from public.forge_notification_deliveries where title = 'n1';`), '2')
  })

  await check('claims emergencies first, each row once, one event when asked', () => {
    const set = `${on(ANN, 'a')} ${notice(1, { age: '10 minutes' })} ${notice(2, { module: 'emergency_alerts', type: 'emergency_alert_issued', resource: `'${ORG}'` })} ${notice(3)}`

    assert.equal(inside(`${set} ${claim(2)} ${claim()} ${claim()}`), 'claimed 002,001\nclaimed 003\nclaimed none')
    assert.equal(inside(`${set} ${claim(10, `'00000000-0000-4000-8000-0000000f8003'`)}`), 'claimed 003')
    assert.equal(inside(`${set} select user_id = '${ANN}', attempts, by_person, is_drill, source_module from public.forge_push_claim(1, null);`), 't|1|t|t|emergency_alerts')
    assert.equal(inside(`${set} ${claim()} update public.forge_notification_deliveries set updated_at = now() - interval '3 minutes' where channel = 'push'; ${claim()}`), 'claimed 002,001,003\nclaimed 002,001,003', 'a claim that ran out')
  })

  await check('leaves out what is too old, read, or replaced by a newer emergency message', () => {
    const issued = { module: 'emergency_alerts', type: 'emergency_alert_issued', resource: `'${ORG}'` }

    assert.equal(
      inside(`${on(ANN, 'a')} ${notice(1, { age: '25 hours' })} ${notice(2, { ...issued, age: '3 hours' })} ${notice(3)} update public.forge_notification_deliveries set read_at = now() where title = 'n3' and channel = 'in_app'; ${notice(4, { age: '3 hours' })} ${claim()} ${pushes}`),
      'claimed 004\nn1:1:skipped:Too late to send.,n2:1:skipped:Too late to send.,n3:1:skipped:Already read in the app.,n4:1:pending'
    )
    assert.equal(
      inside(`${on(ANN, 'a')} ${notice(1, { ...issued, age: '5 minutes' })} ${notice(2, { ...issued, type: 'emergency_alert_need_help', age: '4 minutes' })} ${notice(3, { ...issued, type: 'emergency_alert_all_clear' })} ${notice(4, { ...issued, resource: `'${ORG2}'`, age: '5 minutes' })} ${claim()} ${pushes}`),
      'claimed 004,002,003\nn1:1:skipped:Replaced by a newer message.,n2:1:pending,n3:1:pending,n4:1:pending'
    )
    assert.equal(inside(`${on(ANN, 'a')} ${notice(1)} update public.forge_notification_deliveries set attempts = 5, updated_at = now() - interval '3 minutes' where channel = 'push'; ${claim()} ${pushes}`), 'claimed none\nn1:1:failed:Not sent after 5 tries.')
    assert.equal(inside(`${on(ANN, 'a')} ${notice(1, { age: '25 hours' })} ${claim(0)} ${pushes}`), 'claimed none\nn1:1:skipped:Too late to send.', 'a limit of 0 only closes')
  })

  await check('two people turning one phone on at the same moment: one owner', async () => {
    const both = [ANN, BEN].map(user => new Promise((resolve, reject) => {
      const child = spawn('docker', args, { stdio: ['pipe', 'ignore', 'ignore'] })

      child.on('error', reject).on('exit', code => (code ? reject(new Error('psql ' + code)) : resolve()))
      child.stdin.end(`begin; ${on(user, 'race')} select pg_sleep(0.4); commit;`)
    }))

    try {
      await Promise.all(both)
      assert.equal(run(`select count(*), count(distinct user_id) from public.forge_push_subscriptions where endpoint = '${url('race')}';`), '1|1')
    } finally {
      run(`delete from public.forge_push_subscriptions where endpoint = '${url('race')}';`)
    }
  })

  console.log(`\n${passed} passed, ${failed} failed`)
  process.exit(failed ? 1 : 0)
}

main()
