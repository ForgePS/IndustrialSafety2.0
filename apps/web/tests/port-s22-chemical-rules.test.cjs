/**
 * Port slice 22 (chemical safety): unit tests for src/lib/forgeChemicalRules.ts.
 * Run: node --experimental-strip-types --test apps/web/tests/port-s22-chemical-rules.test.cjs
 */
const test = require('node:test')
const assert = require('node:assert/strict')
const path = require('path')

const rules = require(path.join(__dirname, '../src/lib/forgeChemicalRules.ts'))

const settings = rules.DEFAULT_CHEMICAL_SETTINGS
const LOC = '20000000-0000-4000-8000-000000000300'
const LOC2 = '20000000-0000-4000-8000-000000000301'
const TODAY = '2026-11-26'

test('CAS numbers', () => {
  assert.equal(rules.casValid('7732-18-5'), true)
  assert.equal(rules.casValid('67-64-1'), true)
  assert.equal(rules.casValid('7647-01-0'), true)
  assert.equal(rules.casValid('7732-18-4'), false)
  assert.equal(rules.casValid('1-23-4'), false)
  assert.equal(rules.casValid(''), false)
})

test('chemical input problems', () => {
  const acetone = { product_name: 'Acetone', signal_word: 'danger', pictograms: ['flammable', 'irritant'], hazard_classes: ['flammable_liquid', 'eye_damage'], flammable_category: 2 }

  assert.deepEqual(rules.chemicalProblems(acetone, [{ name: 'Acetone', cas_number: '67-64-1', percent_min: 99, percent_max: 100 }]), [])
  assert.deepEqual(rules.chemicalProblems({ product_name: '', pictograms: ['flammable'], flammable_category: '2', corrosive_kind: 'acid' }, [{ name: '', cas_number: '1-2-3', percent_min: 60, percent_max: 50 }, { name: 'b', percent_min: 50 }]), [
    'Enter the product name as it appears on the label and SDS.',
    'Only flammable liquids have a flammable category.',
    'Mark it corrosive before saying whether it is an acid or a base.',
    'A product with pictograms has a signal word (Danger or Warning).',
    'Ingredient 1: enter its name.',
    'Ingredient 1: 1-2-3 is not a valid CAS number.',
    'Ingredient 1: the percentage range must be 0 to 100, low to high.',
    "The ingredients' lowest percentages add up to more than 100%."
  ])
  assert.deepEqual(rules.chemicalProblems({ product_name: 'x', hazard_classes: ['flammable_liquid', 'lasers'], ppe_required: ['cape'] }), [
    'Choose hazard classes from the list.',
    'Choose PPE from the list.',
    'A flammable liquid needs its category (1-4, from section 2 of the SDS).'
  ])
})

test('suggested pictograms', () => {
  assert.deepEqual(rules.suggestedPictograms(['flammable_liquid', 'eye_damage', 'stot']), ['flammable', 'corrosive', 'health_hazard'])
  assert.deepEqual(rules.suggestedPictograms(['oxidizer', 'acute_toxicity', 'environmental']), ['oxidizer', 'toxic', 'environment'])
})

test('storage groups mirror the database order', () => {
  assert.deepEqual(rules.storageGroups(['skin_corrosion', 'oxidizer'], 'base'), ['base', 'oxidizer'])
  assert.deepEqual(rules.storageGroups(['flammable_liquid', 'acute_toxicity', 'water_reactive', 'gas_under_pressure'], null), ['compressed_gas', 'flammable', 'toxic', 'water_reactive'])
  assert.deepEqual(rules.storageGroups(['eye_damage'], 'acid'), ['acid'])
})

const chem = (id, name, hazard_classes, extra = {}) => ({ id, product_name: name, hazard_classes, ...extra })
const acetone = chem('c1', 'Acetone', ['flammable_liquid'], { flammable_category: 2 })
const ether = chem('c2', 'Ether', ['flammable_liquid'], { flammable_category: 1 })
const bleach = chem('c3', 'Bleach', ['skin_corrosion', 'oxidizer'], { corrosive_kind: 'base' })
const muriatic = chem('c4', 'Muriatic acid', ['skin_corrosion'], { corrosive_kind: 'acid' })
const box = (chemical, extra) => ({ location_id: LOC, area: 'Paint room', storage_type: 'shelf', container_count: 1, size: 1, unit: 'gal', chemical, ...extra })

