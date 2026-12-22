/**
 * Port slice 31a (Calendar): database contract checks. 1.0's eight starting categories once per company, category
 * names unique among the active ones, the checks on an event's times, repeats and text, the company guard (location,
 * category and task must be the company's own), archiving a category taking it off its events, no direct access for
 * signed-in users, and the permissions, roles and menu entry. Every check runs in a transaction that is rolled back.
 * Run: node apps/web/tests/port-s31-calendar-db.cjs   (needs Docker for the local database)
 */
const assert = require('node:assert/strict')
const { execFileSync } = require('child_process')

const DB_CONTAINER = process.env.SUPABASE_DB_CONTAINER || 'supabase_db_forge-industrial-safety-2-0'
const ORG = '20000000-0000-4000-8000-000000000100'
const LOCATION = '20000000-0000-4000-8000-000000000300'
const OTHER_ORG = '40000000-0000-4000-8000-000000000100'
const OTHER_LOCATION = '40000000-0000-4000-8000-000000000300'

/** Runs SQL as the database owner in a transaction that is rolled back, and returns its last value, or throws the database's message. */
function sql(text) {
  try {
    const out = execFileSync('docker', ['exec', '-i', DB_CONTAINER, 'psql', '-X', '-U', 'postgres', '-d', 'postgres', '-v', 'ON_ERROR_STOP=1', '-q', '-At'], {
      input: `begin;\n${text};\nrollback;\n`,
      encoding: 'utf8',
      stdio: ['pipe', 'pipe', 'pipe']
    })

    return out.trim().split('\n').pop()
  } catch (error) {
    throw new Error(String(error.stderr || error.message).replace(/^.*collation.*$\n?|^(DETAIL|HINT):.*$\n?/gm, '').trim())
  }
}

const fails = (text, pattern, label) => assert.throws(() => sql(text), pattern, label)
const q = value => `'${String(value).replace(/'/g, "''")}'`

const event = (columns = {}) => {
  const row = { organization_id: ORG, title: 'DB-S31 meeting', starts_at: '2027-03-01T15:00:00Z', ends_at: '2027-03-01T16:00:00Z', ...columns }
  const keys = Object.keys(row)

  return `insert into public.forge_calendar_events (${keys.join(', ')}) values (${keys.map(key => (row[key] === null ? 'null' : typeof row[key] === 'number' || typeof row[key] === 'boolean' ? String(row[key]) : q(row[key]))).join(', ')}) returning id`
}

const groups = []
const group = (name, run) => groups.push([name, run])

group('1.0\'s eight starting categories, once per company', () => {
  const fresh = `delete from public.forge_calendar_events where organization_id = ${q(ORG)}; delete from public.forge_calendar_categories where organization_id = ${q(ORG)}`

  assert.equal(sql(`${fresh}; select public.forge_calendar_default_categories(${q(ORG)})`), '8')
  assert.equal(sql(`${fresh}; select public.forge_calendar_default_categories(${q(ORG)}); select public.forge_calendar_default_categories(${q(ORG)})`), '0', 'not twice')
  assert.equal(
    sql(`${fresh}; select public.forge_calendar_default_categories(${q(ORG)}); update public.forge_calendar_categories set archived_at = now() where organization_id = ${q(ORG)}; select public.forge_calendar_default_categories(${q(ORG)})`),
    '0',
    'archiving them all does not bring them back (1.0 did)'
  )
  assert.equal(
    sql(`${fresh}; select public.forge_calendar_default_categories(${q(ORG)}); select string_agg(name || ' ' || color, ', ' order by sort_order) from public.forge_calendar_categories where organization_id = ${q(ORG)}`),
    'General #696cff, Meeting #03c3ec, Training #71dd37, Inspection #ffab00, Safety #ff3e1d, Compliance #8592a3, Maintenance #233446, Deadline #e83e8c'
  )
})

