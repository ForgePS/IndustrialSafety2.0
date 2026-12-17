/**
 * Port slice 30e (Sanitation's 1.0 data copy): database contract checks. Sanitation can be switched to 2.0 in the
 * cutover table, and the two sanitation photo checks accept a photo copied from 1.0 (1x:<evidence id>) alongside the
 * record's own uploads, and nothing else; neither check can be called by a signed-in user.
 * The copy itself is checked end to end by scripts/legacy-migration/legacy-migration-db.cjs.
 * Run: node apps/web/tests/port-s30e-sanitation-db.cjs   (needs Docker for the local database)
 */
const assert = require('node:assert/strict')
const { execFileSync } = require('child_process')

const DB_CONTAINER = process.env.SUPABASE_DB_CONTAINER || 'supabase_db_forge-industrial-safety-2-0'
const ORG = '20000000-0000-4000-8000-000000000100'
const INSPECTION = '30e00000-0000-4000-8000-000000000001'
const EVIDENCE = '30e00000-0000-4000-8000-0000000000e1'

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

const fails = (text, pattern, label) => assert.throws(() => sql(text), pattern, label)
const q = value => `'${String(value).replace(/'/g, "''")}'`

// An inspection as the checks see it: one question, at the company's own photo prefix.
const inspection = `jsonb_populate_record(null::public.forge_sanitation_inspections, ${q(JSON.stringify({ id: INSPECTION, organization_id: ORG, sections: [{ id: 's', title: 'S', questions: [{ id: 'q1', label: 'Q' }] }] }))}::jsonb)`
const responses = photos => `public.forge_sanitation_clean_responses(${inspection}, ${q(JSON.stringify({ q1: { answer: 'fail', notes: '', photos } }))}::jsonb)->'q1'->'photos'`
const paths = photos => `array_to_string(public.forge_sanitation_photo_paths(${q(JSON.stringify(photos))}::jsonb, ${q(`${ORG}/spills/x/`)}), ',')`

function main() {
  // 1. Sanitation is a module the copy can switch.
  assert.match(sql(`select pg_get_constraintdef(oid) from pg_constraint where conname = 'forge_legacy_module_cutover_module_check'`), /'sanitation'/)
  assert.match(sql(`select pg_get_constraintdef(oid) from pg_constraint where conname = 'forge_legacy_module_cutover_module_check'`), /'discipline'/, 'the modules before it are kept')

  // 2. Inspection answers: uploads under the inspection and 1.0 photos, nothing else.
  const upload = `${ORG}/inspections/${INSPECTION}/q1/a.jpg`

  assert.deepEqual(JSON.parse(sql(`select ${responses([upload, `1x:${EVIDENCE}`])}`)), [upload, `1x:${EVIDENCE}`])
  fails(`select ${responses([`1x:${EVIDENCE}/../x`])}`, /does not belong to this inspection/, 'a 1x reference is a uuid and nothing more')
  fails(`select ${responses([`1x:not-a-uuid`])}`, /does not belong to this inspection/)
  fails(`select ${responses([`${ORG}/inspections/other/a.jpg`])}`, /does not belong to this inspection/, "another inspection's upload")
  fails(`select ${responses(Array.from({ length: 11 }, () => `1x:${EVIDENCE}`))}`, /up to 10 photos/)

  // 3. The other records' photos: the same.
  assert.equal(sql(`select ${paths([`${ORG}/spills/x/a.jpg`, `1x:${EVIDENCE}`])}`), `${ORG}/spills/x/a.jpg,1x:${EVIDENCE}`)
  fails(`select ${paths([`1x:${EVIDENCE}x`])}`, /isn't one of this record's uploads/)
  fails(`select ${paths([`${ORG}/spills/x/../y/a.jpg`])}`, /isn't one of this record's uploads/)
  fails(`select ${paths(Array.from({ length: 11 }, () => `1x:${EVIDENCE}`))}`, /Up to 10 photos/)

  // 4. Only the server calls them.
  for (const fn of ['forge_sanitation_clean_responses(public.forge_sanitation_inspections, jsonb)', 'forge_sanitation_photo_paths(jsonb, text)']) {
    for (const role of ['anon', 'authenticated']) assert.equal(sql(`select has_function_privilege('${role}', 'public.${fn}', 'execute')`), 'f', `${role} can't call ${fn}`)
    assert.equal(sql(`select has_function_privilege('service_role', 'public.${fn}', 'execute')`), 't')
  }

  console.log('port-s30e-sanitation-db: all checks passed')
}

main()
