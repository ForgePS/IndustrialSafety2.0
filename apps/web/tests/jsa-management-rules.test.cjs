/**
 * JSA Management Module: unit tests for the risk engine (forgeJsaRiskRules.ts), workflow gates
 * (forgeJsaWorkflowRules.ts) and template package rules (forgeJsaTemplateRules.ts), plus the rice
 * template package acceptance tests.
 * Run: node --experimental-strip-types --test apps/web/tests/jsa-management-rules.test.cjs
 */
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('fs')
const path = require('path')

const risk = require(path.join(__dirname, '../src/lib/forgeJsaRiskRules.ts'))
const flow = require(path.join(__dirname, '../src/lib/forgeJsaWorkflowRules.ts'))
const tpl = require(path.join(__dirname, '../src/lib/forgeJsaTemplateRules.ts'))

const RICE_DIR = path.join(__dirname, '../seeds/jsa/industries/rice-processing')
const manifest = JSON.parse(fs.readFileSync(path.join(RICE_DIR, 'manifest.json'), 'utf8'))
const riceTemplateFiles = fs.readdirSync(path.join(RICE_DIR, 'templates')).filter(f => f.endsWith('.json'))
const riceTemplates = riceTemplateFiles.map(f => JSON.parse(fs.readFileSync(path.join(RICE_DIR, 'templates', f), 'utf8')))
const SOURCE_MISSING = riceTemplates.length === 0
  ? 'BLOCKED: Forge_Rice_JSA_Manual.docx and Forge_Rice_JSA_Master_Register.xlsx were not provided; no authored template content to import'
  : false

test('a regulatory reference names its authority once', () => {
  assert.equal(flow.regulatoryReferenceLabel('OSHA', '29 CFR 1910.147'), 'OSHA 29 CFR 1910.147')
  assert.equal(flow.regulatoryReferenceLabel('NFPA', 'NFPA 660'), 'NFPA 660')
  assert.equal(flow.regulatoryReferenceLabel('nfpa', 'NFPA 660'), 'NFPA 660')
  assert.equal(flow.regulatoryReferenceLabel('State OSHA', 'OSHA 5'), 'State OSHA OSHA 5')
  assert.equal(flow.regulatoryReferenceLabel('EPA', 'EPAct 1'), 'EPA EPAct 1')
  assert.equal(flow.regulatoryReferenceLabel(null, 'NFPA 660'), 'NFPA 660')
})

// ----------------------------------------------------------------------------- risk engine
test('risk score is likelihood x severity across the full 5 x 5 matrix', () => {
  for (let l = 1; l <= 5; l++) for (let s = 1; s <= 5; s++) assert.equal(risk.calculateRiskScore(l, s), l * s)
  assert.equal(risk.calculateRiskScore('almost_certain', 'catastrophic'), 25)
  assert.equal(risk.calculateRiskScore('rare', 'insignificant'), 1)
  assert.equal(risk.calculateRiskScore('3', '4'), 12)
})

test('incomplete or invalid assessments are null, never zero', () => {
  for (const [l, s] of [[null, 3], [3, null], [undefined, undefined], ['', 2], [0, 3], [6, 1], [2.5, 2], ['bogus', 2]]) {
    assert.equal(risk.calculateRiskScore(l, s), null, JSON.stringify([l, s]))
  }
  const a = risk.assessRisk(null, 4)
  assert.equal(a.score, null)
  assert.equal(a.band, null)
  assert.equal(a.complete, false)
})

test('default classification: 1-4 Low, 5-9 Moderate, 10-16 High, 17-25 Critical', () => {
  const expected = { 1: 'low', 4: 'low', 5: 'moderate', 9: 'moderate', 10: 'high', 16: 'high', 17: 'critical', 25: 'critical' }
  for (const [score, band] of Object.entries(expected)) assert.equal(risk.classifyRiskScore(Number(score)).band, band)
  assert.equal(risk.classifyRiskScore(0), null)
  assert.equal(risk.classifyRiskScore(null), null)
  assert.equal(risk.classifyRiskScore(26), null)
  assert.deepEqual(risk.DEFAULT_JSA_RISK_THRESHOLDS.map(t => t.color), ['green', 'yellow', 'orange', 'red'])
})

test('tenant thresholds must be contiguous 1..25 and ordered', () => {
  assert.deepEqual(risk.validateRiskThresholds(risk.DEFAULT_JSA_RISK_THRESHOLDS), { ok: true })
  const custom = [
    { band: 'low', label: 'Low', min: 1, max: 3, color: 'green' },
    { band: 'moderate', label: 'Moderate', min: 4, max: 8, color: 'yellow' },
    { band: 'high', label: 'High', min: 9, max: 14, color: 'orange' },
    { band: 'critical', label: 'Critical', min: 15, max: 25, color: 'red' }
  ]
  assert.deepEqual(risk.validateRiskThresholds(custom), { ok: true })
  assert.equal(risk.classifyRiskScore(9, custom).band, 'high')
  assert.equal(risk.validateRiskThresholds([{ ...custom[0], max: 2 }, ...custom.slice(1)]).ok, false)
  assert.equal(risk.validateRiskThresholds(custom.slice(0, 3)).ok, false)
  assert.equal(risk.validateRiskThresholds([custom[1], { ...custom[0], min: 9, max: 25 }].map((t, i) => ({ ...t, min: i ? 9 : 1, max: i ? 25 : 8 }))).ok, false)
})