group('category names and colors', () => {
  const add = name => `insert into public.forge_calendar_categories (organization_id, name, color) values (${q(ORG)}, ${q(name)}, '#123456')`

  fails(`${add('DB-S31 Drills')}; ${add('db-s31 drills ')}`, /forge_calendar_categories_name_key/, 'one active name, whatever the case')
  assert.equal(sql(`${add('DB-S31 Drills')}; update public.forge_calendar_categories set archived_at = now() where name = 'DB-S31 Drills'; ${add('DB-S31 Drills')}; select count(*) from public.forge_calendar_categories where name = 'DB-S31 Drills'`), '2', 'an archived name can be used again')
  fails(`insert into public.forge_calendar_categories (organization_id, name, color) values (${q(ORG)}, 'x', 'red')`, /check constraint/)
  fails(`insert into public.forge_calendar_categories (organization_id, name, color) values (${q(ORG)}, ' ', '#123456')`, /check constraint/)
  fails(`${add('DB-S31 Move')}; update public.forge_calendar_categories set organization_id = ${q(OTHER_ORG)} where name = 'DB-S31 Move'`, /stays with its company/)
})

group('event times, repeats and text', () => {
  assert.match(sql(event({ repeat: 'weekly', repeat_until: '2027-06-30', repeat_count: 10, location_id: LOCATION })), /^[0-9a-f-]{36}$/)
  fails(event({ ends_at: '2027-03-01T14:00:00Z' }), /forge_calendar_events_order/, 'ends before it starts')
  fails(event({ ends_at: '2028-03-02T15:00:00Z' }), /forge_calendar_events_length/, 'over 366 days')
  fails(event({ repeat_until: '2027-06-30' }), /forge_calendar_events_repeat_limits/, 'a one-off event has no repeat limits')
  fails(event({ repeat: 'weekly', repeat_count: 0 }), /check constraint/)
  fails(event({ repeat: 'weekly', repeat_count: 367 }), /check constraint/)
  fails(event({ repeat: 'yearly' }), /check constraint/)
  fails(event({ title: '   ' }), /check constraint/)
  fails(event({ description: 'x'.repeat(5001) }), /check constraint/)
})

