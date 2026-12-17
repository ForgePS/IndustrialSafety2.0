/**
 * Port slice 30a (Sanitation): database contract checks.
 * Built-in checklists (19, valid, usable by every company); facility profiles; standard zones and zone codes; areas
 * (zone at the same location, priority areas); company checklists (validation, copies, versions, built-ins locked);
 * inspections (checklist copy, offline id, answers checked against the checklist, photos kept on merge, completion
 * rules, scoring the same as the TypeScript rules, findings per failure, pre-op hold, recurrence, kept as recorded,
 * discard); findings (by hand, start, close and reopen with notes); dust (millimetres, priority areas, the location's
 * action level, critical finding with 1910.272(j)(2), inspection link); guards (workflow only, one company, no
 * deletes); no access for anon or signed-in users; permissions, grants and menu.
 * Run: node apps/web/tests/port-s30-sanitation-db.cjs   (needs Docker for the local database)
 */
const fs = require('fs')
const path = require('path')
const assert = require('node:assert/strict')
const { execFileSync } = require('child_process')

for (const name of ['.env.local', '.env']) {
  const envPath = path.join(__dirname, '..', name)

  if (!fs.existsSync(envPath)) continue
  for (const line of fs.readFileSync(envPath, 'utf8').split(/\r?\n/)) {
    const match = line.match(/^([A-Z0-9_]+)=(.*)$/)

    if (match && !process.env[match[1]]) process.env[match[1]] = match[2].replace(/^"|"$/g, '')
  }
}

const rules = require(path.join(__dirname, '../src/lib/forgeSanitationRules.ts'))

const API_URL = process.env.API_URL || process.env.NEXT_PUBLIC_SUPABASE_URL
const SERVICE_ROLE_KEY = process.env.SERVICE_ROLE_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY
const ANON_KEY = process.env.ANON_KEY || process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY
const DB_CONTAINER = process.env.SUPABASE_DB_CONTAINER || 'supabase_db_forge-industrial-safety-2-0'
const ORG = '20000000-0000-4000-8000-000000000100'
const OTHER_ORG = '40000000-0000-4000-8000-000000000100'
const LOCATION = '20000000-0000-4000-8000-000000000300'
const OTHER_LOCATION = '40000000-0000-4000-8000-000000000300'
const ADMIN = '20000000-0000-4000-8000-000000000001'
const USER = '20000000-0000-4000-8000-000000000002'
const RUN = Date.now().toString().slice(-7)
const TAG = `DB-S30 ${RUN}`
const SIGNATURE = { kind: 'typed', name: 'Dana Inspector' }

async function request(pathname, options = {}) {
  const token = options.token || SERVICE_ROLE_KEY
  const response = await fetch(API_URL + pathname, {
    method: options.method || 'GET',
    headers: {
      apikey: options.token ? ANON_KEY : SERVICE_ROLE_KEY,
      Authorization: 'Bearer ' + token,
      'Content-Type': 'application/json',
      Prefer: 'return=representation'
    },
    body: options.body ? JSON.stringify(options.body) : undefined
  })
  const text = await response.text()
  let data = null

  try {
    data = text ? JSON.parse(text) : null
  } catch {
    data = text
  }

  return { status: response.status, data }
}

const rest = (table, query = '', options = {}) => request('/rest/v1/' + table + (query ? '?' + query : ''), options)
const rpc = (fn, body, options = {}) => request('/rest/v1/rpc/' + fn, { ...options, method: 'POST', body })

async function ok(promise, label) {
  const result = await promise

  if (result.status >= 300) throw new Error(label + ' failed: ' + result.status + ' ' + JSON.stringify(result.data))

  return result.data
}

async function fails(promise, pattern, label) {
  const result = await promise

  assert.ok(result.status >= 400, label + ' should fail but returned ' + result.status + ' ' + JSON.stringify(result.data))
  assert.match(String(result.data?.message || JSON.stringify(result.data)), pattern, label)
}

async function signIn(email) {
  const response = await fetch(API_URL + '/auth/v1/token?grant_type=password', {
    method: 'POST',
    headers: { apikey: ANON_KEY, 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password: 'ForgeDev2!' })
  })
  const data = await response.json()

  if (!data.access_token) throw new Error('Sign-in failed for ' + email)

  return data
}

const psql = sql =>
  execFileSync('docker', ['exec', '-i', DB_CONTAINER, 'psql', '-U', 'supabase_admin', '-d', 'postgres', '-qAt', '-v', 'ON_ERROR_STOP=1'], {
    input: sql,
    encoding: 'utf8',
    stdio: ['pipe', 'pipe', 'ignore']
  })

