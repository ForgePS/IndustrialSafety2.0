/**
 * Port slice 43 (subtasks, checklists and the 1.0 task copy): database contract checks. Items belong to a task of their
 * own company and stay on it; only the server reaches them; the copy may give a reminder its task and nothing else.
 * The copy itself is checked end to end by scripts/legacy-migration/legacy-migration-db.cjs.
 * Run: node apps/web/tests/port-s43-tasks-db.cjs   (needs Docker for the local database)
 */
const assert = require('node:assert/strict')
const { execFileSync } = require('child_process')

const DB_CONTAINER = process.env.SUPABASE_DB_CONTAINER || 'supabase_db_forge-industrial-safety-2-0'
const ORG = '20000000-0000-4000-8000-000000000100'
const ADMIN = '20000000-0000-4000-8000-000000000001'
const OTHER = '43000000-0000-4000-8000-000000000009'
const [TASK, ITEM, REMINDER] = [1, 2, 3].map(n => `43000000-0000-4000-8000-00000000000${n}`)

/** Runs SQL as the database owner (rolled back) and returns its last line, or throws with the database's message. */
const sql = text => {
  try {
    const out = execFileSync('docker', ['exec', '-i', DB_CONTAINER, 'psql', '-X', '-U', 'postgres', '-d', 'postgres', '-v', 'ON_ERROR_STOP=1', '-qAt'], { input: `begin;\n${text}\nrollback;\n`, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] })

    return out.trim().split('\n').pop()
  } catch (error) {
    throw new Error(String(error.stderr || error.message))
  }
}

const SETUP = `
  insert into public.forge_tasks (id, organization_id, task_number, title) values ('${TASK}', '${ORG}', 'S43-1', 'S43');
  insert into public.forge_task_items (id, organization_id, task_id, kind, title) values ('${ITEM}', '${ORG}', '${TASK}', 'subtask', 'One');
  insert into public.forge_calendar_reminders (id, organization_id, kind, title, next_at, status, recipient_user_ids) values ('${REMINDER}', '${ORG}', 'at', 'S43', now() + interval '1 day', 'pending', array['${ADMIN}']::uuid[]);`
const COPY = `select set_config('forge.calendar_workflow', 'on', true);`
const item = (kind, title, org = ORG) => `insert into public.forge_task_items (organization_id, task_id, kind, title) values ('${org}', '${TASK}', '${kind}', ${title});`

assert.equal(sql(`${SETUP} ${item('checklist', "'Two'")} select count(*) from public.forge_task_items where task_id = '${TASK}';`), '2')
assert.throws(() => sql(`${SETUP} ${item('note', "'Two'")}`), /kind_check/)
assert.throws(() => sql(`${SETUP} ${item('subtask', "'  '")}`), /title_check/)
assert.throws(() => sql(`${SETUP} ${item('subtask', "repeat('x', 501)")}`), /title_check/)
assert.throws(() => sql(`${SETUP} ${item('subtask', "'Two'", OTHER)}`), /not one of this company's/)
assert.throws(() => sql(`${SETUP} update public.forge_task_items set kind = 'checklist' where id = '${ITEM}';`), /stays on its task/)
assert.throws(() => sql(`${SETUP} update public.forge_task_items set done_by = '${ADMIN}' where id = '${ITEM}';`), /forge_task_items_done/)
assert.equal(sql(`${SETUP} delete from public.forge_tasks where id = '${TASK}'; select count(*) from public.forge_task_items where id = '${ITEM}';`), '0')
for (const role of ['anon', 'authenticated']) assert.throws(() => sql(`set local role ${role}; select * from public.forge_task_items;`), /permission denied/)

const give = `update public.forge_calendar_reminders set task_id = '${TASK}' where id = '${REMINDER}';`

assert.throws(() => sql(`${SETUP} ${give}`), /stays with its company/)
assert.equal(sql(`${SETUP} ${COPY} ${give} select task_id from public.forge_calendar_reminders where id = '${REMINDER}';`), TASK)
assert.equal(sql(`${SETUP} update public.forge_calendar_reminders set status = 'cancelled', cancelled_at = now() where id = '${REMINDER}'; ${COPY} ${give} select status from public.forge_calendar_reminders where id = '${REMINDER}';`), 'cancelled')
assert.throws(() => sql(`${SETUP} ${COPY} update public.forge_calendar_reminders set task_id = '${TASK}', title = 'New' where id = '${REMINDER}';`), /stays with its company/, 'nothing else changes with it')
assert.throws(() => sql(`${SETUP} ${COPY} ${give} update public.forge_calendar_reminders set task_id = null where id = '${REMINDER}';`), /stays with its company/)
assert.equal(sql(`select pg_get_constraintdef(oid) ~ 'tasks' and pg_get_constraintdef(oid) ~ 'messaging' from pg_constraint where conname = 'forge_legacy_module_cutover_module_check';`), 't')
console.log('port-s43 tasks: database checks passed')
