/**
 * Port slice 31c (the calendar's 1.0 data copy): database contract checks. The calendar can be switched to 2.0 in the
 * cutover table, and a reminder the copy brings over already sent or cancelled is accepted only under the copy's
 * forge.calendar_workflow setting (a new reminder is otherwise pending).
 * The copy itself is checked end to end by scripts/legacy-migration/legacy-migration-db.cjs.
 * Run: node apps/web/tests/port-s31c-calendar-db.cjs   (needs Docker for the local database)
 */
const assert = require('node:assert/strict')
const { execFileSync } = require('child_process')

const DB_CONTAINER = process.env.SUPABASE_DB_CONTAINER || 'supabase_db_forge-industrial-safety-2-0'
const ORG = '20000000-0000-4000-8000-000000000100'
const PERSON = '20000000-0000-4000-8000-000000000001'

/** Runs SQL as the database owner (rolled back) and returns its last value, or throws with the database's message. */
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

const reminder = status =>
  `insert into public.forge_calendar_reminders (organization_id, title, kind, next_at, channel, recipient_user_ids, status, sent_count, last_sent_at, cancelled_at)
   values ('${ORG}', 'Copied from 1.0', 'at', '2026-03-02T15:00:00Z', 'in_app', array['${PERSON}']::uuid[], '${status}',
           ${status === 'sent' ? 1 : 0}, ${status === 'sent' ? "'2026-03-02T15:01:00Z'" : 'null'}, ${status === 'cancelled' ? 'now()' : 'null'})
   returning status`

function main() {
  // 1. The calendar is a module the copy can switch, and the modules added before it are kept.
  const modules = sql(`select pg_get_constraintdef(oid) from pg_constraint where conname = 'forge_legacy_module_cutover_module_check'`)

  assert.match(modules, /\bcalendar\b/)
  for (const kept of ['sanitation', 'discipline', 'loto', 'scan']) assert.match(modules, new RegExp(`\\b${kept}\\b`), `${kept}, added before it, is kept`)

  // 2. Sent and cancelled reminders come over only with the copy's setting; without it a new reminder is pending.
  for (const status of ['sent', 'cancelled']) {
    assert.throws(() => sql(reminder(status)), /A new reminder is pending/, `${status} without the copy's setting`)
    assert.equal(sql(`select set_config('forge.calendar_workflow', 'on', true); ${reminder(status)}`), status)
  }

  assert.equal(sql(reminder('pending')), 'pending')
  console.log('port-s31c calendar copy: all checks passed')
}

main()