test('hazard risk: validated residual is preferred; missing validated stays missing', () => {
  const r = risk.assessHazardRisk({ initialLikelihood: 4, initialSeverity: 5, residualLikelihood: 2, residualSeverity: 5 })
  assert.equal(r.initial.score, 20)
  assert.equal(r.initial.band, 'critical')
  assert.equal(r.residual.score, 10)
  assert.equal(r.validated.score, null)
  assert.equal(r.effectiveResidual.source, 'provisional')
  const v = risk.assessHazardRisk({ initialLikelihood: 4, initialSeverity: 5, residualLikelihood: 2, residualSeverity: 5, validatedLikelihood: 1, validatedSeverity: 5 })
  assert.equal(v.effectiveResidual.source, 'validated')
  assert.equal(v.effectiveResidual.score, 5)
})

test('maximum JSA risk ignores missing scores and counts them instead', () => {
  const summary = risk.summarizeJsaRisk([
    { initialLikelihood: 3, initialSeverity: 3, residualLikelihood: 1, residualSeverity: 3 },
    { initialLikelihood: 5, initialSeverity: 4 },
    { initialLikelihood: null, initialSeverity: 2 }
  ])
  assert.equal(summary.maxInitialScore, 20)
  assert.equal(summary.maxInitialBand, 'critical')
  assert.equal(summary.maxResidualScore, 3)
  assert.equal(summary.incompleteInitial, 1)
  assert.equal(summary.incompleteResidual, 2)
  assert.equal(summary.maxValidatedScore, null)
  assert.equal(summary.missingValidated, 3)
  assert.equal(risk.summarizeJsaRisk([]).maxInitialScore, null)
})

test('risk matrix grid is 5 x 5 with likelihood 5 on top', () => {
  const grid = risk.buildRiskMatrixGrid()
  assert.equal(grid.length, 5)
  assert.equal(grid[0][4].score, 25)
  assert.equal(grid[0][4].band, 'critical')
  assert.equal(grid[4][0].score, 1)
  assert.equal(grid[4][0].band, 'low')
})

test('high and critical residual risk block approval under the default policy', () => {
  assert.equal(risk.residualBandBlocksApproval('critical'), true)
  assert.equal(risk.residualBandBlocksApproval('high'), true)
  assert.equal(risk.residualBandBlocksApproval('moderate'), false)
  assert.equal(risk.residualBandBlocksApproval('high', { blockHighResidual: false, blockCriticalResidual: true }), false)
})

// ----------------------------------------------------------------------------- workflow gates
const completeChecklist = Object.fromEntries(flow.VALIDATION_CHECKLIST_ITEMS.map(i => [i.key, { status: 'complete' }]))
const readySnapshot = () => ({
  riskMatrixId: 'm1',
  emergencyProcedures: 'Call 911',
  stopWorkCriteria: 'Guard missing',
  validationStatus: 'validated',
  checklist: { ...completeChecklist },
  steps: [{ id: 's1' }, { id: 's2' }],
  hazards: [
    { id: 'h1', step_id: 's1', risk_score: 20, residual_score: 5, validated_score: 5, validated_band_key: 'moderate' },
    { id: 'h2', step_id: 's2', risk_score: 6, residual_score: 4, validated_score: 4, validated_band_key: 'low' }
  ],
  controls: [
    { hazard_id: 'h1', mandatory: true, verification_required: true, control_status: 'verified' },
    { hazard_id: 'h2', mandatory: false, verification_required: false, control_status: 'proposed' }
  ],
  permits: [{ required: true, verification_requirements: 'Verify zero energy' }],
  approvals: [
    { approval_stage: 'supervisor_review', decision: 'approved' },
    { approval_stage: 'safety_manager_review', decision: 'approved' }
  ]
})
const codes = blockers => blockers.map(b => b.code)

test('a complete, validated, signed JSA has no approval blockers', () => {
  assert.deepEqual(flow.approvalBlockers(readySnapshot(), 'approved'), [])
})

test('missing site validation blocks approval', () => {
  const s = readySnapshot()
  s.validationStatus = 'in_progress'
  s.checklist = { equipment_inspection: { status: 'complete' }, rescue_capability: { status: 'not_applicable' } }
  const c = codes(flow.approvalBlockers(s, 'approved'))
  assert.ok(c.includes('not_validated'))
  assert.equal(c.filter(x => x === 'validation_item_incomplete').length, flow.VALIDATION_CHECKLIST_ITEMS.length - 1)
})

test('not-applicable validation items need a justification', () => {
  const s = readySnapshot()
  s.checklist.rescue_capability = { status: 'not_applicable', notes: '  ' }
  assert.deepEqual(codes(flow.approvalBlockers(s, 'validation_complete')), ['validation_item_incomplete'])
  s.checklist.rescue_capability = { status: 'not_applicable', notes: 'No elevated or confined work' }
  assert.deepEqual(flow.approvalBlockers(s, 'validation_complete'), [])
})

