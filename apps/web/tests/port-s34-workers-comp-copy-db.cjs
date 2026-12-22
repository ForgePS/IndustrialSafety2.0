/**
 * Port slice 34 (workers' comp's 1.0 data copy): database contract checks. Workers' comp can be switched to 2.0 in the
 * cutover table; an archived case takes work status, restrictions, visits, notes and forms only under the copy's
 * forge.workers_comp_workflow setting, and every other rule still holds under it; the forms bucket keeps JPEG signatures.
 * The copy itself is checked end to end by scripts/legacy-migration/legacy-migration-db.cjs.
 * Run: node apps/web/tests/port-s34-workers-comp-copy-db.cjs   (needs Docker for the local database)
 */
const assert = require('node:assert/strict')
const { execFileSync } = require('child_process')

const DB_CONTAINER = process.env.SUPABASE_DB_CONTAINER || 'supabase_db_forge-industrial-safety-2-0'
const ORG = '20000000-0000-4000-8000-000000000100'
const CASE = '34000000-0000-4000-8000-000000000001'
const TEMPLATE = '34000000-0000-4000-8000-000000000002'
const FORM = '34000000-0000-4000-8000-000000000003'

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

const COPYING = `select set_config('forge.workers_comp_workflow', 'on', true);`

// An archived case, and a form PDF (any the local company has is retired first, inside the transaction).
const setUp = `
  insert into public.forge_wc_cases (id, organization_id, case_number, employee_name, injury_date, status, stage)
  values ('${CASE}', '${ORG}', 'S34-TEST', 'Test Person', '2025-05-01', 'archived', 'closed');
  update public.forge_wc_form_templates set is_active = false, archived_at = now() where organization_id = '${ORG}' and form_key = 'injury_guidelines_ack' and is_active;
  insert into public.forge_wc_form_templates (id, organization_id, form_key, title, storage_path, file_name, size_bytes, sha256, page_count)
  values ('${TEMPLATE}', '${ORG}', 'injury_guidelines_ack', 'Company form', 's34/test.pdf', 'test.pdf', 10, repeat('a', 64), 1);`

const CHILDREN = {
  'work status': ['forge_wc_work_status_periods', 'work_status, start_date', `'off_work', '2025-05-02'`],
  restriction: ['forge_wc_restrictions', 'start_date', `'2025-05-02'`],
  visit: ['forge_wc_medical_encounters', 'encounter_date', `'2025-05-02'`],
  'weekly note': ['forge_wc_weekly_updates', 'week_of, notes', `'2025-05-01', 'On plan'`]
}

const child = ([table, columns, values]) => `insert into public.${table} (organization_id, case_id, ${columns}) values ('${ORG}', '${CASE}', ${values}) returning 'added'`
const form = (status = 'draft') =>
  `insert into public.forge_wc_case_forms (id, organization_id, case_id, template_id, form_key, status, field_data) values ('${FORM}', '${ORG}', '${CASE}', '${TEMPLATE}', 'injury_guidelines_ack', '${status}', '{}') returning status`

function main() {
  // 1. Workers' comp is a module the copy can switch, and the modules added before it are kept.
  const modules = sql(`select pg_get_constraintdef(oid) from pg_constraint where conname = 'forge_legacy_module_cutover_module_check'`)

  assert.match(modules, /\bworkers_comp\b/)
  for (const kept of ['calendar', 'sanitation', 'discipline', 'loto', 'scan']) assert.match(modules, new RegExp(`\\b${kept}\\b`), `${kept}, added before it, is kept`)

  // 2. An archived case refuses new work, except the copy's.
  for (const [name, row] of Object.entries(CHILDREN)) {
    assert.throws(() => sql(`${setUp} ${child(row)}`), /Archived workers' comp cases cannot be changed/, `${name} on an archived case`)
    assert.equal(sql(`${setUp} ${COPYING} ${child(row)}`), 'added', `${name}, copied`)
  }

  assert.throws(() => sql(`${setUp} ${form()}`), /Archived cases cannot take new forms/)
  assert.equal(sql(`${setUp} ${COPYING} ${form()}`), 'draft')

  // 3. The setting opens nothing else: work status still starts on or after the injury, a form still starts as a draft,
  // and a signed one still can't be changed.
  assert.throws(() => sql(`${setUp} ${COPYING} ${child(['forge_wc_work_status_periods', 'work_status, start_date', `'off_work', '2025-04-30'`])}`), /cannot start before the injury date/)
  assert.throws(() => sql(`${setUp} ${COPYING} ${form('signed')}`), /New forms start as drafts/)
  const signed = `${setUp} ${COPYING} ${form()}; update public.forge_wc_case_forms set status = 'signed', signature_path = 's34/sig.png', signer_name = 'Test Person', signed_at = '2025-05-02T15:00:00Z' where id = '${FORM}'`

  assert.equal(sql(`${signed}; select signed_at at time zone 'UTC' from public.forge_wc_case_forms where id = '${FORM}'`), '2025-05-02 15:00:00', 'signed when 1.0 says it was')
  assert.throws(() => sql(`${signed}; update public.forge_wc_case_forms set signer_name = 'Someone Else' where id = '${FORM}'`), /Signed forms cannot be changed/)

  // 4. JPEG signatures can be stored, still privately.
  assert.equal(sql(`select 'image/jpeg' = any (allowed_mime_types) and 'image/png' = any (allowed_mime_types) and 'application/pdf' = any (allowed_mime_types) and not public from storage.buckets where id = 'forge-wc-forms'`), 't')
  console.log("port-s34 workers' comp copy: all checks passed")
}

main()