test('incompatible storage and flammable liquid limits', () => {
  assert.equal(rules.gallons(4, 'qt'), 1)
  assert.ok(Math.abs(rules.gallons(3.785411784, 'L') - 1) < 1e-9)
  assert.equal(rules.gallons(5, 'kg'), null)

  assert.deepEqual(rules.storageProblems([box(acetone), box(bleach, { area: ' paint ROOM ' }), box(muriatic)]).map(p => p.message), [
    'Flammables (Acetone) stored with oxidizers (Bleach). Keep them apart.',
    'Acids (Muriatic acid) stored with bases (Bleach). Keep them apart.'
  ])
  // Different areas or locations don't mix; empty and disposed containers don't count.
  assert.deepEqual(rules.storageProblems([box(acetone), box(bleach, { area: 'Janitor closet' }), box(muriatic, { location_id: LOC2, area: 'Janitor closet' })]), [])
  assert.deepEqual(rules.storageProblems([box(acetone), box(bleach, { status: 'disposed' })]), [])

  assert.deepEqual(rules.storageProblems([box(ether, { container_count: 6, size: 5 })]).map(p => p.message), [
    '30.0 gal of Category 1 flammable liquids outside a flammable cabinet or storage room; the limit is 25 gal.'
  ])
  assert.deepEqual(rules.storageProblems([box(ether, { container_count: 6, size: 5, storage_type: 'flammable_cabinet' })]), [])
  assert.deepEqual(rules.storageProblems([box(ether, { container_count: 7, size: 5, storage_type: 'flammable_cabinet' }), box(acetone, { container_count: 30, size: 1, storage_type: 'flammable_cabinet' })]).map(p => p.message), [
    'Flammable cabinet holds 65.0 gal of Category 1-3 flammable liquids; the limit is 60 gal.'
  ])
  assert.deepEqual(rules.storageProblems([box(acetone, { container_count: 25, size: 5 })]).map(p => p.message), [
    '125.0 gal of Category 2-4 flammable liquids outside a flammable cabinet or storage room; the limit is 120 gal.'
  ])
  assert.deepEqual(rules.storageProblems([box(acetone, { container_count: 1000, size: 1, unit: 'L', storage_type: 'inside_storage_room' })]), [])

  const existing = [box(acetone)]

  assert.deepEqual(rules.newStorageProblems(existing, box(bleach)).map(p => p.kind), ['incompatible'])
  assert.deepEqual(rules.newStorageProblems([box(acetone), box(bleach)], box(acetone, { container_count: 2 })), [])
})

test('container problems', () => {
  const approved = { product_name: 'Acetone', status: 'approved' }

  assert.deepEqual(rules.containerProblems({ location_id: LOC, area: 'Paint room', container_count: 2, size: 1, unit: 'gal' }, approved, true, TODAY), [])
  assert.deepEqual(rules.containerProblems({ location_id: LOC, area: 'x', size: 1, unit: 'gal' }, { product_name: 'Acetone', status: 'requested' }, true, TODAY), [
    'Acetone is waiting for approval. Containers can be recorded once it is approved.'
  ])
  assert.deepEqual(rules.containerProblems({ location_id: LOC, area: 'x', size: 1, unit: 'gal' }, { product_name: 'Acetone', status: 'requested' }, false, TODAY), [])
  assert.deepEqual(rules.containerProblems({ location_id: LOC2, area: 'x', size: 1, unit: 'gal' }, { product_name: 'Bleach', status: 'restricted', allowed_location_ids: [LOC] }, true, TODAY), [
    'Bleach is not approved for that location.'
  ])
  assert.deepEqual(rules.containerProblems({ location_id: null, area: '', container_count: 0, size: 0, unit: 'barrels', received_on: '2026-12-01', expires_on: '2026-11-01' }, null, true, TODAY), [
    'Choose the chemical.',
    'Choose the location.',
    'Name the room or storage area (for example "Paint room, cabinet 2").',
    'The number of containers must be 1 to 10,000.',
    'Enter the container size.',
    'Choose the unit.',
    "The received date can't be in the future.",
    'The expiry date is before the received date.'
  ])
  assert.equal(rules.totalQuantity(3, 0.5, 'gal'), '1.5 gal')
})

test('chemical standing mirrors the database', () => {
  const containers = [
    { status: 'in_use', location_id: LOC2, expires_on: '2026-10-01', secondary_container: true, labeled: false, last_counted_on: '2025-01-01' },
    { status: 'disposed', location_id: LOC2, expires_on: '2026-10-01' }
  ]

  assert.deepEqual(rules.chemicalStanding({ chemical: { status: 'restricted', sds_review_due_on: '2026-11-01', allowed_location_ids: [LOC] }, hasCurrentSds: true, containers, settings, today: TODAY }), [
    'SDS review overdue (due November 1, 2026).',
    "1 container is at a location it isn't approved for.",
    '1 expired container.',
    '1 unlabeled secondary container.',
    '1 container not counted in 365 days.'
  ])
  assert.deepEqual(rules.chemicalStanding({ chemical: { status: 'requested' }, hasCurrentSds: false, containers: [{ status: 'in_use', location_id: LOC, created_at: '2026-11-20T00:00:00Z' }], settings, today: TODAY }), [
    'Not approved, but 1 container is in use.',
    'No safety data sheet on file.'
  ])
  assert.deepEqual(rules.chemicalStanding({ chemical: { status: 'requested' }, hasCurrentSds: false, containers: [], settings, today: TODAY }), [])
})