test('missing risk assessments, controls and unacceptable residual risk block approval', () => {
  const s = readySnapshot()
  s.hazards[0].validated_score = null
  s.hazards[1].residual_score = null
  s.hazards.push({ id: 'h3', step_id: 's2', risk_score: null, residual_score: 2, validated_score: 12, validated_band_key: 'high' })
  const c = codes(flow.approvalBlockers(s, 'approved'))
  for (const code of ['validated_risk_missing', 'residual_risk_missing', 'initial_risk_missing', 'hazard_without_control', 'residual_risk_unacceptable']) {
    assert.ok(c.includes(code), code)
  }
  const relaxed = { ...flow.DEFAULT_APPROVAL_POLICY, blockHighResidual: false }
  assert.ok(!codes(flow.approvalBlockers(s, 'approved', relaxed)).includes('residual_risk_unacceptable'))
})

test('missing mandatory safeguards or permit verification block approval regardless of score', () => {
  const s = readySnapshot()
  s.controls[0].control_status = 'proposed'
  s.permits.push({ required: true, verification_requirements: '' })
  const c = codes(flow.approvalBlockers(s, 'approved'))
  assert.ok(c.includes('mandatory_control_unverified'))
  assert.ok(c.includes('permit_verification_missing'))
  const t = readySnapshot()
  t.controls[1] = { hazard_id: 'h2', mandatory: true, verification_required: false, control_status: 'not_verified' }
  assert.ok(codes(flow.approvalBlockers(t, 'approved')).includes('mandatory_control_unverified'))
})

test('emergency procedures, stop-work criteria and signatures are required', () => {
  const s = readySnapshot()
  s.emergencyProcedures = ' '
  s.stopWorkCriteria = null
  s.approvals = [{ approval_stage: 'supervisor_review', decision: 'changes_requested' }]
  const c = codes(flow.approvalBlockers(s, 'approved', { ...flow.DEFAULT_APPROVAL_POLICY, additionalApprovalStages: ['plant_manager'] }))
  assert.ok(c.includes('emergency_procedures_missing'))
  assert.ok(c.includes('stop_work_criteria_missing'))
  assert.equal(c.filter(x => x === 'signature_missing').length, 3)
  assert.ok(!codes(flow.approvalBlockers(s, 'validation_complete')).includes('signature_missing'))
})

test('only draft and changes-requested revisions are editable; approved revisions are immutable', () => {
  for (const status of ['draft', 'changes_requested']) assert.equal(flow.isContentEditable(status), true)
  for (const status of ['site_validation', 'supervisor_review', 'safety_manager_review', 'approved', 'active', 'superseded', 'suspended', 'archived']) {
    assert.equal(flow.isContentEditable(status), false, status)
  }
  assert.equal(flow.isValidationEditable('site_validation'), true)
  assert.equal(flow.isValidationEditable('approved'), false)
})

test('only active, site-validated revisions may be represented as field-use documents', () => {
  assert.equal(flow.isAuthorizedForFieldUse({ status: 'active', validation_status: 'validated' }), true)
  assert.equal(flow.isAuthorizedForFieldUse({ status: 'active', validation_status: 'not_validated' }), false)
  assert.equal(flow.isAuthorizedForFieldUse({ status: 'approved', validation_status: 'validated' }), false)
  assert.equal(flow.isAuthorizedForFieldUse({ status: 'active', validation_status: 'validated', archived_at: '2026-01-01' }), false)
  assert.equal(flow.documentBanner({ status: 'draft' }), 'DRAFT - NOT APPROVED FOR OPERATIONAL USE')
  assert.equal(flow.documentBanner({ status: 'site_validation' }), flow.DRAFT_BANNER)
  assert.equal(flow.documentBanner({ status: 'active', validation_status: 'validated' }), null)
  assert.match(flow.documentBanner({ status: 'superseded', validation_status: 'validated' }), /SUPERSEDED/)
  assert.match(flow.documentBanner({ status: 'active', validation_status: 'not_validated' }), /NOT APPROVED/)
})

test('review decisions validate signatures and comments', () => {
  assert.equal(flow.validateDecisionInput({ stage: 'supervisor_review', decision: 'approved', signatureMethod: 'typed_name', signatureName: 'Pat Lee' }), null)
  assert.match(flow.validateDecisionInput({ stage: 'supervisor_review', decision: 'approved', signatureMethod: 'typed_name', signatureName: '' }), /sign/)
  assert.match(flow.validateDecisionInput({ stage: 'supervisor_review', decision: 'rejected' }), /comment/)
  assert.match(flow.validateDecisionInput({ stage: 'site_validation', decision: 'approved', signatureMethod: 'typed_name', signatureName: 'Pat Lee' }), /Invalid decision/)
  assert.match(flow.validateDecisionInput({ stage: 'supervisor_review', decision: 'approved', signatureMethod: 'drawn', signatureName: 'Pat Lee', signatureData: 'x' }), /Draw/)
  assert.equal(flow.validateDecisionInput({ stage: 'plant_manager', decision: 'approved', signatureMethod: 'typed_name', signatureName: 'Pat Lee' }, ['plant_manager']), null)
  assert.match(flow.validateDecisionInput({ stage: 'plant_manager', decision: 'rejected', comments: 'no' }, ['plant_manager']), /Invalid decision/)
  assert.match(flow.validateDecisionInput({ stage: 'nope', decision: 'approved' }), /Unknown/)
})

test('signature payload is deterministic and binds signer, record and decision', () => {
  const parts = { organizationId: 'o', jsaId: 'j', rowVersion: 3, stage: 'supervisor_review', decision: 'approved', signerUserId: 'u', signatureName: ' Pat Lee ', signedAt: '2026-12-21T00:00:00.000Z' }
  assert.equal(flow.signaturePayload(parts), 'forge-jsa-signature-v1|o|j|3|supervisor_review|approved|u|Pat Lee|2026-12-21T00:00:00.000Z')
  assert.notEqual(flow.signaturePayload(parts), flow.signaturePayload({ ...parts, decision: 'rejected' }))
})