group("the location, category and task are the company's own", () => {
  fails(event({ location_id: OTHER_LOCATION }), /location is not one of this company's/)
  const theirs = `insert into public.forge_calendar_categories (id, organization_id, name, color) values ('31000000-0000-4000-8000-0000000000c1', ${q(OTHER_ORG)}, 'DB-S31 Theirs', '#123456')`

  fails(`${theirs}; ${event({ category_id: '31000000-0000-4000-8000-0000000000c1' })}`, /category is not one of this company's/)
  const archived = `insert into public.forge_calendar_categories (id, organization_id, name, color, archived_at) values ('31000000-0000-4000-8000-0000000000c2', ${q(ORG)}, 'DB-S31 Old', '#123456', now())`

  fails(`${archived}; ${event({ category_id: '31000000-0000-4000-8000-0000000000c2' })}`, /category is not one of this company's/, 'not an archived category')
  const otherTask = sql(`select id from public.forge_tasks where organization_id <> ${q(ORG)} limit 1`)

  if (otherTask) fails(event({ task_id: otherTask }), /task is not one of this company's/)
  const ourTask = sql(`select id from public.forge_tasks where organization_id = ${q(ORG)} limit 1`)

  if (ourTask) assert.match(sql(event({ task_id: ourTask })), /^[0-9a-f-]{36}$/)
  fails(`${event()}; update public.forge_calendar_events set organization_id = ${q(OTHER_ORG)} where title = 'DB-S31 meeting'`, /stays with its company/)
})

group('archiving a category takes it off its events, which keep going', () => {
  const category = `insert into public.forge_calendar_categories (id, organization_id, name, color) values ('31000000-0000-4000-8000-0000000000c3', ${q(ORG)}, 'DB-S31 Gone', '#123456')`

  assert.equal(
    sql(`${category}; ${event({ category_id: '31000000-0000-4000-8000-0000000000c3' })}; update public.forge_calendar_categories set archived_at = now() where id = '31000000-0000-4000-8000-0000000000c3'; select concat_ws('|', category_id is null, archived_at is null) from public.forge_calendar_events where title = 'DB-S31 meeting'`),
    't|t'
  )
  assert.equal(
    sql(`${category}; ${event({ category_id: '31000000-0000-4000-8000-0000000000c3' })}; update public.forge_calendar_events set title = 'DB-S31 renamed' where title = 'DB-S31 meeting'; select count(*) from public.forge_calendar_events where title = 'DB-S31 renamed' and category_id is not null`),
    '1',
    'an event keeps its category when something else changes'
  )
})

group('no direct access, permissions, roles and the menu', () => {
  for (const table of ['forge_calendar_categories', 'forge_calendar_events']) {
    assert.equal(sql(`select relrowsecurity from pg_class where oid = 'public.${table}'::regclass`), 't', `${table} has row security`)
    for (const role of ['anon', 'authenticated']) assert.equal(sql(`select has_table_privilege('${role}', 'public.${table}', 'select, insert, update, delete')`), 'f', `${role} has nothing on ${table}`)
  }

  for (const role of ['anon', 'authenticated']) assert.equal(sql(`select has_function_privilege('${role}', 'public.forge_calendar_default_categories(uuid)', 'execute')`), 'f')
  assert.equal(sql(`select string_agg(permission_key || ':' || default_scope, ',' order by permission_key) from public.forge_permission_registry where feature_key = 'calendar'`), 'calendar.manage:location,calendar.view:location')
  const roles = sql(
    `select string_agg(r.role_key || '/' || p.permission_key || '/' || rp.scope, ',' order by r.role_key, p.permission_key) from public.forge_tenant_role_permissions rp join public.forge_tenant_roles r on r.id = rp.role_id join public.forge_permission_registry p on p.id = rp.permission_id where r.organization_id = ${q(ORG)} and p.feature_key = 'calendar' and rp.allowed`
  )

  for (const expected of ['employee/calendar.view/location', 'supervisor/calendar.manage/location', 'company-administrator/calendar.manage/organization', 'read-only/calendar.view/organization'])
    assert.ok(roles.includes(expected), `${expected} in ${roles}`)
  assert.ok(!roles.includes('employee/calendar.manage'), 'employees see the calendar; they do not change it by default')
  assert.equal(sql(`select concat_ws('|', route, settings->>'route_live', settings->>'required_permission') from public.forge_experience_elements where element_key = 'nav.calendar'`), '/calendar|true|calendar.view')
})

// ---------------------------------------------------------------------------
// 31b: reminders
// ---------------------------------------------------------------------------

const ME = '20000000-0000-4000-8000-000000000001'
const EVENT_ID = '31000000-0000-4000-8000-0000000000e1'
const withEvent = `insert into public.forge_calendar_events (id, organization_id, title, starts_at, ends_at) values ('${EVENT_ID}', ${q(ORG)}, 'DB-S31 meeting', '2027-03-01T15:00:00Z', '2027-03-01T16:00:00Z')`

const reminder = (columns = {}) => {
  const row = { organization_id: ORG, kind: 'at', title: 'DB-S31 reminder', next_at: '2027-03-01T14:45:00Z', recipient_user_ids: `{${ME}}`, ...columns }
  const keys = Object.keys(row)

  return `insert into public.forge_calendar_reminders (${keys.join(', ')}) values (${keys.map(key => (row[key] === null ? 'null' : typeof row[key] === 'number' ? String(row[key]) : q(row[key]))).join(', ')}) returning id`
}

group('31b: what a reminder needs', () => {
  assert.match(sql(reminder()), /^[0-9a-f-]{36}$/, 'at a set time, on its own')
  assert.match(sql(`${withEvent}; ${reminder({ kind: 'before', event_id: EVENT_ID, offset_minutes: 15, title: null, occurrence_at: '2027-03-01T15:00:00Z' })}`), /^[0-9a-f-]{36}$/)
  fails(reminder({ kind: 'before', offset_minutes: 15 }), /forge_calendar_reminders_kind/, 'before needs an event')
  fails(`${withEvent}; ${reminder({ kind: 'before', event_id: EVENT_ID })}`, /forge_calendar_reminders_kind/, 'before needs its minutes')
  fails(reminder({ title: null }), /forge_calendar_reminders_kind/, 'at a set time needs a title, an event or a task')
  fails(reminder({ offset_minutes: 15 }), /forge_calendar_reminders_kind/, 'no minutes at a set time')
  fails(`${withEvent}; ${reminder({ kind: 'before', event_id: EVENT_ID, offset_minutes: 525601 })}`, /check constraint/)
  fails(reminder({ next_at: null }), /forge_calendar_reminders_pending/, 'a pending reminder has a next time')
  fails(reminder({ recipient_user_ids: '{}' }), /check constraint/, 'someone to remind')
  fails(reminder({ channel: 'text' }), /check constraint/)
})

group('31b: the company guard and what can change', () => {
  const theirs = `insert into public.forge_calendar_events (id, organization_id, title, starts_at, ends_at) values ('31000000-0000-4000-8000-0000000000e2', ${q(OTHER_ORG)}, 'DB-S31 theirs', '2027-03-01T15:00:00Z', '2027-03-01T16:00:00Z')`

  fails(`${theirs}; ${reminder({ event_id: '31000000-0000-4000-8000-0000000000e2' })}`, /event is not one of this company's/)
  const otherTask = sql(`select id from public.forge_tasks where organization_id <> ${q(ORG)} limit 1`)

  if (otherTask) fails(reminder({ task_id: otherTask }), /task is not one of this company's/)
  fails(reminder({ status: 'sent' }), /new reminder is pending/)
  assert.match(sql(`select set_config('forge.calendar_workflow', 'on', true); ${reminder({ status: 'sent' })}`), /^[0-9a-f-]{36}$/, 'the 1.0 copy brings sent ones in')
  fails(`${withEvent}; ${reminder()}; update public.forge_calendar_reminders set event_id = '${EVENT_ID}' where title = 'DB-S31 reminder'`, /stays with its company and what it is about/)
  fails(`${reminder()}; update public.forge_calendar_reminders set status = 'sent' where title = 'DB-S31 reminder'; update public.forge_calendar_reminders set status = 'pending' where title = 'DB-S31 reminder'`, /can't be sent again/)
  fails(
    `${reminder()}; update public.forge_calendar_reminders set status = 'cancelled', next_at = null, cancelled_at = now() where title = 'DB-S31 reminder'; update public.forge_calendar_reminders set title = 'x' where title = 'DB-S31 reminder'`,
    /cancelled reminder can't be changed/
  )
  fails(`${reminder()}; update public.forge_calendar_reminders set status = 'cancelled', next_at = null where title = 'DB-S31 reminder'`, /forge_calendar_reminders_cancelled/, 'cancelled has a time')
})

group('31b: cancelling an event cancels its pending reminders, not the sent ones', () => {
  assert.equal(
    sql(`${withEvent};
      ${reminder({ kind: 'before', event_id: EVENT_ID, offset_minutes: 15, title: 'DB-S31 a' })};
      select set_config('forge.calendar_workflow', 'on', true);
      ${reminder({ event_id: EVENT_ID, title: 'DB-S31 b', status: 'sent' })};
      update public.forge_calendar_events set archived_at = now() where id = '${EVENT_ID}';
      select string_agg(title || ':' || status || ':' || (next_at is null), ',' order by title) from public.forge_calendar_reminders where event_id = '${EVENT_ID}'`),
    'DB-S31 a:cancelled:true,DB-S31 b:sent:false'
  )
})

group('31b: no direct access, and the Reminders menu', () => {
  assert.equal(sql(`select relrowsecurity from pg_class where oid = 'public.forge_calendar_reminders'::regclass`), 't')
  for (const role of ['anon', 'authenticated']) assert.equal(sql(`select has_table_privilege('${role}', 'public.forge_calendar_reminders', 'select, insert, update, delete')`), 'f')
  assert.equal(sql(`select concat_ws('|', route, settings->>'route_live', settings->>'required_permission') from public.forge_experience_elements where element_key = 'nav.reminders'`), '/reminders|true|calendar.view')
})

let failed = 0

for (const [name, run] of groups) {
  try {
    run()
    console.log('ok - ' + name)
  } catch (error) {
    failed += 1
    console.log('not ok - ' + name + '\n  ' + String(error.message).split('\n').join('\n  '))
  }
}

if (failed) {
  console.log(`port-s31 calendar database checks: ${failed} failed`)
  process.exit(1)
}

console.log('port-s31 calendar database checks passed')
