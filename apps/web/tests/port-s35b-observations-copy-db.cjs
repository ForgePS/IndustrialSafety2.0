/**
 * Port slice 35b (observations' 1.0 data copy): database contract checks. Observations can be switched to 2.0 in the
 * cutover table, keeping the modules added before it. What the copy writes needs no bypass: a closed observation and a
 * closed risk go in as they ended, and an anonymous report keeps its sender only in forge_observation_reporters, as 2.0's
 * own anonymous reports do. Once closed, 2.0's locks hold for copied records as for its own.
 * The copy itself is checked end to end by scripts/legacy-migration/legacy-migration-db.cjs.
 * Run: node apps/web/tests/port-s35b-observations-copy-db.cjs   (needs Docker for the local database)
 */
const assert = require('node:assert/strict')
const { execFileSync } = require('child_process')

const DB_CONTAINER = process.env.SUPABASE_DB_CONTAINER || 'supabase_db_forge-industrial-safety-2-0'
const ORG = '20000000-0000-4000-8000-000000000100'
const OBS = '35b00000-0000-4000-8000-000000000001'
const ANON = '35b00000-0000-4000-8000-000000000002'
const RISK = '35b00000-0000-4000-8000-000000000003'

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

const copied = `
  insert into public.forge_observations (id, organization_id, observation_number, status, observation_type, category_key, title, description, occurred_at, submitted_at, reporting_mode, initial_risk_band_key, closure_summary, closed_at, custom_data, created_at, updated_at)
  values ('${OBS}', '${ORG}', 'OBS-2025-990001', 'closed', 'UNSAFE', 'unsafe_act', 'Twisting while lifting', 'Twisting while lifting', '2025-07-01T14:30Z', '2025-07-01T15:00Z', 'named', 'high', 'Corrective action: Retrained', '2025-07-03T14:00Z', '{"source":"forge_1x","people_observed":[{"name":"Jo Who","at_fault":true}]}', '2025-07-01T15:00Z', '2025-07-03T14:00Z');
  insert into public.forge_observations (id, organization_id, observation_number, status, observation_type, category_key, title, description, submitted_at, reporting_mode, reported_by_user_id, reported_by_personnel_id, created_by, custom_data, created_at, updated_at)
  values ('${ANON}', '${ORG}', 'OBS-2025-990002', 'submitted', 'SAFE', 'positive_recognition', 'Caught a frayed sling', 'Caught a frayed sling', '2025-08-01T15:00Z', 'anonymous', null, null, null, '{"source":"forge_1x"}', '2025-08-01T15:00Z', '2025-08-01T15:00Z');
  insert into public.forge_observation_reporters (observation_id, organization_id, auth_user_id) select '${ANON}', '${ORG}', id from auth.users where email = 'user@forge2.local';
  insert into public.forge_observation_sequences (organization_id, observation_year, next_value) values ('${ORG}', 2025, 990003)
    on conflict (organization_id, observation_year) do update set next_value = greatest(public.forge_observation_sequences.next_value, excluded.next_value);
  insert into public.forge_risks (id, organization_id, risk_number, title, description, status, source_type, source_reference, closed_at, closure_summary, custom_data, created_at, updated_at)
  values ('${RISK}', '${ORG}', 'RISK-2024-990001', 'Dust', 'control: Vacuum', 'closed', 'forge_1x', 'Risk register in Forge 1.0', '2024-05-01T12:00Z', 'Closed in Forge 1.0.', '{"source":"forge_1x","owner_name":"Pat Lee"}', '2024-03-01T12:00Z', '2024-05-01T12:00Z');
  insert into public.forge_risk_activity (organization_id, risk_id, activity_type, message, created_at) values ('${ORG}', '${RISK}', 'copied', 'Copied from the Forge 1.0 risk register.', '2024-05-01T12:00Z');
  insert into public.forge_observation_activity (organization_id, observation_id, activity_type, message, created_at) values ('${ORG}', '${OBS}', 'copied', 'Copied from Forge 1.0.', '2025-07-03T14:00Z')`

function main() {
  // 1. Observations is a module the copy can switch, and the modules added before it are kept.
  const modules = sql(`select pg_get_constraintdef(oid) from pg_constraint where conname = 'forge_legacy_module_cutover_module_check'`)

  assert.match(modules, /\bobservations\b/)
  for (const kept of ['inspections', 'workers_comp', 'calendar', 'sanitation', 'scan']) assert.match(modules, new RegExp(`\\b${kept}\\b`), `${kept}, added before it, is kept`)

  // 2. A closed observation and a closed risk go in as they ended, keeping their dates.
  assert.equal(
    sql(`${copied}; select concat_ws('|', o.status, o.initial_risk_band_key, o.closed_at at time zone 'UTC', o.updated_at at time zone 'UTC', r.status, r.closed_at at time zone 'UTC', r.updated_at at time zone 'UTC') from public.forge_observations o, public.forge_risks r where o.id = '${OBS}' and r.id = '${RISK}'`),
    'closed|high|2025-07-03 14:00:00|2025-07-03 14:00:00|closed|2024-05-01 12:00:00|2024-05-01 12:00:00'
  )

  // 3. An anonymous report names no one on the observation; its sender is kept apart, one per observation.
  assert.equal(sql(`${copied}; select concat_ws('|', o.reporting_mode, o.reported_by_user_id is null, o.created_by is null, (select count(*) from public.forge_observation_reporters r where r.observation_id = o.id)) from public.forge_observations o where o.id = '${ANON}'`), 'anonymous|t|t|1')
  assert.throws(() => sql(`${copied}; insert into public.forge_observation_reporters (observation_id, organization_id, auth_user_id) select '${ANON}', '${ORG}', id from auth.users where email = 'admin@forge2.local'`), /duplicate key/)

  // 4. 2.0's rules still hold for copied records: its types, statuses and bands; one number per company; closed is locked.
  assert.throws(() => sql(`${copied}; update public.forge_observations set observation_type = 'GOOD_CATCH' where id = '${ANON}'`), /observation_type_check/)
  assert.throws(() => sql(`${copied}; update public.forge_risks set status = 'open' where id = '${RISK}'`), /forge_risks_status_check/)
  assert.throws(() => sql(`${copied}; insert into public.forge_observations (organization_id, observation_number, title, description) values ('${ORG}', 'OBS-2025-990001', 'x', 'x')`), /duplicate key/)
  assert.throws(() => sql(`${copied}; update public.forge_observations set title = 'Changed' where id = '${OBS}'`), /closed|locked/i)
  console.log('port-s35b observations copy: all checks passed')
}

main()