test('review, SDS and exposure problems', () => {
  assert.deepEqual(rules.reviewProblems('requested', 'approve', {}, false, settings), ['Add the safety data sheet before approving the chemical.'])
  assert.deepEqual(rules.reviewProblems('requested', 'approve', {}, false, { ...settings, require_sds_for_approval: false }), [])
  assert.deepEqual(rules.reviewProblems('approved', 'reject', { note: 'x' }, true, settings), ['Only a requested chemical can be rejected. Discontinue it instead.'])
  assert.deepEqual(rules.reviewProblems('requested', 'reject', {}, true, settings), ['Say why the chemical is rejected.'])
  assert.deepEqual(rules.reviewProblems('approved', 'restrict', {}, true, settings), ['A restricted approval needs conditions of use or the locations it is approved for.'])
  assert.deepEqual(rules.reviewProblems('approved', 'restrict', { allowed_location_ids: [LOC] }, true, settings), [])

  assert.deepEqual(rules.sdsProblems({ revision_date: '2025-01-01', url: 'https://example.com/sds.pdf' }, null, TODAY), [])
  assert.deepEqual(rules.sdsProblems({ revision_date: '2027-01-01', url: 'ftp://x', storage_path: 'a/b' }, null, TODAY), [
    "The revision date can't be in the future.",
    'Upload the SDS file, choose a document, or give a link.',
    'The link must start with http:// or https://.'
  ])
  assert.deepEqual(rules.sdsProblems({ revision_date: '2024-01-01', document_id: 'd' }, '2025-01-01', TODAY), ['That SDS (revised January 1, 2024) is older than the current one (revised January 1, 2025).'])
  assert.equal(rules.sdsReviewDue('2026-11-26', 36), '2029-11-26')

  assert.deepEqual(rules.exposureProblems({ chemical_id: LOC, sample_type: 'area', sampled_on: '2026-11-01', limit_type: 'twa', unit: 'ppm', result: 800, limit_value: 750 }, TODAY), [])
  assert.deepEqual(rules.exposureProblems({ sample_type: 'personal', sampled_on: '2026-12-01', limit_type: 'x', unit: 'x', result: -1, limit_value: 0, duration_minutes: 2000 }, TODAY), [
    'Choose the chemical.',
    'A personal sample needs the person sampled.',
    'Enter the sample date (not in the future).',
    'Choose the limit type (8-hour TWA, STEL or ceiling).',
    'Choose the unit.',
    'Enter the result (0 or more).',
    'Enter the exposure limit it is compared with (PEL or TLV).',
    'The sample duration must be 1 to 1,440 minutes.'
  ])
  assert.equal(rules.exposureResult(800, 750), 'over_limit')
  assert.equal(rules.exposureResult(375, 750), 'action_level')
  assert.equal(rules.exposureResult(374, 750), 'below')
  assert.equal(rules.percentOfLimit(800, 750), 106.7)
})

test('GHS label content and settings', () => {
  const label = rules.labelContent({ product_name: 'Acetone', manufacturer: 'Acme', signal_word: 'danger', pictograms: ['flammable', 'irritant'], hazard_statements: 'H225 Highly flammable liquid and vapor.\nH319 Causes serious eye irritation.', precautionary_statements: '', ppe_required: ['goggles'], nfpa_health: 1, nfpa_flammability: 3, nfpa_instability: 0 })

  assert.equal(label.signalWord, 'Danger')
  assert.deepEqual(label.pictograms.map(p => p.code), ['GHS02', 'GHS07'])
  assert.equal(label.hazards.length, 2)
  assert.deepEqual(label.ppe, ['Chemical goggles'])
  assert.deepEqual(label.nfpa, { health: 1, flammability: 3, instability: 0, special: null })
  assert.deepEqual(label.missing, ['precautionary statements'])

  assert.deepEqual(rules.normalizeChemicalSettings({ sds_review_months: '24', block_storage_problems: true }), { ...settings, sds_review_months: 24, block_storage_problems: true })
  assert.deepEqual(rules.chemicalSettingsProblems(settings), [])
  assert.deepEqual(rules.chemicalSettingsProblems({ ...settings, sds_review_months: 3, inventory_count_days: 1000, expiry_notice_days: 0 }), [
    'SDS reviews must be every 6 to 60 months.',
    'Containers must be counted every 30 to 730 days.',
    'The reminder window must be 1 to 120 days.'
  ])
})