/** Run SQL as postgres (triggers fire); `workflow` turns the sanitation workflow flag on first. Returns 'ok' or the error. */
const asPostgres = (sql, workflow) => {
  try {
    execFileSync('docker', ['exec', '-i', DB_CONTAINER, 'psql', '-U', 'postgres', '-qAt', '-v', 'ON_ERROR_STOP=1'], {
      input: `begin; ${workflow ? "select set_config('forge.sanitation_workflow', 'on', true);" : ''} ${sql}; rollback;`,
      encoding: 'utf8',
      stdio: ['pipe', 'pipe', 'pipe']
    })

    return 'ok'
  } catch (error) {
    return String(error.stderr || error.message)
  }
}

const actor = { p_organization_id: ORG, p_actor_user_id: ADMIN }
const zoneSave = (data, id = null) => rpc('forge_sanitation_zone_save', { ...actor, p_zone_id: id, p_data: { location_id: LOCATION, ...data } })
const areaSave = (data, id = null) =>
  rpc('forge_sanitation_area_save', { ...actor, p_area_id: id, p_data: { location_id: LOCATION, ...data, name: `${TAG} ${data.name}` } })
const templateSave = (data, id = null) =>
  rpc('forge_sanitation_template_save', { ...actor, p_template_id: id, p_data: { ...data, name: `${TAG} ${data.name}` } })
const start = data => rpc('forge_sanitation_inspection_start', { ...actor, p_data: data })
const save = (id, responses) => rpc('forge_sanitation_inspection_save', { ...actor, p_inspection_id: id, p_responses: responses })
const complete = (id, data) => rpc('forge_sanitation_inspection_complete', { ...actor, p_inspection_id: id, p_data: data })
const dust = data => rpc('forge_sanitation_dust_record', { ...actor, p_data: { location_id: LOCATION, ...data } })
const one = async (table, query, label) => (await ok(rest(table, query), label))[0]

const SECTIONS = [
  {
    id: 'dust',
    title: 'Dust',
    questions: [
      { id: 'floors', label: 'Floors under 1/8 in', riskLevel: 'major', regulationRef: 'OSHA 29 CFR 1910.272(j)(2)' },
      { id: 'ledges', label: 'Ledges clean', riskLevel: 'minor' },
      { id: 'legs', label: 'Leg boots clean', riskLevel: 'minor', autoFail: true }
    ]
  },
  { id: 'pest', title: 'Pests', questions: [{ id: 'traps', label: 'Traps serviced', riskLevel: 'minor' }] }
]

const answers = (answer, extra = {}) => ({
  floors: { answer },
  ledges: { answer },
  legs: { answer },
  traps: { answer },
  ...extra
})