test('review scheduling: next review date and due states', () => {
  assert.equal(flow.nextReviewDate('2026-01-01T00:00:00.000Z', 365), '2027-01-01T00:00:00.000Z')
  assert.equal(flow.nextReviewDate(null, 365), null)
  const now = new Date('2026-12-21T00:00:00Z')
  assert.equal(flow.reviewState('2026-12-01T00:00:00Z', now), 'overdue')
  assert.equal(flow.reviewState('2027-01-05T00:00:00Z', now), 'due_soon')
  assert.equal(flow.reviewState('2027-06-01T00:00:00Z', now), 'current')
  assert.equal(flow.reviewState(null, now), 'none')
})

test('pre-job briefing authorization requires verification, permits, crew acknowledgment and no open hazards', () => {
  const state = {
    jsaAuthorizedForFieldUse: true,
    verification: Object.fromEntries(flow.BRIEFING_VERIFICATION_ITEMS.map(i => [i.key, true])),
    requiredPermitTypes: ['hot_work'],
    permitVerification: [{ permit_type_key: 'hot_work', verified: true }],
    openHazardReports: 0,
    reassessmentRequired: false,
    participants: [{ requires_acknowledgement: true, acknowledged_at: '2026-12-21T08:00:00Z' }]
  }
  assert.deepEqual(flow.briefingAuthorizationBlockers(state), [])
  assert.equal(flow.briefingAuthorizationBlockers({ ...state, jsaAuthorizedForFieldUse: false }).length, 1)
  assert.match(flow.briefingAuthorizationBlockers({ ...state, permitVerification: [] })[0], /permit/)
  assert.match(flow.briefingAuthorizationBlockers({ ...state, openHazardReports: 1 })[0], /reassessed/)
  assert.match(flow.briefingAuthorizationBlockers({ ...state, verification: { ...state.verification, ppe: false } })[0], /PPE/)
  assert.match(flow.briefingAuthorizationBlockers({ ...state, participants: [{ requires_acknowledgement: true, acknowledged_at: null }] })[0], /acknowledged/)
  assert.match(flow.briefingAuthorizationBlockers({ ...state, participants: [] })[0], /crew/)
})

test('acknowledgment status is measured against the current effective revision', () => {
  const a = { personnel_id: 'p1', due_date: '2026-12-31', completion_status: 'assigned' }
  assert.equal(flow.acknowledgmentStatus(a, [{ personnel_id: 'p1', jsa_id: 'rev1' }], 'rev1', '2026-12-21'), 'acknowledged')
  assert.equal(flow.acknowledgmentStatus(a, [{ personnel_id: 'p1', jsa_id: 'rev0' }], 'rev1', '2026-12-21'), 'previous_revision')
  assert.equal(flow.acknowledgmentStatus(a, [], 'rev1', '2026-12-21'), 'outstanding')
  assert.equal(flow.acknowledgmentStatus(a, [], 'rev1', '2027-01-05'), 'overdue')
  assert.equal(flow.acknowledgmentStatus(a, [{ personnel_id: 'p2', jsa_id: 'rev1' }], 'rev1', '2026-12-21'), 'outstanding')
})

// ----------------------------------------------------------------------------- template rules
const goodTemplate = () => ({
  code: 'JSA-047',
  title: 'Lockout/Tagout',
  category: 'maintenance-repair',
  authorized_personnel: ['Authorized employees'],
  training_requirements: ['LOTO authorized employee training'],
  emergency_procedures: ['Stop work and call the emergency coordinator'],
  stop_work_criteria: ['Stored energy cannot be verified at zero'],
  site_validation_requirements: ['Confirm isolation points match the equipment-specific procedure'],
  ppe: [{ type: 'safety_glasses', requirement: 'Safety glasses', mandatory: true }],
  permits: [{ type: 'lockout_tagout', required: true, verification: 'Locks and tags applied; try-start performed' }],
  regulatory_references: [{ authority: 'OSHA', standard_number: '29 CFR 1910.147' }],
  steps: [
    {
      title: 'Notify affected employees',
      hazards: [
        {
          description: 'Affected employee restarts equipment',
          initial: { likelihood: 3, severity: 5 },
          residual: { likelihood: 1, severity: 5 },
          controls: [{ type: 'Administrative', description: 'Notify before shutdown' }]
        }
      ]
    }
  ]
})

test('a complete template validates; control type spellings are normalized', () => {
  assert.deepEqual(tpl.validateTemplate(goodTemplate()), [])
  assert.equal(tpl.normalizeControlType('PPE'), 'ppe')
  assert.equal(tpl.normalizeControlType('Engineering Controls'), 'engineering')
  assert.equal(tpl.normalizeControlType('Personal Protective Equipment'), 'ppe')
  assert.equal(tpl.normalizeControlType('training'), null)
  assert.equal(tpl.normalizeTemplate(goodTemplate()).steps[0].hazards[0].controls[0].type, 'administrative')
})