test('Tier II: pounds, range codes, thresholds and hazard categories', () => {
  assert.equal(rules.densityLbPerGal(6.6, 1.5), 6.6)
  assert.equal(Math.round(rules.densityLbPerGal(null, 1.84) * 1000) / 1000, 15.346)
  assert.equal(rules.densityLbPerGal('', ''), null)
  assert.equal(rules.poundsFrom(10, 'lb', null), 10)
  assert.equal(Math.round(rules.poundsFrom(10, 'kg', null) * 100) / 100, 22.05)
  assert.equal(rules.poundsFrom(32, 'oz', null), 2)
  assert.equal(Math.round(rules.poundsFrom(453.59237, 'g', null) * 1000) / 1000, 1)
  assert.equal(rules.poundsFrom(55, 'gal', 8.34), 458.7)
  assert.equal(Math.round(rules.poundsFrom(3.785411784, 'L', 6.6) * 1000) / 1000, 6.6)
  assert.equal(rules.poundsFrom(5, 'gal', null), null)
  assert.equal(rules.poundsFrom(300, 'ft3', 1), null)

  assert.deepEqual([0, 99, 99.9, 100, 499, 500, 999, 1000, 4999, 5000, 9999, 10000, 24999, 25000, 75000, 99999, 100000, 999999, 1000000, 9999999, 10000000, 5e7].map(rules.tier2RangeCode), [
    '01', '01', '01', '02', '02', '03', '03', '04', '04', '05', '05', '06', '06', '07', '09', '09', '10', '11', '12', '12', '13', '13'
  ])
  assert.equal(rules.tier2RangeCode(null), null)
  assert.equal(rules.tier2RangeLabel('04'), '04 (1,000-4,999 lb)')
  assert.equal(rules.tier2RangeLabel('13'), '13 (10,000,000 lb or more)')

  assert.equal(rules.tier2Threshold(false), 10000)
  assert.equal(rules.tier2Threshold(true), 500)
  assert.equal(rules.tier2Threshold(true, 100), 100)
  assert.equal(rules.tier2Threshold(true, 1000), 500)
  assert.equal(rules.tier2Reportable(9999, false), false)
  assert.equal(rules.tier2Reportable(10000, false), true)
  assert.equal(rules.tier2Reportable(150, true, 100), true)
  assert.equal(rules.tier2Reportable(99, true, 100), false)
  // A 10% EHS mixture: 2,000 lb of product is 200 lb of the EHS, under 500.
  assert.equal(rules.tier2Reportable(2000, true, 1000, 0.1), false)
  assert.equal(rules.tier2Reportable(6000, true, 1000, 0.1), true)

  assert.deepEqual(rules.tier2HazardCategories(['flammable_liquid', 'eye_damage', 'flammable_gas', 'environmental']), [
    'Flammable (gases, aerosols, liquids, or solids)',
    'Serious eye damage or eye irritation'
  ])
  assert.deepEqual(rules.tier2HazardCategories(['pyrophoric', 'skin_sensitizer', 'respiratory_sensitizer'], 'gas'), ['Pyrophoric gas', 'Respiratory or skin sensitization'])
  assert.deepEqual(rules.tier2HazardCategories(['pyrophoric'], 'liquid'), ['Pyrophoric (liquid or solid)'])
})

test('Tier II and training field problems, training gap lines', () => {
  assert.deepEqual(rules.reportingProblems({ density_lb_per_gal: 6.6, specific_gravity: '', ehs: true, ehs_tpq_lb: 500 }), [])
  assert.deepEqual(rules.reportingProblems({ density_lb_per_gal: 0, specific_gravity: 30, ehs: false, ehs_tpq_lb: 20000 }), [
    'The density must be more than 0 and at most 30 lb/gal.',
    'The specific gravity must be more than 0 and at most 25.',
    'The threshold planning quantity must be 1 to 10,000 lb.',
    'Mark it an extremely hazardous substance before giving its threshold planning quantity.'
  ])
  assert.equal(rules.trainingGapLine(1, 'Main Plant', 'HazCom'), '1 person at Main Plant lacks HazCom.')
  assert.equal(rules.trainingGapLine(3, 'Main Plant', 'HazCom'), '3 people at Main Plant lack HazCom.')
})