async function main() {
  const user = await signIn('user@forge2.local')
  const [otherLocation] = (await ok(rest('locations', `organization_id=eq.${ORG}&id=neq.${LOCATION}&select=id&limit=1`), 'locations')) || []
  const profileBefore = await one('forge_sanitation_profiles', `location_id=eq.${LOCATION}&select=*`, 'profile')
  const zonesBefore = (await ok(rest('forge_sanitation_zones', `location_id=eq.${LOCATION}&archived_at=is.null&select=id`), 'zones')).map(row => row.id)

  try {
    // -----------------------------------------------------------------------
    // Built-in checklists
    // -----------------------------------------------------------------------
    const builtins = await ok(rest('forge_sanitation_templates', 'organization_id=is.null&select=id,code,category,sections,version&order=sort_order'), 'builtins')

    assert.equal(builtins.length, 19)
    assert.equal(builtins[0].code, 'SAN-DAILY')
    assert.ok(builtins.some(row => row.code === 'SAN-PREOP' && row.category === 'preop'))
    for (const row of builtins) assert.equal(rules.sectionsProblem(row.sections), null, row.code + ' is a valid checklist')
    const daily = builtins[0]
    const text = JSON.stringify(builtins.map(row => row.sections))

    assert.ok(text.includes('1910.272(j)(2)') && text.includes('1910.272(j)(3)'))
    assert.ok(!text.includes('1910.272(i)(2)') && !text.includes('1910.272(i)(3)'), '1.0 cited (i) for housekeeping')
    await fails(
      rpc('forge_sanitation_template_save', { ...actor, p_template_id: daily.id, p_data: { name: 'x', category: 'general', sections: SECTIONS } }),
      /Copy a built-in/,
      'built-ins cannot be changed'
    )
    await fails(rpc('forge_sanitation_template_archive', { ...actor, p_template_id: daily.id }), /company's own/, 'built-ins cannot be archived')
    console.log('ok - 19 built-in checklists, valid, (j) citations, locked')

    // -----------------------------------------------------------------------
    // Facility profile
    // -----------------------------------------------------------------------
    await fails(
      rpc('forge_sanitation_profile_save', { ...actor, p_location_id: LOCATION, p_data: { dust_threshold_in: 0 } }),
      /more than 0/,
      'threshold must be positive'
    )
    await fails(
      rpc('forge_sanitation_profile_save', { ...actor, p_location_id: OTHER_LOCATION, p_data: {} }),
      /company's locations/,
      "another company's location"
    )
    await ok(
      rpc('forge_sanitation_profile_save', {
        ...actor,
        p_location_id: LOCATION,
        p_data: { facility_types: ['Rice Mill', 'Rice Mill', ' '], frameworks: ['OSHA 29 CFR 1910.272'], dust_threshold_in: 0.125, dust_unit: 'mm' }
      }),
      'profile save'
    )
    const profile = await one('forge_sanitation_profiles', `location_id=eq.${LOCATION}&select=*`, 'profile')

    assert.deepEqual(profile.facility_types, ['Rice Mill'])
    assert.equal(profile.dust_unit, 'mm')
    assert.equal(Number(profile.dust_threshold_in), 0.125)
    console.log('ok - facility profile')

    // -----------------------------------------------------------------------
    // Zones and areas
    // -----------------------------------------------------------------------
    const added = await ok(rpc('forge_sanitation_standard_zones', { ...actor, p_location_id: LOCATION }), 'standard zones')
    const again = await ok(rpc('forge_sanitation_standard_zones', { ...actor, p_location_id: LOCATION }), 'standard zones again')

    assert.ok(added >= 0 && added <= 4)
    assert.equal(again, 0, 'standard zones are added once')
    const z1 = await one('forge_sanitation_zones', `location_id=eq.${LOCATION}&code=eq.Z1&archived_at=is.null&select=id,is_food_contact`, 'Z1')

    assert.equal(z1.is_food_contact, true)
    const zone = await ok(zoneSave({ code: `T${RUN}`, name: `${TAG} Test zone`, sort_order: 90 }), 'zone save')

    await fails(zoneSave({ code: `t${RUN}`, name: `${TAG} Dup` }), /already uses the code/, 'zone code is unique per location (any case)')
    if (otherLocation) {
      const elsewhere = await ok(zoneSave({ location_id: otherLocation.id, code: `T${RUN}`, name: `${TAG} Other` }), 'same code elsewhere')

      assert.ok(elsewhere)
      await fails(areaSave({ name: 'Wrong zone', zone_id: elsewhere }), /zone at the same location/, 'area zone must be at its location')
    }

    const area = await ok(areaSave({ name: 'Headhouse', area_type: 'gallery', zone_id: zone, is_priority: true, priority_reason: 'Within 35 ft of legs' }), 'area')
    const plain = await ok(areaSave({ name: 'Office hall', area_type: 'bogus', priority_reason: 'ignored' }), 'plain area')
    const plainRow = await one('forge_sanitation_areas', `id=eq.${plain}&select=area_type,priority_reason,is_priority`, 'plain row')

    assert.deepEqual(plainRow, { area_type: 'area', priority_reason: null, is_priority: false })
    await fails(rpc('forge_sanitation_zone_archive', { ...actor, p_zone_id: zone }), /areas in this zone/, 'zone with areas')
    console.log('ok - zones and areas')

    // -----------------------------------------------------------------------
    // Company checklists
    // -----------------------------------------------------------------------
    await fails(templateSave({ name: 'Empty', category: 'custom', sections: [] }), /at least one section/, 'empty checklist')
    await fails(
      templateSave({ name: 'Bad', category: 'custom', sections: [{ id: 's', title: 'S', questions: [{ id: 'a', label: 'A', riskLevel: 'high' }] }] }),
      /risk level/,
      'bad risk level'
    )
    await fails(templateSave({ name: 'Cat', category: 'nonsense', sections: SECTIONS }), /category/, 'bad category')
    const template = await ok(templateSave({ code: `C${RUN}`, name: 'Mill walk', category: 'dust', sections: SECTIONS, copied_from_id: daily.id }), 'template')
    let row = await one('forge_sanitation_templates', `id=eq.${template}&select=version,copied_from_id,organization_id`, 'template row')

    assert.deepEqual(row, { version: 1, copied_from_id: daily.id, organization_id: ORG })
    await ok(templateSave({ code: `C${RUN}`, name: 'Mill walk renamed', category: 'dust', sections: SECTIONS }, template), 'rename')
    row = await one('forge_sanitation_templates', `id=eq.${template}&select=version`, 'template row')
    assert.equal(row.version, 1, 'a rename keeps the version')
    await fails(templateSave({ code: `c${RUN}`, name: 'Dup', category: 'dust', sections: SECTIONS }), /already uses the code/, 'checklist code unique')
    console.log('ok - company checklists')

    // -----------------------------------------------------------------------
    // Inspections
    // -----------------------------------------------------------------------
    const client = `client-${RUN}-a`
    const inspection = await ok(start({ area_id: area, template_id: template, offline_client_id: client, shift: 'Day' }), 'start')
    const sameAgain = await ok(start({ area_id: area, template_id: template, offline_client_id: client }), 'start again')

    assert.equal(sameAgain, inspection, 'the same offline id returns the same inspection')
    let ins = await one('forge_sanitation_inspections', `id=eq.${inspection}&select=*`, 'inspection')

    assert.match(ins.inspection_number, new RegExp(`^SAN-${new Date().getFullYear()}-\\d{6}$`))
    assert.equal(ins.title, `${TAG} Mill walk renamed: ${TAG} Headhouse`)
    assert.equal(ins.zone_id, zone)
    assert.equal(ins.location_id, LOCATION)
    assert.equal(ins.is_preop, false)
    assert.deepEqual(ins.sections, SECTIONS)

    // The template changes; the inspection keeps its copy.
    const changed = [...SECTIONS, { id: 'extra', title: 'Extra', questions: [{ id: 'more', label: 'More', riskLevel: 'minor' }] }]

    await ok(templateSave({ code: `C${RUN}`, name: 'Mill walk renamed', category: 'dust', sections: changed }, template), 'change questions')
    row = await one('forge_sanitation_templates', `id=eq.${template}&select=version`, 'template row')
    assert.equal(row.version, 2, 'changing the questions makes a new version')
    ins = await one('forge_sanitation_inspections', `id=eq.${inspection}&select=sections,template_version`, 'inspection')
    assert.deepEqual(ins.sections, SECTIONS)
    assert.equal(ins.template_version, 1)

    await fails(save(inspection, { stray: { answer: 'pass' } }), /not on this checklist/, 'answer for another question')
    await fails(save(inspection, { floors: { answer: 'maybe' } }), /pass, fail or N\/A/, 'bad answer')
    await fails(save(inspection, { floors: { answer: 'fail', photos: [`${OTHER_ORG}/inspections/${inspection}/x`] } }), /does not belong/, 'foreign photo')
    await fails(save(inspection, { floors: { answer: 'fail', photos: [`${ORG}/inspections/${inspection}/../x`] } }), /does not belong/, 'photo path escape')
    const photo = `${ORG}/inspections/${inspection}/p1`

    await ok(save(inspection, { floors: { answer: 'fail', notes: 'Dust on floor', photos: [photo] } }), 'save with photo')
    await ok(save(inspection, { floors: { answer: 'fail', notes: 'Dust on floor near leg 2' }, ledges: { answer: 'pass' } }), 'save without photos')
    ins = await one('forge_sanitation_inspections', `id=eq.${inspection}&select=responses`, 'responses')
    assert.deepEqual(ins.responses.floors, { answer: 'fail', notes: 'Dust on floor near leg 2', photos: [photo] }, 'photos kept when not sent')
    assert.equal(ins.responses.ledges.answer, 'pass')

    await fails(complete(inspection, { signature: SIGNATURE }), /2 left/, 'unanswered questions')
    await fails(complete(inspection, { responses: { legs: { answer: 'pass' }, traps: { answer: 'fail' } }, signature: SIGNATURE }), /notes to every failed/, 'failure without notes')
    await fails(
      complete(inspection, { responses: { legs: { answer: 'pass' }, traps: { answer: 'fail', notes: 'Trap 4 missed' } } }),
      /must sign/,
      'no signature (a refused completion saves nothing)'
    )
    await ok(save(inspection, { legs: { answer: 'pass' }, traps: { answer: 'fail', notes: 'Trap 4 missed' } }), 'save the rest')
    await fails(complete(inspection, { signature: { kind: 'drawn', name: 'Dana', value: 'not-an-image' } }), /must sign/, 'drawn signature must be an image')

    const done = await ok(complete(inspection, { signature: SIGNATURE, notes: 'Walked with the lead' }), 'complete')
    const expected = rules.scoreInspection(SECTIONS, answers('pass', { floors: { answer: 'fail', notes: 'x' }, traps: { answer: 'fail', notes: 'y' } }), false)

    assert.equal(done.score, expected.score)
    assert.equal(done.score, 88)
    assert.equal(done.compliance_status, 'fail')
    assert.equal(done.findings.length, 2)
    ins = await one('forge_sanitation_inspections', `id=eq.${inspection}&select=*`, 'completed')
    assert.equal(ins.status, 'completed')
    assert.equal(ins.severity_max, 'major')
    assert.equal(ins.failed_count, 2)
    assert.equal(ins.signature.name, 'Dana Inspector')
    const findings = await ok(rest('forge_sanitation_findings', `inspection_id=eq.${inspection}&select=*&order=finding_number`), 'findings')
    const floors = findings.find(f => f.question_key === 'floors')

    assert.equal(floors.severity, 'major')
    assert.equal(floors.category, 'dust')
    assert.equal(floors.description, 'Dust on floor near leg 2')
    assert.deepEqual(floors.photos, [photo])
    assert.deepEqual(floors.regulation_refs, ['OSHA 29 CFR 1910.272(j)(2)'])
    assert.equal(floors.area_id, area)
    assert.equal(floors.recurrence_count, 1)
    assert.equal(floors.stop_work, false)
    assert.match(floors.finding_number, /^FND-\d{4}-\d{6}$/)
    assert.equal(findings.find(f => f.question_key === 'traps').severity, 'minor')

    await fails(save(inspection, { ledges: { answer: 'fail' } }), /completed/, 'completed inspections are locked')
    await fails(rpc('forge_sanitation_inspection_discard', { ...actor, p_inspection_id: inspection, p_reason: 'x' }), /in progress/, 'cannot discard completed')
    assert.match(asPostgres(`update public.forge_sanitation_inspections set notes = 'x' where id = '${inspection}'`, true), /completed inspection can't be changed/)
    console.log('ok - inspection: copy, answers, photos, completion rules, score, findings, locked')

    // Scoring is the same in the database and the TypeScript rules.
    for (const [responses, preop] of [
      [answers('pass'), false],
      [answers('na'), true],
      [answers('pass', { legs: { answer: 'fail', notes: 'x' } }), false],
      [answers('pass', { ledges: { answer: 'fail', notes: 'x' } }), true],
      [answers('fail', { floors: { answer: 'fail', notes: 'a' }, ledges: { answer: 'fail', notes: 'b' }, legs: { answer: 'pass' }, traps: { answer: 'fail', notes: 'c' } }), false],
      [{ floors: { answer: 'pass' } }, false]
    ]) {
      const db = await ok(rpc('forge_sanitation_score', { p_sections: SECTIONS, p_responses: responses, p_preop: preop }), 'score')
      const ts = rules.scoreInspection(SECTIONS, responses, preop)

      assert.equal(Number(db.score), ts.score)
      assert.equal(db.compliance_status, ts.complianceStatus)
      assert.equal(db.severity_max, ts.severityMax)
      assert.deepEqual(db.unanswered, ts.unanswered)
      assert.deepEqual(db.no_notes, ts.noNotes)
      assert.deepEqual(db.failed.map(f => [f.question_key, f.severity]), ts.failed.map(f => [f.questionKey, f.severity]))
    }
    console.log('ok - scoring matches the TypeScript rules')

    // Recurrence: the same question failing again in the same area.
    const second = await ok(start({ area_id: area, template_id: template }), 'second')
    // Started after the questions changed, so it has version 2's extra question.
    const secondDone = await ok(
      complete(second, { responses: answers('pass', { floors: { answer: 'fail', notes: 'Again' }, more: { answer: 'na' } }), signature: SIGNATURE }),
      'second complete'
    )

    assert.equal(secondDone.findings[0].recurrence_count, 2)
    const repeat = await one('forge_sanitation_findings', `id=eq.${secondDone.findings[0].id}&select=is_recurring,recurrence_count`, 'repeat')

    assert.deepEqual(repeat, { is_recurring: true, recurrence_count: 2 })
    console.log('ok - recurrence by question and area')

    // Pre-op: any failure holds production; a critical one also stops work.
    const preopTemplate = builtins.find(t => t.code === 'SAN-PREOP')
    const preop = await ok(start({ area_id: area, template_id: preopTemplate.id }), 'preop')
    const preopRow = await one('forge_sanitation_inspections', `id=eq.${preop}&select=is_preop,sections`, 'preop row')

    assert.equal(preopRow.is_preop, true)
    const preopQuestions = preopRow.sections.flatMap(s => s.questions)
    const critical = preopQuestions.find(q => q.riskLevel === 'critical' || q.autoFail)
    const preopAnswers = Object.fromEntries(preopQuestions.map(q => [q.id, { answer: q.id === critical.id ? 'fail' : 'pass', notes: q.id === critical.id ? 'Residue on spout' : '' }]))
    const preopDone = await ok(complete(preop, { responses: preopAnswers, signature: { kind: 'drawn', name: 'Dana', value: 'data:image/png;base64,iVBORw0KGgo=' } }), 'preop complete')

    assert.equal(preopDone.compliance_status, 'production_hold')
    const hold = await one('forge_sanitation_findings', `id=eq.${preopDone.findings[0].id}&select=severity,stop_work,product_hold,category`, 'hold')

    assert.deepEqual(hold, { severity: 'critical', stop_work: true, product_hold: true, category: 'preop' })
    console.log('ok - pre-op production hold')

    // Discard.
    const scrap = await ok(start({ location_id: LOCATION, template_id: template }), 'scrap')

    await fails(rpc('forge_sanitation_inspection_discard', { ...actor, p_inspection_id: scrap, p_reason: ' ' }), /why/, 'discard needs a reason')
    await ok(rpc('forge_sanitation_inspection_discard', { ...actor, p_inspection_id: scrap, p_reason: `${TAG} wrong area` }), 'discard')
    await fails(save(scrap, { floors: { answer: 'pass' } }), /discarded/, 'discarded is locked')
    console.log('ok - discard')

    // -----------------------------------------------------------------------
    // Findings
    // -----------------------------------------------------------------------
    await fails(rpc('forge_sanitation_finding_create', { ...actor, p_data: { area_id: area, title: ' ' } }), /title/, 'finding needs a title')
    await fails(rpc('forge_sanitation_finding_create', { ...actor, p_data: { area_id: area, title: 'x', severity: 'huge' } }), /Severity/, 'bad severity')
    const manual = await ok(
      rpc('forge_sanitation_finding_create', { ...actor, p_data: { area_id: area, category: 'Housekeeping', title: `${TAG} Spilled rice at bin 3`, severity: 'observation', regulation: '21 CFR 117.35(a)' } }),
      'manual finding'
    )
    const manual2 = await ok(rpc('forge_sanitation_finding_create', { ...actor, p_data: { area_id: area, category: 'housekeeping', title: `${TAG} More spill` } }), 'manual finding 2')

    assert.equal(manual.recurrence_count, 1)
    assert.equal(manual2.recurrence_count, 2, 'by-hand findings recur by category')
    const status = (to, note) => rpc('forge_sanitation_finding_status', { ...actor, p_finding_id: manual.id, p_status: to, p_note: note })

    await fails(status('open', 'x'), /can't be moved/, 'open to open')
    await ok(status('in_progress', null), 'start')
    await fails(status('closed', ''), /how the finding was corrected/, 'close needs a note')
    await ok(status('closed', 'Swept and bin 3 seal replaced'), 'close')
    let finding = await one('forge_sanitation_findings', `id=eq.${manual.id}&select=status,close_note,closed_by`, 'closed')

    assert.deepEqual(finding, { status: 'closed', close_note: 'Swept and bin 3 seal replaced', closed_by: ADMIN })
    await fails(status('open', ''), /why the finding is being reopened/, 'reopen needs a note')
    await ok(status('open', 'Spill is back'), 'reopen')
    finding = await one('forge_sanitation_findings', `id=eq.${manual.id}&select=status,closed_at`, 'reopened')
    assert.deepEqual(finding, { status: 'open', closed_at: null })
    await fails(
      rpc('forge_sanitation_link_capa', { ...actor, p_finding_id: manual.id, p_capa_id: '00000000-0000-4000-8000-000000000000' }),
      /same company|foreign key|violates/,
      'unknown corrective action'
    )
    assert.match(asPostgres(`update public.forge_sanitation_findings set severity = 'minor' where id = '${floors.id}'`, true), /kept as recorded/)
    console.log('ok - findings: by hand, start, close, reopen')

    // -----------------------------------------------------------------------
    // Dust
    // -----------------------------------------------------------------------
    await fails(dust({ area_id: area, depth: -1 }), /0 or more/, 'negative depth')
    await fails(dust({ area_id: area, depth: 'lots' }), /0 or more/, 'not a number')
    const under = await ok(dust({ area_id: area, depth: 3.1, unit: 'mm', surface: 'Floor' }), 'under')

    assert.equal(Number(under.depth_in), rules.toInches(3.1, 'mm'))
    assert.equal(under.exceeds, false)
    assert.equal(under.finding_id, null)
    const over = await ok(dust({ area_id: area, depth: 3.2, unit: 'mm', surface: 'Beam', measurement_point: 'Leg 2' }), 'over')

    assert.equal(over.exceeds, true, '3.2 mm is over 1/8 in in a priority area')
    assert.match(over.measurement_number, /^DUST-\d{4}-\d{6}$/)
    const dustFinding = await one('forge_sanitation_findings', `id=eq.${over.finding_id}&select=*`, 'dust finding')

    assert.equal(dustFinding.severity, 'critical')
    assert.equal(dustFinding.category, 'dust')
    assert.equal(dustFinding.dust_id, over.id)
    assert.deepEqual(dustFinding.regulation_refs, ['OSHA 29 CFR 1910.272(j)(2)'])
    assert.match(dustFinding.description, /3\.2 mm \(0\.126 in\), over the 0\.125 in action level at .*Headhouse, Beam, Leg 2/)
    const notPriority = await ok(dust({ area_id: plain, depth: 1, unit: 'in' }), 'not priority')

    assert.equal(notPriority.exceeds, false, 'outside a priority area there is no fixed limit')
    const markedPriority = await ok(dust({ area_id: plain, depth: 1, unit: 'in', is_priority: true }), 'marked priority')

    assert.equal(markedPriority.exceeds, true)
    await ok(rpc('forge_sanitation_profile_save', { ...actor, p_location_id: LOCATION, p_data: { dust_threshold_in: 0.25 } }), 'raise threshold')
    const raised = await ok(dust({ area_id: area, depth: 0.2 }), 'raised')

    assert.equal(raised.exceeds, false)
    assert.equal(Number(raised.threshold_in), 0.25)
    await fails(dust({ area_id: area, depth: 0.1, inspection_id: inspection }), /in progress/, 'dust on a completed inspection')
    const live = await ok(start({ area_id: area, template_id: template }), 'live')
    const linked = await ok(dust({ area_id: area, depth: 0.1, inspection_id: live, photos: [`${ORG}/dust/${RUN}/a`] }), 'linked')

    assert.equal((await one('forge_sanitation_dust', `id=eq.${linked.id}&select=inspection_id`, 'linked')).inspection_id, live)
    await fails(dust({ area_id: area, depth: 0.1, photos: [`${ORG}/inspections/x`] }), /does not belong/, 'dust photo path')
    if (otherLocation) {
      const otherArea = await ok(areaSave({ location_id: otherLocation.id, name: 'Elsewhere' }), 'other area')

      await fails(dust({ area_id: otherArea, depth: 0.1, inspection_id: live }), /inspection's location/, 'area at another location')
    }
    assert.match(asPostgres(`update public.forge_sanitation_dust set depth = 0 where id = '${over.id}'`, true), /kept as recorded/)
    await ok(rpc('forge_sanitation_inspection_discard', { ...actor, p_inspection_id: live, p_reason: `${TAG} test` }), 'discard live')
    console.log('ok - dust: units, priority areas, action level, finding, inspection link')

    // -----------------------------------------------------------------------
    // Guards
    // -----------------------------------------------------------------------
    assert.match(
      asPostgres(`insert into public.forge_sanitation_zones (organization_id, location_id, name) values ('${ORG}', '${LOCATION}', 'x')`, false),
      /only through the Sanitation workflow/
    )
    assert.match(
      asPostgres(`insert into public.forge_sanitation_zones (organization_id, location_id, name) values ('${ORG}', '${OTHER_LOCATION}', 'x')`, true),
      /same company/
    )
    assert.match(
      asPostgres(
        `insert into public.forge_sanitation_zones (id, organization_id, location_id, name) select 'ffffffff-0000-4000-8000-000000030a0a'::uuid, '${OTHER_ORG}', id, 'other' from public.locations where organization_id = '${OTHER_ORG}' limit 1;
         update public.forge_sanitation_areas set zone_id = 'ffffffff-0000-4000-8000-000000030a0a' where id = '${area}'`,
        true
      ),
      /same company/
    )
    assert.match(asPostgres(`delete from public.forge_sanitation_findings where id = '${manual.id}'`, true), /can't be deleted/)
    assert.match(asPostgres(`delete from public.forge_sanitation_activity where subject_id = '${area}'`, true), /can't be deleted/)
    await fails(start({ location_id: OTHER_LOCATION, template_id: template }), /company's locations/, "another company's location")
    await fails(
      rpc('forge_sanitation_inspection_start', { p_organization_id: OTHER_ORG, p_actor_user_id: ADMIN, p_data: { location_id: OTHER_LOCATION, template_id: template } }),
      /Choose a checklist/,
      "another company's checklist"
    )
    console.log('ok - guards')

    // -----------------------------------------------------------------------
    // No direct access
    // -----------------------------------------------------------------------
    for (const table of ['forge_sanitation_profiles', 'forge_sanitation_zones', 'forge_sanitation_areas', 'forge_sanitation_templates', 'forge_sanitation_inspections', 'forge_sanitation_findings', 'forge_sanitation_dust', 'forge_sanitation_activity']) {
      const asUser = await rest(table, 'select=id&limit=1', { token: user.access_token })
      const asAnon = await rest(table, 'select=id&limit=1', { token: ANON_KEY })

      assert.ok(asUser.status >= 400 || (Array.isArray(asUser.data) && asUser.data.length === 0), table + ' is closed to signed-in users')
      assert.ok(asAnon.status >= 400 || (Array.isArray(asAnon.data) && asAnon.data.length === 0), table + ' is closed to anon')
    }
    await fails(rpc('forge_sanitation_finding_create', { ...actor, p_actor_user_id: USER, p_data: {} }, { token: user.access_token }), /permission denied|not find/, 'rpc as user')
    await fails(rpc('forge_sanitation_score', { p_sections: [], p_responses: {}, p_preop: false }, { token: ANON_KEY }), /permission denied|not find/, 'rpc as anon')
    console.log('ok - no direct access for anon or signed-in users')

    // -----------------------------------------------------------------------
    // Permissions, grants, menu
    // -----------------------------------------------------------------------
    const permissions = await ok(rest('forge_permission_registry', 'permission_key=in.(sanitation.view,sanitation.inspect,sanitation.manage)&select=id,permission_key,feature_key'), 'permissions')

    assert.deepEqual(permissions.map(row => row.permission_key).sort(), ['sanitation.inspect', 'sanitation.manage', 'sanitation.view'])
    const roles = await ok(rest('forge_tenant_roles', 'select=id,role_key'), 'roles')
    const grants = await ok(rest('forge_tenant_role_permissions', `select=role_id,permission_id,scope&permission_id=in.(${permissions.map(row => row.id).join(',')})`), 'grants')

    const grantsFor = roleKey => {
      const role = roles.find(r => r.role_key === roleKey)

      return Object.fromEntries((role ? grants.filter(g => g.role_id === role.id) : []).map(g => [permissions.find(p => p.id === g.permission_id).permission_key, g.scope]))
    }

    assert.deepEqual(grantsFor('read-only'), { 'sanitation.view': 'organization' })
    // Slice 30b gives employees view (and clean) at their location so cleaners can work their tasks.
    assert.deepEqual(grantsFor('employee'), { 'sanitation.view': 'location' })
    assert.deepEqual(grantsFor('supervisor'), { 'sanitation.view': 'location', 'sanitation.inspect': 'location' })
    assert.equal(grantsFor('location-administrator')['sanitation.manage'], 'location')
    assert.equal(grantsFor('company-owner')['sanitation.manage'], 'organization')
    const menu = await ok(rest('forge_experience_elements', 'element_key=eq.nav.sanitation&select=route,category'), 'menu')

    assert.deepEqual(menu, [{ route: '/sanitation', category: 'Compliance Programs' }])
    const source = await ok(rest('forge_lookup_options', 'option_key=eq.sanitation_finding&select=label'), 'capa source')

    assert.equal(source.length, 1)
    console.log('ok - permissions, grants, menu and corrective action source')
  } finally {
    const restoreProfile = profileBefore
      ? `update public.forge_sanitation_profiles p set facility_types = o.facility_types, frameworks = o.frameworks, dust_threshold_in = o.dust_threshold_in, dust_unit = o.dust_unit, independent_verification = o.independent_verification, notes = o.notes from json_populate_record(null::public.forge_sanitation_profiles, '${JSON.stringify(profileBefore).replace(/'/g, "''")}') o where p.location_id = '${LOCATION}';`
      : `delete from public.forge_sanitation_profiles where location_id = '${LOCATION}';`

    psql(
      `begin; set local session_replication_role = replica;
       create temp table s30_areas on commit drop as select id from public.forge_sanitation_areas where organization_id = '${ORG}' and name like '${TAG}%';
       create temp table s30_templates on commit drop as select id from public.forge_sanitation_templates where organization_id = '${ORG}' and name like '${TAG}%';
       create temp table s30_inspections on commit drop as select id from public.forge_sanitation_inspections where organization_id = '${ORG}' and (area_id in (select id from s30_areas) or template_id in (select id from s30_templates));
       create temp table s30_findings on commit drop as select id from public.forge_sanitation_findings where organization_id = '${ORG}' and (inspection_id in (select id from s30_inspections) or area_id in (select id from s30_areas));
       create temp table s30_dust on commit drop as select id from public.forge_sanitation_dust where organization_id = '${ORG}' and (area_id in (select id from s30_areas) or inspection_id in (select id from s30_inspections));
       create temp table s30_zones on commit drop as select id from public.forge_sanitation_zones where organization_id = '${ORG}' and (name like '${TAG}%' or (location_id = '${LOCATION}' and archived_at is null and id <> all ('{${zonesBefore.join(',')}}'::uuid[])));
       delete from public.forge_sanitation_activity where subject_id in (select id from s30_areas union all select id from s30_templates union all select id from s30_inspections union all select id from s30_findings union all select id from s30_dust union all select id from s30_zones)
         or (subject_type = 'profile' and subject_id = '${LOCATION}' and created_at > now() - interval '1 hour' and actor_user_id = '${ADMIN}');
       delete from public.forge_sanitation_findings where id in (select id from s30_findings);
       delete from public.forge_sanitation_dust where id in (select id from s30_dust);
       delete from public.forge_sanitation_inspections where id in (select id from s30_inspections);
       delete from public.forge_sanitation_templates where id in (select id from s30_templates);
       delete from public.forge_sanitation_areas where id in (select id from s30_areas);
       delete from public.forge_sanitation_zones where id in (select id from s30_zones);
       ${restoreProfile}
       commit;`
    )
  }

  console.log('\nport-s30 sanitation database checks passed')
}

main().catch(error => {
  console.error(error)
  process.exit(1)
})
