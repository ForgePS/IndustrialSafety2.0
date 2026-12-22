/**
 * Port slice 35a (inspections' 1.0 data copy): database contract checks. Inspections can be switched to 2.0 in the
 * cutover table, and the modules added before it are kept. What the copy writes (a closed inspection with its answers,
 * findings and evidence, inserted as it ended) needs no bypass: 2.0 doesn't guard inspection rows. These checks hold
 * that, so a guard added later that would refuse the copy shows up here.
 * The copy itself is checked end to end by scripts/legacy-migration/legacy-migration-db.cjs.
 * Run: node apps/web/tests/port-s35a-inspections-copy-db.cjs   (needs Docker for the local database)
 */
const assert = require('node:assert/strict')
const { execFileSync } = require('child_process')

const DB_CONTAINER = process.env.SUPABASE_DB_CONTAINER || 'supabase_db_forge-industrial-safety-2-0'
const ORG = '20000000-0000-4000-8000-000000000100'
const INSPECTION = '35a00000-0000-4000-8000-000000000001'
const FINDING = '35a00000-0000-4000-8000-000000000002'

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

// A closed inspection from 2025, as the copy writes one: its own number and dates, a "no" answer, a finding, a signature.
const copied = `
  insert into public.forge_inspections (id, organization_id, inspection_number, inspection_date, status, result, started_at, completed_at, submitted_at, approved_at, closed_at, custom_data, created_at, updated_at)
  values ('${INSPECTION}', '${ORG}', 'INSP-2025-990001', '2025-03-03', 'closed', 'fail', '2025-03-03T14:00Z', '2025-03-03T15:00Z', '2025-03-03T15:00Z', '2025-03-03T15:00Z', '2025-03-03T15:00Z', '{"source":"forge_1x","signed_by_name":"A. Lee"}', '2025-03-03T14:00Z', '2025-03-03T15:00Z');
  insert into public.forge_inspection_items (organization_id, inspection_id, item_key, section_key, section_label, prompt, response_type, finding_on, response_value, notes, responded_at, created_at)
  values ('${ORG}', '${INSPECTION}', 'guards', 'equipment', 'Equipment', 'Guards in place', 'yes_no_na', '{no}', 'no', 'Guard missing', '2025-03-03T15:00Z', '2025-03-03T14:00Z');
  insert into public.forge_inspection_findings (id, organization_id, inspection_id, inspection_item_id, title, description, severity, status, created_at, updated_at)
  values ('${FINDING}', '${ORG}', '${INSPECTION}', (select id from public.forge_inspection_items where inspection_id = '${INSPECTION}'), 'Guards in place', 'Guard missing', 'moderate', 'open', '2025-03-03T14:00Z', '2025-03-03T15:00Z');
  insert into public.forge_inspection_activity (organization_id, inspection_id, activity_type, message, created_at) values ('${ORG}', '${INSPECTION}', 'copied', 'Copied from Forge 1.0.', '2025-03-03T15:00Z');
  insert into public.forge_inspection_sequences (organization_id, inspection_year, next_value) values ('${ORG}', 2025, 990002)
    on conflict (organization_id, inspection_year) do update set next_value = greatest(public.forge_inspection_sequences.next_value, excluded.next_value);
  insert into public.forge_record_evidence (organization_id, resource_type, resource_id, file_name, storage_bucket, storage_path, content_type, size_bytes, evidence_type, description, uploaded_by, uploaded_at, source_system)
  values ('${ORG}', 'inspection', '${INSPECTION}', 'signature.png', 'forge-evidence', '${ORG}/inspection/legacy-1x/s35a-test/sig.png', 'image/png', 10, 'signature', 'Signature from Forge 1.0: A. Lee', null, '2025-03-03T15:00Z', 'forge_1x')`

function main() {
  // 1. Inspections is a module the copy can switch, and the modules added before it are kept.
  const modules = sql(`select pg_get_constraintdef(oid) from pg_constraint where conname = 'forge_legacy_module_cutover_module_check'`)

  assert.match(modules, /\binspections\b/)
  for (const kept of ['workers_comp', 'calendar', 'sanitation', 'loto', 'scan']) assert.match(modules, new RegExp(`\\b${kept}\\b`), `${kept}, added before it, is kept`)

  // 2. A closed inspection goes in as it ended, with its answers, finding, activity and signature, keeping its dates.
  assert.equal(
    sql(`${copied}; select concat_ws('|', i.status, i.result, i.updated_at at time zone 'UTC', (select count(*) from public.forge_inspection_items where inspection_id = i.id), (select count(*) from public.forge_inspection_findings where inspection_id = i.id and inspection_item_id is not null), (select evidence_type from public.forge_record_evidence where resource_id = i.id)) from public.forge_inspections i where i.id = '${INSPECTION}'`),
    'closed|fail|2025-03-03 15:00:00|1|1|signature'
  )

  // 3. The rules that still hold: 2.0's statuses, one number per company, and a finding's own statuses.
  assert.throws(() => sql(`${copied}; update public.forge_inspections set status = 'completed' where id = '${INSPECTION}'`), /forge_inspections_status_check|violates check constraint/)
  assert.throws(() => sql(`${copied}; insert into public.forge_inspections (organization_id, inspection_number, inspection_date) values ('${ORG}', 'INSP-2025-990001', '2025-03-04')`), /duplicate key/)
  assert.throws(() => sql(`${copied}; update public.forge_inspection_findings set status = 'done' where id = '${FINDING}'`), /violates check constraint/)

  console.log('port-s35a inspections copy: all checks passed')
}

main()