test('title-only templates are rejected', () => {
  const issues = tpl.validateTemplate({ code: 'JSA-001', title: 'Truck Receiving and Staging', category: 'grain-receiving' })
  const c = codes(issues)
  for (const code of ['title_only', 'authorized_personnel', 'training_requirements', 'emergency_procedures', 'stop_work_criteria', 'site_validation_requirements', 'ppe', 'permits', 'regulatory_references']) {
    assert.ok(c.includes(code), code)
  }
})

test('missing step hazards, controls or risk ratings are rejected', () => {
  const t = goodTemplate()
  t.steps.push({ title: 'Isolate', hazards: [] })
  t.steps[0].hazards.push({ description: 'Pinch point', initial: { likelihood: 0, severity: 3 }, residual: { likelihood: 2 }, controls: [] })
  const c = codes(tpl.validateTemplate(t))
  assert.ok(c.includes('step_hazards'))
  assert.ok(c.includes('initial_risk'))
  assert.ok(c.includes('residual_risk'))
  assert.ok(c.includes('hazard_controls'))
})

test('permits: empty list needs a note; required permits need verification; conditional needs condition', () => {
  const t = goodTemplate()
  t.permits = []
  assert.ok(codes(tpl.validateTemplate(t)).includes('permits_note'))
  t.permits_note = 'No permit applies to manual handling'
  assert.deepEqual(tpl.validateTemplate(t), [])
  t.permits = [{ type: 'hot_work' }, { type: 'confined_space', required: false }]
  const c = codes(tpl.validateTemplate(t))
  assert.ok(c.includes('permit_verification'))
  assert.ok(c.includes('permit_conditional'))
})

test('template counts and stable hashing', () => {
  assert.deepEqual(tpl.templateCounts(goodTemplate()), { steps: 1, hazards: 1, controls: 1 })
  assert.equal(tpl.stableStringify({ b: 1, a: [2, { d: 1, c: null }] }), '{"a":[2,{"c":null,"d":1}],"b":1}')
  assert.equal(tpl.stableStringify({ a: 1, b: 2 }), tpl.stableStringify({ b: 2, a: 1 }))
})

test('package validation: exact identifiers, no duplicates, step total', () => {
  const small = {
    ...manifest,
    expected_template_count: 2,
    expected_step_count: 2,
    templates: [
      { code: 'JSA-047', title: 'Lockout/Tagout', category: 'maintenance-repair' },
      { code: 'JSA-048', title: 'Welding and Cutting', category: 'maintenance-repair' }
    ]
  }
  const a = goodTemplate()
  const b = { ...goodTemplate(), code: 'JSA-048', title: 'Welding and Cutting' }
  assert.equal(tpl.validatePackage(small, [a, b]).ok, true)

  const dup = tpl.validatePackage(small, [a, a])
  assert.deepEqual(dup.duplicates, ['JSA-047'])
  assert.deepEqual(dup.missing, ['JSA-048'])
  assert.ok(codes(dup.issues).includes('step_count') === false)

  const extra = tpl.validatePackage(small, [a, b, { ...goodTemplate(), code: 'JSA-999', title: 'X' }])
  assert.deepEqual(extra.unexpected, ['JSA-999'])
  assert.ok(codes(extra.issues).includes('step_count'))

  const mismatch = tpl.validatePackage(small, [a, { ...b, title: 'Welding' }])
  assert.ok(codes(mismatch.issues).includes('title_mismatch'))
})

test('register rows convert to steps, hazards and controls (header sections left to the manual)', () => {
  const C = tpl.DEFAULT_REGISTER_COLUMNS
  const rows = [
    { [C.code]: 'JSA-047', [C.title]: 'Lockout/Tagout', [C.category]: 'maintenance-repair', [C.stepNumber]: 1, [C.stepTitle]: 'Notify', [C.hazard]: 'Restart', [C.initialLikelihood]: 3, [C.initialSeverity]: 5, [C.residualLikelihood]: 1, [C.residualSeverity]: 5, [C.controlType]: 'Administrative', [C.control]: 'Notify affected employees' },
    { [C.control]: 'Post signage', [C.controlType]: 'Administrative', [C.verificationRequired]: 'Y' },
    { [C.stepNumber]: 2, [C.stepTitle]: 'Isolate', [C.hazard]: 'Stored energy', [C.initialLikelihood]: 4, [C.initialSeverity]: 5, [C.residualLikelihood]: 1, [C.residualSeverity]: 5, [C.controlType]: 'Engineering', [C.control]: 'Bleed pressure' }
  ]
  const { templates, issues } = tpl.registerRowsToSteps(rows)
  assert.deepEqual(issues, [])
  assert.equal(templates.length, 1)
  assert.equal(templates[0].steps.length, 2)
  assert.equal(templates[0].steps[0].hazards[0].controls.length, 2)
  assert.equal(templates[0].steps[0].hazards[0].controls[1].verification_required, true)
  assert.equal(templates[0].steps[1].hazards[0].controls[0].type, 'engineering')
})

