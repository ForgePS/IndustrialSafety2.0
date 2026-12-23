/**
 * Port slice 35c (JSAs' 1.0 data copy): database contract checks. JSAs can be switched to 2.0 in the cutover table,
 * keeping the modules added before it. What the copy writes needs no bypass: a draft JSA with its steps, unscored
 * hazards, controls and PPE, archived or not, on the company's risk matrix. 2.0's rules still hold for it: a JSA can't be
 * copied in as approved, and no one can acknowledge it until it is the approved, site-validated revision, which is why
 * 1.0's crew sign-offs are kept as a record rather than as 2.0 acknowledgments.
 * The copy itself is checked end to end by scripts/legacy-migration/legacy-migration-db.cjs.
 * Run: node apps/web/tests/port-s35c-jsas-copy-db.cjs   (needs Docker for the local database)
 */
const assert = require('node:assert/strict')
const { execFileSync } = require('child_process')

const DB_CONTAINER = process.env.SUPABASE_DB_CONTAINER || 'supabase_db_forge-industrial-safety-2-0'
const ORG = '20000000-0000-4000-8000-000000000100'
const JSA = '35c00000-0000-4000-8000-000000000001'
const OLD = '35c00000-0000-4000-8000-000000000002'
const STEP = '35c00000-0000-4000-8000-000000000003'
const HAZARD = '35c00000-0000-4000-8000-000000000004'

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

const matrix = `(select id from public.forge_risk_matrices where (organization_id = '${ORG}' and is_default) or organization_id is null order by organization_id nulls last, version desc limit 1)`
const copied = `
  insert into public.forge_jsas (id, organization_id, jsa_number, title, task_name, work_area, status, version, source_type, is_template, risk_matrix_id, risk_matrix_version, custom_data, created_at, updated_at)
  select '${JSA}', '${ORG}', 'JSA-2025-990001', 'Change the auger', 'Replace the auger flighting', 'Bin 4', 'draft', 1, 'custom', false, m.id, m.version,
    '{"source":"forge_1x","status_in_1x":"ACKNOWLEDGED","crew_sign_offs_1x":[{"name":"Pat Lee","signed":"drawn"}]}', '2025-06-01T15:00Z', '2025-06-02T13:06Z'
  from public.forge_risk_matrices m where m.id = ${matrix};
  insert into public.forge_jsas (id, organization_id, jsa_number, title, status, version, source_type, archived_at, custom_data, created_at, updated_at)
  values ('${OLD}', '${ORG}', 'JSA-2024-990001', 'Grease the bearings', 'draft', 1, 'custom', '2024-05-01T15:00Z', '{"source":"forge_1x"}', '2024-04-01T15:00Z', '2024-05-01T15:00Z');
  insert into public.forge_jsa_steps (id, organization_id, jsa_id, step_number, title, sort_order) values
    (gen_random_uuid(), '${ORG}', '${JSA}', 1, 'Lock out the auger', 10),
    ('${STEP}', '${ORG}', '${JSA}', 2, 'Hazards and controls from Forge 1.0 (move each to its step)', 20);
  insert into public.forge_jsa_hazards (id, organization_id, jsa_id, step_id, hazard_description, sort_order) values ('${HAZARD}', '${ORG}', '${JSA}', '${STEP}', 'Pinch points', 10);
  insert into public.forge_jsa_controls (organization_id, jsa_id, hazard_id, title, description, control_status, sort_order)
  values ('${ORG}', '${JSA}', '${HAZARD}', 'LOTO', 'Forge 1.0 didn''t say which hazard this controls; move it to the right one.', 'proposed', 10);
  insert into public.forge_jsa_ppe_items (organization_id, jsa_id, label, required, sort_order) values ('${ORG}', '${JSA}', 'Gloves', true, 10);
  insert into public.forge_jsa_sequences (organization_id, jsa_year, next_value) values ('${ORG}', 2025, 990002)
    on conflict (organization_id, jsa_year) do update set next_value = greatest(public.forge_jsa_sequences.next_value, excluded.next_value);
  insert into public.forge_jsa_activity (organization_id, jsa_id, activity_type, message, created_at) values ('${ORG}', '${JSA}', 'copied', 'Copied from Forge 1.0 as a draft for review.', '2025-06-02T13:06Z')`

function main() {
  // 1. JSAs is a module the copy can switch, and the modules added before it are kept.
  const modules = sql(`select pg_get_constraintdef(oid) from pg_constraint where conname = 'forge_legacy_module_cutover_module_check'`)

  assert.match(modules, /\bjsas\b/)
  for (const kept of ['observations', 'inspections', 'workers_comp', 'calendar', 'scan']) assert.match(modules, new RegExp(`\\b${kept}\\b`), `${kept}, added before it, is kept`)

  // 2. A copied JSA goes in as a draft, keeping its dates, with its steps, an unscored hazard, a control and PPE.
  assert.equal(
    sql(`${copied}; select concat_ws('|', j.status, j.risk_matrix_id is not null, j.validation_status, j.authorized_for_field_use is not true, j.updated_at at time zone 'UTC',
      (select count(*) from public.forge_jsa_steps s where s.jsa_id = j.id), (select concat_ws(',', h.risk_score is null, h.validation_status) from public.forge_jsa_hazards h where h.jsa_id = j.id),
      (select count(*) from public.forge_jsa_controls c where c.jsa_id = j.id), (select count(*) from public.forge_jsa_ppe_items p where p.jsa_id = j.id),
      (select archived_at at time zone 'UTC' from public.forge_jsas o where o.id = '${OLD}')) from public.forge_jsas j where j.id = '${JSA}'`),
    'draft|t|not_validated|t|2025-06-02 13:06:00|2|t,not_validated|1|1|2024-05-01 15:00:00'
  )

  // 3. It can't be copied in as approved or active: it goes through 2.0's review first.
  for (const status of ['approved', 'active']) {
    assert.throws(() => sql(`insert into public.forge_jsas (organization_id, jsa_number, title, status) values ('${ORG}', 'JSA-2025-990009', 'x', '${status}')`), /must start as draft/)
  }

  // 4. No one can acknowledge the draft; 1.0's sign-offs stay a record on it.
  assert.throws(
    () => sql(`${copied}; insert into public.forge_jsa_acknowledgments (organization_id, jsa_id, root_jsa_id, personnel_id, acknowledgment_statement, signature_method, signature_name, signature_reference, completion_status)
      select '${ORG}', '${JSA}', '${JSA}', id, 'I understand the hazards.', 'typed_name', 'Pat Lee', 'forge-1x', 'completed' from public.forge_personnel where organization_id = '${ORG}' limit 1`),
    /Only the current active, site-validated revision can be acknowledged/
  )

  // 5. One number per company, and a hazard can't be scored off the matrix.
  assert.throws(() => sql(`${copied}; insert into public.forge_jsas (organization_id, jsa_number, title) values ('${ORG}', 'JSA-2025-990001', 'x')`), /duplicate key/)
  assert.throws(() => sql(`${copied}; update public.forge_jsa_hazards set likelihood_key = 'not-a-level', severity_key = 'not-a-level' where id = '${HAZARD}'`), /Invalid initial likelihood/)
  console.log('port-s35c JSAs copy: all checks passed')
}

main()
