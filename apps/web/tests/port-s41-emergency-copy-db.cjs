/**
 * Port slice 41 (Emergency Alerts from 1.0): database contract checks. An alert keeps 1.0's longer number; the list of
 * people a 1.0 alert was for stays in one company and can't be rewritten, but a deleted person can drop out of a line;
 * browsers can't read it; the copy can switch emergency_alerts.
 * The copy itself is checked end to end by scripts/legacy-migration/legacy-migration-db.cjs.
 * Run: node apps/web/tests/port-s41-emergency-copy-db.cjs   (needs Docker for the local database)
 */
const assert = require('node:assert/strict')
const { execFileSync } = require('child_process')

const DB_CONTAINER = process.env.SUPABASE_DB_CONTAINER || 'supabase_db_forge-industrial-safety-2-0'
const ORG = '20000000-0000-4000-8000-000000000100'
const uuid = n => `41000000-0000-4000-8000-00000000000${n}`
const [ALERT, PERSON, OTHER_ORG, LINE] = [1, 2, 3, 4].map(uuid)

/** Runs SQL as the database owner (rolled back) and returns its output, or throws with the database's message. */
const sql = text => {
  try {
    return execFileSync('docker', ['exec', '-i', DB_CONTAINER, 'psql', '-X', '-U', 'postgres', '-d', 'postgres', '-v', 'ON_ERROR_STOP=1', '-qAt'], { input: `begin;\n${text}\nrollback;\n`, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] }).trim()
  } catch (error) {
    throw new Error(String(error.stderr || error.message))
  }
}

const alert = (number, headline = 'Leave') =>
  `insert into public.forge_emergency_alerts (id, organization_id, alert_number, alert_type, severity, headline, message, audience, status, cleared_at) values ('${ALERT}', '${ORG}', '${number}', 'fire', 'minor', '${headline}', 'Go', '{}', 'cleared', now());`
const SETUP = `
  insert into public.organizations (id, name, slug, created_by) select '${OTHER_ORG}', 'Slice 41 other', 'slice-41-other', created_by from public.organizations where id = '${ORG}';
  ${alert('EA-20250610-0A1B2C3D')}
  insert into public.forge_personnel (id, organization_id, first_name, last_name) values ('${PERSON}', '${ORG}', 'Slice', 'FortyOne');`
const line = (organization = ORG) => `insert into public.forge_emergency_alert_legacy_people (id, organization_id, alert_id, personnel_id, name, text_status) values ('${LINE}', '${organization}', '${ALERT}', '${PERSON}', 'Slice FortyOne', 'sent');`

assert.equal(sql(`${alert('EA-20250610-0A1B2C')} select 1;`), '1', "2.0's own numbers still fit")
assert.throws(() => sql(alert('EA-20250610-0A1B2C3')), /alert_number_check/)
assert.throws(() => sql(alert('EA-20250610-0A1B2C', 'x'.repeat(301))), /headline_check/)
assert.throws(() => sql(`${SETUP}${line(OTHER_ORG)}`), /stay in one company/)
for (const change of ["name = 'Someone else'", 'acknowledged_at = now()', "text_status = 'delivered'"]) assert.throws(() => sql(`${SETUP}${line()} update public.forge_emergency_alert_legacy_people set ${change} where id = '${LINE}';`), /history can't be changed/, change)
assert.equal(sql(`${SETUP}${line()} delete from public.forge_personnel where id = '${PERSON}'; select name || '|' || (personnel_id is null) from public.forge_emergency_alert_legacy_people where id = '${LINE}';`), 'Slice FortyOne|true', 'the line outlives the person')
assert.throws(() => sql(`${SETUP}${line()} insert into public.forge_emergency_alert_legacy_people (organization_id, alert_id, name, text_status) values ('${ORG}', '${ALERT}', 'X', 'maybe');`), /text_status_check/)
assert.throws(() => sql('set local role authenticated; select * from public.forge_emergency_alert_legacy_people;'), /permission denied/)
assert.equal(sql(`select pg_get_constraintdef(oid) ~ 'emergency_alerts' and pg_get_constraintdef(oid) ~ 'documents' from pg_constraint where conname = 'forge_legacy_module_cutover_module_check';`), 't')
console.log('port-s41 emergency copy: database checks passed')