// ----------------------------------------------------------------------------- rice package acceptance
test('rice manifest: exactly 70 unique expected template identifiers JSA-001..JSA-070 across six categories', () => {
  assert.equal(manifest.format, tpl.TEMPLATE_PACKAGE_FORMAT)
  assert.equal(manifest.expected_template_count, 70)
  assert.equal(manifest.expected_step_count, 283)
  const ids = manifest.templates.map(t => t.code)
  assert.equal(ids.length, 70)
  assert.equal(new Set(ids).size, 70)
  assert.deepEqual(ids, Array.from({ length: 70 }, (_, i) => 'JSA-' + String(i + 1).padStart(3, '0')))
  assert.equal(manifest.categories.length, 6)
  const perCategory = Object.fromEntries(manifest.categories.map(c => [c.key, manifest.templates.filter(t => t.category === c.key).length]))
  assert.deepEqual(perCategory, { 'grain-receiving': 8, 'rice-storage': 12, 'milling-processing': 16, 'packaging-distribution': 10, 'maintenance-repair': 14, 'sanitation-general': 10 })
  assert.equal(manifest.templates[69].title, 'Confined Space Entry')
  assert.deepEqual(manifest.import_defaults, { status: 'draft', validation_status: 'not_validated', revision_number: '00', authorized_for_field_use: false })
})

test('rice package: all 70 templates present with all 283 source job steps', { skip: SOURCE_MISSING }, () => {
  const result = tpl.validatePackage(manifest, riceTemplates)
  assert.deepEqual(result.missing, [])
  assert.deepEqual(result.duplicates, [])
  assert.equal(result.templateCount, 70)
  assert.equal(result.stepCount, 283)
})

test('rice package: no title-only templates and no missing mandatory sections', { skip: SOURCE_MISSING }, () => {
  const issues = riceTemplates.flatMap(t => tpl.validateTemplate(t))
  assert.deepEqual(issues, [])
})

test('rice package: initial and residual scores calculate for every hazard', { skip: SOURCE_MISSING }, () => {
  for (const t of riceTemplates) {
    for (const step of t.steps) {
      for (const h of step.hazards) {
        assert.equal(risk.calculateRiskScore(h.initial.likelihood, h.initial.severity), h.initial.likelihood * h.initial.severity)
        assert.notEqual(risk.calculateRiskScore(h.residual.likelihood, h.residual.severity), null, t.code)
      }
    }
  }
})

test('rice package: the templates carry the seed package word for word, with the same scores', () => {
  const source = JSON.parse(fs.readFileSync(path.join(RICE_DIR, 'Forge_Rice_JSA_Seed_Package.json'), 'utf8'))
  const plain = value => String(value).toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()
  const byCode = new Map(riceTemplates.map(t => [t.code, t]))
  const categoryName = new Map(manifest.categories.map(c => [c.key, plain(c.name)]))
  const counts = { steps: 0, hazards: 0, controls: 0 }

  assert.equal(source.templates.length, 70)
  assert.equal(new Set(source.templates.map(t => t.template_id)).size, 70)

  for (const from of source.templates) {
    const code = from.template_code
    const to = byCode.get(code)
    const text = plain(JSON.stringify(to))

    // Still a draft nobody may work from.
    assert.deepEqual([from.status, from.validation_status, from.authorized_for_field_use], ['draft', 'not_validated', false], code)
    assert.equal(plain(from.title).startsWith(plain(to.title)), true, code + ' title')
    assert.equal(categoryName.get(to.category), plain(from.category_name), code + ' category')
    for (const key of ['authorized_personnel_and_training_requirements', 'emergency_procedures', 'stop_work_criteria']) {
      assert.ok(text.includes(plain(from[key])), code + ' ' + key)
    }
    assert.equal(to.steps.length, from.steps.length, code + ' steps')

    let initialMax = 0
    let residualMax = 0
    from.steps.forEach((step, i) => {
      counts.steps++
      assert.equal(plain(to.steps[i].title), plain(step.step_title), step.step_id)
      assert.equal(to.steps[i].hazards.length, step.hazards.length, step.step_id)
      step.hazards.forEach((hazard, h) => {
        const mine = to.steps[i].hazards[h]
        counts.hazards++
        counts.controls += hazard.controls.length
        assert.equal(plain(mine.description), plain(hazard.description), hazard.hazard_id)
        // The source has one control paragraph per hazard; the template splits it at its semicolons.
        assert.equal(plain(mine.controls.map(c => c.description).join(' ')), plain(hazard.controls.map(c => c.description).join(' ')), hazard.hazard_id)
        for (const [sourceKey, key] of [['initial_risk', 'initial'], ['provisional_residual_risk', 'residual']]) {
          const rating = hazard[sourceKey]
          assert.deepEqual(mine[key], { likelihood: rating.likelihood, severity: rating.severity }, hazard.hazard_id + ' ' + key)
          const score = risk.calculateRiskScore(mine[key].likelihood, mine[key].severity)
          assert.equal(score, rating.score, hazard.hazard_id + ' ' + key)
          assert.equal(risk.classifyRiskScore(score).band, rating.level, hazard.hazard_id + ' ' + key)
        }
        assert.equal(hazard.validated_residual_risk, null)
        initialMax = Math.max(initialMax, hazard.initial_risk.score)
        residualMax = Math.max(residualMax, hazard.provisional_residual_risk.score)
      })
    })
    assert.equal(initialMax, from.risk_summary.initial_max_score, code)
    assert.equal(residualMax, from.risk_summary.provisional_residual_max_score, code)
  }

  assert.deepEqual(counts, { steps: 283, hazards: 283, controls: 283 })
})

