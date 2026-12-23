/**
 * Port slice 39a (training content from 1.0): database contract checks. A material read where 1.0 stored it can be of a
 * type or size only 1.0 accepted; an upload to 2.0 keeps 2.0's types and 50 MB. A copied course's version is built as a
 * draft and then published, and 2.0 plays it: the quiz opens without the optional material, and a published version
 * stays frozen.
 * The copy itself is checked end to end by scripts/legacy-migration/legacy-migration-db.cjs.
 * Run: node apps/web/tests/port-s39-training-copy-db.cjs   (needs Docker for the local database)
 */
const assert = require('node:assert/strict')
const { execFileSync } = require('child_process')

const DB_CONTAINER = process.env.SUPABASE_DB_CONTAINER || 'supabase_db_forge-industrial-safety-2-0'
const ORG = '20000000-0000-4000-8000-000000000100'
const uuid = n => `39000000-0000-4000-8000-00000000000${n}`
const [COURSE, VERSION, MATERIAL, PERSON, ASSIGNMENT] = [1, 2, 3, 4, 5].map(uuid)
const PPTX = 'application/vnd.openxmlformats-officedocument.presentationml.presentation'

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

const material = (bucket, type, size, id = MATERIAL) =>
  `insert into public.forge_training_materials (id, organization_id, course_id, title, file_name, storage_bucket, storage_path, content_type, size_bytes) values ('${id}', '${ORG}', '${COURSE}', 'Slides', 'slides', '${bucket}', 'tenants/39/${id}', '${type}', ${size})`
const course = `insert into public.forge_training_courses (id, organization_id, title) values ('${COURSE}', '${ORG}', 'Copied course 39')`
const copied = `${course}; ${material('forge-1x-documents', PPTX, 4096)};
  insert into public.forge_training_course_versions (id, organization_id, course_id, version_number, passing_percent, requires_acknowledgement, acknowledgement_text) values ('${VERSION}', '${ORG}', '${COURSE}', 2, 80, true, 'I reviewed it.');
  insert into public.forge_training_sections (organization_id, version_id, title, material_id, is_required) values ('${ORG}', '${VERSION}', 'Slides', '${MATERIAL}', false);
  insert into public.forge_training_questions (organization_id, version_id, stem, choices, correct_index, is_active) values ('${ORG}', '${VERSION}', 'Asked', array['a','b'], 1, true), ('${ORG}', '${VERSION}', 'Hidden', array['a','b'], 1, false);
  update public.forge_training_course_versions set status = 'published', published_at = '2025-01-03T12:00Z' where id = '${VERSION}'`

assert.equal(sql(`${course}; ${material('forge-1x-documents', PPTX, 200000000)}; select count(*) from public.forge_training_materials where id = '${MATERIAL}'`), '1')
assert.throws(() => sql(`${course}; ${material('forge-1x-documents', PPTX, 500000001)}`), /size_bytes_check/)
assert.throws(() => sql(`${course}; ${material('forge-1x-documents', 'text/html', 10)}`), /content_type_check/)
console.log("  ok - 1.0's files keep 1.0's types, up to 500 MB")

assert.equal(sql(`${course}; insert into public.forge_training_materials (organization_id, course_id, title, file_name, storage_path, content_type, size_bytes) values ('${ORG}', '${COURSE}', 'PDF', 'a.pdf', '39/a', 'application/pdf', 10) returning storage_bucket`), 'forge-training')
assert.throws(() => sql(`${course}; ${material('forge-training', PPTX, 10)}`), /content_type_check/)
assert.throws(() => sql(`${course}; ${material('forge-training', 'application/pdf', 52428801)}`), /size_bytes_check/)
assert.throws(() => sql(`${course}; ${material('forge-dot', 'application/pdf', 10)}`), /storage_bucket_check/)
console.log("  ok - uploads to 2.0 keep 2.0's types and 50 MB")

assert.equal(
  sql(`${copied};
    insert into public.forge_personnel (id, organization_id, first_name, last_name) values ('${PERSON}', '${ORG}', 'Copy', 'Learner');
    insert into public.forge_training_assignments (id, organization_id, course_id, personnel_id) values ('${ASSIGNMENT}', '${ORG}', '${COURSE}', '${PERSON}');
    select concat_ws('|', cardinality(question_ids), passing_percent) from public.forge_start_training_attempt('${ORG}', '${ASSIGNMENT}', 'online', null)`),
  '1|80'
)
console.log('  ok - the quiz opens without the optional material and draws only the active question')

assert.throws(() => sql(`${copied}; update public.forge_training_questions set stem = 'Changed' where version_id = '${VERSION}'`), /frozen/)
assert.equal(sql(`${copied}; select concat_ws('|', version_number, status) from public.forge_clone_training_version('${ORG}', '${VERSION}', null)`), '3|draft')
console.log('  ok - a copied version is frozen and can be cloned into a draft')
console.log('\nport-s39 training copy database checks passed')
