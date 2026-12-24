/**
 * Port slice 42 (conversations from 1.0): database contract checks. A sender with no login keeps their name; 2.0's own
 * limits still hold for what is sent; copied files name 1.0's storage; the copy can switch messaging.
 * The copy itself is checked end to end by scripts/legacy-migration/legacy-migration-db.cjs.
 * Run: node apps/web/tests/port-s42-messaging-copy-db.cjs   (needs Docker for the local database)
 */
const assert = require('node:assert/strict')
const { execFileSync } = require('child_process')

const DB_CONTAINER = process.env.SUPABASE_DB_CONTAINER || 'supabase_db_forge-industrial-safety-2-0'
const ORG = '20000000-0000-4000-8000-000000000100'
const ADMIN = '20000000-0000-4000-8000-000000000001'
const USER = '20000000-0000-4000-8000-000000000002'
const uuid = n => `42000000-0000-4000-8000-00000000000${n}`
const [THREAD, HISTORY, MINE] = [1, 2, 3].map(uuid)

/** Runs SQL as the database owner (rolled back) and returns its last line, or throws with the database's message. */
const sql = text => {
  try {
    const out = execFileSync('docker', ['exec', '-i', DB_CONTAINER, 'psql', '-X', '-U', 'postgres', '-d', 'postgres', '-v', 'ON_ERROR_STOP=1', '-qAt'], { input: `begin;\n${text}\nrollback;\n`, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] })

    return out.trim().split('\n').pop()
  } catch (error) {
    throw new Error(String(error.stderr || error.message))
  }
}

// A group with one message from somebody who has no login, sent before the group's first message in 2.0.
const SETUP = `
  select set_config('forge.msg_workflow', 'on', true);
  insert into public.forge_msg_threads (id, organization_id, thread_type, title, owner_user_id, last_seq) values ('${THREAD}', '${ORG}', 'group', 'S42', '${ADMIN}', 1);
  insert into public.forge_msg_members (thread_id, organization_id, user_id) values ('${THREAD}', '${ORG}', '${ADMIN}'), ('${THREAD}', '${ORG}', '${USER}');
  insert into public.forge_msg_messages (id, organization_id, thread_id, seq, sender_user_id, legacy_sender_name, client_key, body) values
    ('${HISTORY}', '${ORG}', '${THREAD}', 0, null, 'Riley Former', gen_random_uuid(), repeat('x', 9000)), ('${MINE}', '${ORG}', '${THREAD}', 1, '${ADMIN}', null, gen_random_uuid(), 'Hi');`
const send = (body, extra = '') => `select seq from public.forge_msg_send('${ORG}', '${ADMIN}', '${THREAD}', jsonb_build_object('client_key', gen_random_uuid(), 'body', ${body} ${extra}));`
const file = bucket => `insert into public.forge_msg_attachments (organization_id, thread_id, message_id, storage_bucket, storage_path, file_name, mime_type, size_bytes) values ('${ORG}', '${THREAD}', '${HISTORY}', '${bucket}', 'tenants/x/y', 'y.pdf', 'application/pdf', 1);`

assert.equal(sql(`${SETUP} select string_agg(m->>'sender_name' || ':' || (m->>'seq'), ',') from jsonb_array_elements(public.forge_msg_view('${ORG}', '${USER}', '${THREAD}')->'messages') m where m->>'seq' = '0';`), 'Riley Former:0')
assert.equal(sql(`${SETUP} select public.forge_msg_view('${ORG}', '${USER}', '${THREAD}', null, 1)->'messages'->0->>'seq';`), '0', 'history before the first message loads')
assert.equal(sql(`${SETUP} select unread from public.forge_msg_inbox('${ORG}', '${USER}') where thread_id = '${THREAD}';`), '1', "history from before the conversation isn't unread")
assert.equal(sql(`${SETUP} ${send("'Reply'", `, 'reply_to_id', '${HISTORY}'`)}`), '2')
assert.throws(() => sql(`${SETUP} ${send("repeat('x', 8001)")}`), /at most 8,000 characters/)
assert.throws(() => sql(`${SETUP} update public.forge_msg_messages set legacy_sender_name = 'Someone else' where id = '${HISTORY}';`), /can't be changed/)
assert.equal(sql(`${SETUP} ${file('forge-1x-documents')} select 'ok';`), 'ok')
assert.throws(() => sql(`${SETUP} ${file('forge-dot')}`), /storage_bucket_check/)
assert.equal(sql(`${SETUP} select public.forge_msg_access('${ORG}', '61000000-0000-4000-8000-000000000001', '${THREAD}') is null;`), 't', 'nobody else opens it')
assert.throws(() => sql(`set local role authenticated; select public.forge_msg_sender_name(null, 'x');`), /permission denied/)
assert.equal(sql(`select pg_get_constraintdef(oid) ~ 'messaging' and pg_get_constraintdef(oid) ~ 'emergency_alerts' from pg_constraint where conname = 'forge_legacy_module_cutover_module_check';`), 't')
console.log('port-s42 messaging copy: database checks passed')