// ----------------------------------------------------------------------------- matrix view, reminders, document
test('the matrix counts hazards in their cells and never places an unrated one', () => {
  const grid = risk.buildRiskMatrixGrid()
  const hazards = [
    { likelihood_key: 'likely', severity_key: 'catastrophic', residual_likelihood_key: 'rare', residual_severity_key: 'catastrophic' },
    { likelihood_key: 'likely', severity_key: 'catastrophic', residual_likelihood_key: null, residual_severity_key: null },
    { likelihood_key: 'rare', severity_key: 'minor' }
  ]
  const initial = risk.countHazardsByCell(hazards, 'initial', grid)
  assert.deepEqual([...initial.counts], [['4x5', 2], ['1x2', 1]])
  assert.equal(initial.unrated, 0)
  assert.equal(initial.highest.band, 'critical')
  const residual = risk.countHazardsByCell(hazards, 'residual', grid)
  assert.equal(residual.unrated, 2)
  assert.equal(residual.highest.score, 5)
  const validated = risk.countHazardsByCell(hazards, 'validated', grid)
  assert.equal(validated.unrated, 3)
  assert.equal(validated.highest, null)
})

test("the matrix shows the company's own bands, and the default for cells it does not have", () => {
  const level = n => ({ id: 'l' + n, numeric_value: n })
  const matrix = {
    likelihoodLevels: [level(1), level(2)],
    severityLevels: [level(1), level(2)],
    bands: [{ id: 'b', band_key: 'critical' }, { id: 'x', band_key: 'mystery' }],
    cells: [
      { likelihood_level_id: 'l1', severity_level_id: 'l1', score: 1, risk_band_id: 'b' },
      { likelihood_level_id: 'l2', severity_level_id: 'l2', score: 4, risk_band_id: 'x' }
    ]
  }
  const cell = (l, s) => risk.riskMatrixGridFrom(matrix).flat().find(c => c.likelihood === l && c.severity === s)
  assert.equal(cell(1, 1).band, 'critical')
  assert.equal(cell(2, 2).band, 'low')
  assert.equal(cell(5, 5).band, 'critical')
  assert.deepEqual(risk.riskMatrixGridFrom(null), risk.buildRiskMatrixGrid())
})

test('review reminders: due soon, overdue, and once per review date', () => {
  const now = new Date('2027-01-10T12:00:00Z')
  const jsa = { id: 'j1', jsa_number: 'JSA-9', title: 'Bin entry', revision_label: '01', review_due_at: '2027-01-20T00:00:00Z' }
  const soon = flow.jsaReviewNotice(jsa, now, 30)
  assert.equal(soon.kind, 'jsa_review_due')
  assert.equal(flow.jsaReviewNotice(jsa, new Date('2027-01-11T12:00:00Z'), 30).dedupeKey, soon.dedupeKey)
  assert.equal(flow.jsaReviewNotice(jsa, now, 5), null)
  assert.equal(flow.jsaReviewNotice({ ...jsa, review_due_at: null }, now, 30), null)
  const late = flow.jsaReviewNotice(jsa, new Date('2027-01-21T00:00:00Z'), 30)
  assert.equal(late.kind, 'jsa_review_overdue')
  assert.notEqual(late.dedupeKey, soon.dedupeKey)
  assert.notEqual(flow.jsaReviewNotice({ ...jsa, review_due_at: '2027-02-01T00:00:00Z' }, now, 30).dedupeKey, soon.dedupeKey)
})

test('the PDF renders acknowledgments, sign-off lines and a logo, and survives an unreadable logo', async () => {
  const { renderJsaPdf } = require(path.join(__dirname, '../src/lib/forgeJsaPdf.ts'))
  const { PDFDocument } = require('pdf-lib')
  const doc = {
    number: 'JSA-9', title: 'Bin entry', revision: '01', status: 'Active', banner: null, facts: [], sections: [], steps: [], ppe: [], permits: [], references: [], approvals: [],
    acknowledgments: { statement: 'I have reviewed this revision.', signed: Array.from({ length: 60 }, (_, i) => ({ name: 'Person ' + i, detail: 'signed' })), blankLines: 8 }
  }
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64')
  const render = logo => renderJsaPdf({ company: 'Test Mill', documents: [doc], generatedAt: 'now', logo })
  const plainPdf = await render(null)
  const withLogo = await render({ bytes: png, type: 'image/png' })
  const badLogo = await render({ bytes: Buffer.from('not an image'), type: 'image/png' })
  assert.ok(withLogo.length > plainPdf.length)
  for (const bytes of [plainPdf, withLogo, badLogo]) assert.ok((await PDFDocument.load(bytes)).getPageCount() >= 2)
})

// ----------------------------------------------------------------------------- import planning and importer
test('import planning: create, unchanged (duplicate content), revise with retirement, invalid', () => {
  const a = goodTemplate()
  const b = { ...goodTemplate(), code: 'JSA-048', title: 'Machine Guarding' }
  const c = { code: 'JSA-049', title: 'Title only', category: 'maintenance-repair' }
  const plan = tpl.planTemplateImport(
    [{ doc: a, hash: 'h-a' }, { doc: b, hash: 'h-b2' }, { doc: c, hash: 'h-c' }, { doc: a, hash: 'h-a' }],
    [
      { id: 'r-a0', template_code: 'JSA-047', revision_number: '00', content_hash: 'h-a', status: 'draft' },
      { id: 'r-b0', template_code: 'JSA-048', revision_number: '00', content_hash: 'h-b1', status: 'draft' }
    ]
  )
  assert.equal(plan[0].action, 'unchanged')
  assert.equal(plan[1].action, 'revise')
  assert.equal(plan[1].revision, '01')
  assert.deepEqual(plan[1].retireIds, ['r-b0'])
  assert.equal(plan[2].action, 'invalid')
  assert.equal(plan[3].action, 'invalid', 'second copy of a code in one import is a duplicate')
  assert.deepEqual(tpl.summarizeImportPlan(plan), { created: 0, revised: 1, unchanged: 1, invalid: 2 })
  assert.equal(tpl.planTemplateImport([{ doc: a, hash: 'x' }], [])[0].action, 'create')
  assert.equal(tpl.nextRevisionNumber(['00', '03', '01']), '04')
})

