/**
 * Unit tests for the Drug & Alcohol incident's reasonable suspicion observation (src/lib/forgeReasonableSuspicionRules.ts),
 * ported from 1.0 industrial-web lib/reasonable-suspicion.ts.
 * Run: node --experimental-strip-types --test apps/web/tests/incident-reasonable-suspicion-rules.test.cjs
 */
const test = require('node:test')
const assert = require('node:assert/strict')
const path = require('path')

const rules = require(path.join(__dirname, '../src/lib/forgeReasonableSuspicionRules.ts'))

const SIGNATURE = 'data:image/png;base64,' + 'A'.repeat(300)

const complete = () => ({
  ...rules.emptyReasonableSuspicion('2026-12-16T07:40'),
  indicators: ['odor-alcohol'],
  observationNarrative: 'Odor of alcohol at the scale house.',
  dotCovered: false,
  observerName: 'Sam Ortiz',
  observerSignature: SIGNATURE
})

test('parsing keeps only known signs and transport choices, and reads yes/no and flags as 1.0 saved them', () => {
  const value = rules.parseReasonableSuspicion({
    indicators: ['odor-alcohol', 'odor-alcohol', 'nope', 'tremors'],
    dotCovered: 'yes',
    observerTrained: 'true',
    transportation: 'teleport',
    observerName: '  Sam  '
  })

  assert.deepEqual(value.indicators, ['odor-alcohol', 'tremors'])
  assert.equal(value.dotCovered, true)
  assert.equal(value.observerTrained, true)
  assert.equal(value.transportation, '')
  assert.equal(value.observerName, 'Sam')
  assert.equal(rules.parseReasonableSuspicion('x').dotCovered, null)
  assert.equal(rules.reasonableSuspicionHasContent(rules.emptyReasonableSuspicion()), false)
  assert.equal(rules.reasonableSuspicionHasContent(value), true)
})

test("1.0's checks, in 1.0's order", () => {
  assert.equal(rules.reasonableSuspicionValidationMessage(complete()), null)

  const check = (partial) => rules.reasonableSuspicionValidationMessage({ ...complete(), ...partial })

  assert.equal(check({ observedAt: '' }), 'Enter the date and time the employee was observed.')
  assert.equal(check({ indicators: [] }), 'Select at least one observed sign (or describe Other signs).')
  assert.equal(check({ indicators: [], indicatorsOther: 'Glazed stare' }), null)
  assert.equal(check({ observationNarrative: ' ' }), 'Describe the specific observations that led to reasonable suspicion.')
  assert.equal(check({ dotCovered: null }), 'Indicate whether the employee is a DOT-covered driver.')
  assert.equal(check({ observerName: '' }), "Enter the observing supervisor's name.")
  assert.equal(check({ observerSignature: '' }), 'The observing supervisor must sign the observation.')
  assert.equal(check({ transportation: 'other' }), 'Describe the Other transportation arrangement.')
  assert.match(check({ observerSignature: 'https://example.com/x.png' }), /supervisor signature isn't a valid drawn signature/)
  assert.match(check({ observationNarrative: 'x'.repeat(4001) }), /under 4000 characters/)
})

test('only a Drug & Alcohol incident saves an observation, and only a complete one', () => {
  assert.deepEqual(rules.reasonableSuspicionForSave('injury', complete()), { ok: true, value: null })
  assert.equal(rules.reasonableSuspicionForSave('drug_alcohol', complete()).ok, true)
  assert.deepEqual(rules.reasonableSuspicionForSave('drug_alcohol', {}), { ok: false, error: 'Enter the date and time the employee was observed.' })
})

test('DOT testing windows run from the observation as entered', () => {
  assert.deepEqual(rules.reasonableSuspicionTestDeadlines('2026-12-16T23:30'), {
    alcoholBy: '2026-12-17T01:30',
    alcoholCutoff: '2026-12-17T07:30',
    drugBy: '2026-12-18T07:30'
  })
  assert.equal(rules.reasonableSuspicionTestDeadlines(''), null)
})

test('detail rows read as 1.0 showed them', () => {
  const rows = rules.reasonableSuspicionDetailRows({
    ...complete(),
    indicatorsOther: 'Glazed stare',
    observerTitle: 'Supervisor',
    observerTrained: true,
    removedFromDuty: true,
    removedFromDutyAt: '2026-12-16T07:45',
    transportation: 'other',
    transportationOther: 'Spouse drove'
  })
  const byLabel = Object.fromEntries(rows.map(row => [row.label, row.value]))

  assert.equal(byLabel['Observed'], '12/16/2026 7:40 AM')
  assert.equal(byLabel['Observed signs'], 'Odor of alcohol; Other: Glazed stare')
  assert.equal(byLabel['DOT-covered driver'], 'No')
  assert.equal(byLabel['Observing supervisor'], 'Sam Ortiz (Supervisor) - reasonable-suspicion trained')
  assert.equal(byLabel['Removed from duty'], 'Yes - 12/16/2026 7:45 AM')
  assert.equal(byLabel['Transportation'], 'Spouse drove')
})