// A minimal in-memory stand-in for the Supabase query builder: enough for the importer.
const fakeClient = seed => {
  const db = JSON.parse(JSON.stringify(seed))
  const writes = []
  const from = table => {
    const filters = []
    let op = 'select'
    let payload = null
    const rows = () => (db[table] || []).filter(r => filters.every(f => f(r)))
    const q = {
      select: () => q,
      eq: (k, v) => (filters.push(r => r[k] === v), q),
      is: (k, v) => (filters.push(r => (r[k] ?? null) === v), q),
      in: (k, vs) => (filters.push(r => vs.includes(r[k])), q),
      insert: row => ((op = 'insert'), (payload = row), q),
      update: patch => ((op = 'update'), (payload = patch), q),
      maybeSingle: () => q.then(res => ({ data: res.data?.[0] ?? null, error: null })),
      single: () => q.then(res => ({ data: res.data?.[0] ?? null, error: null })),
      then: (ok, fail) => {
        let data
        if (op === 'insert') {
          const row = { id: table + '-' + ((db[table] || []).length + 1), ...payload }
          ;(db[table] = db[table] || []).push(row)
          writes.push([table, 'insert', row])
          data = [row]
        } else if (op === 'update') {
          for (const r of rows()) Object.assign(r, payload), writes.push([table, 'update', r.id])
          data = []
        } else data = rows()
        return Promise.resolve({ data, error: null }).then(ok, fail)
      }
    }
    return q
  }
  return { client: { from }, db, writes }
}

const importer = require(path.join(__dirname, '../src/lib/forgeJsaTemplateImport.ts'))
const categorySeed = { forge_jsa_template_categories: manifest.categories.map(c => ({ industry_key: 'rice-processing', category_key: c.key })) }

test('package import with no authored content is blocked and writes no templates', async () => {
  const { client, db } = fakeClient(categorySeed)
  const report = await importer.importTemplatePackage(client, {
    organizationId: null, actorUserId: null, industryKey: 'rice-processing', manifest, templates: [], mode: 'apply'
  })
  assert.equal(report.ok, false)
  assert.match(report.blocked, /Forge_Rice_JSA_Manual\.docx/)
  assert.equal((db.forge_jsa_templates || []).length, 0)
  assert.equal(db.forge_jsa_template_packages[0].import_status, 'awaiting_source')
  assert.equal(db.forge_jsa_template_import_runs.length, 1)
})

test('a partial package is refused as a whole', async () => {
  const { client, db } = fakeClient(categorySeed)
  const report = await importer.importTemplatePackage(client, {
    organizationId: null, actorUserId: null, industryKey: 'rice-processing', manifest, templates: [goodTemplate()], mode: 'apply'
  })
  assert.equal(report.ok, false)
  assert.ok(report.issues.some(i => i.code === 'missing_templates'))
  assert.equal((db.forge_jsa_templates || []).length, 0)
  assert.equal(db.forge_jsa_template_packages[0].import_status, 'failed')
})

test('tenant template import is idempotent and versions changed content', async () => {
  const { client, db } = fakeClient(categorySeed)
  const run = templates => importer.importTemplatePackage(client, {
    organizationId: 'org-1', actorUserId: 'u-1', industryKey: 'rice-processing', templates, mode: 'apply'
  })
  const first = await run([goodTemplate()])
  assert.equal(first.ok, true)
  assert.deepEqual(first.summary, { created: 1, revised: 0, unchanged: 0, invalid: 0 })
  const row = db.forge_jsa_templates[0]
  assert.equal(row.organization_id, 'org-1')
  assert.equal(row.status, 'draft')
  assert.equal(row.validation_status, 'not_validated')
  assert.equal(row.revision_number, '00')
  assert.equal(row.authorized_for_field_use, false)

  const again = await run([goodTemplate()])
  assert.deepEqual(again.summary, { created: 0, revised: 0, unchanged: 1, invalid: 0 })
  assert.equal(db.forge_jsa_templates.length, 1)

  const changed = goodTemplate()
  changed.steps[0].title = 'Notify affected employees and supervisors'
  const third = await run([changed])
  assert.deepEqual(third.summary, { created: 0, revised: 1, unchanged: 0, invalid: 0 })
  assert.equal(db.forge_jsa_templates.length, 2)
  assert.equal(db.forge_jsa_templates[0].status, 'retired')
  assert.equal(db.forge_jsa_templates[1].revision_number, '01')
  assert.equal(db.forge_jsas, undefined, 'tenant JSAs are never touched')
})

test('content hash ignores key order but not content', () => {
  const a = goodTemplate()
  const b = Object.fromEntries(Object.entries(a).reverse())
  assert.equal(importer.templateContentHash(a), importer.templateContentHash(b))
  b.title = 'Lockout/Tagout (revised)'
  assert.notEqual(importer.templateContentHash(a), importer.templateContentHash(b))
})
