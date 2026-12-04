/**
 * Port slice 27 (Analytics): unit tests for src/lib/forgeAnalyticsRules.ts and the XLSX writer (read back with the
 * importer's own reader).
 * Run: node --experimental-strip-types --test apps/web/tests/port-s27-analytics-rules.test.cjs
 */
const test = require('node:test')
const assert = require('node:assert/strict')
const path = require('path')

const rules = require(path.join(__dirname, '../src/lib/forgeAnalyticsRules.ts'))
const writer = require(path.join(__dirname, '../src/lib/forgeXlsxWrite.ts'))
const reader = require(path.join(__dirname, '../src/lib/forgeXlsx.ts'))

const TODAY = '2026-12-03'

test('periods and tabs: unknown values fall back; windows are whole months', () => {
  assert.equal(rules.parsePeriod('1y'), '1y')
  assert.equal(rules.parsePeriod('forever'), '6m')
  assert.equal(rules.parsePeriod(undefined), '6m')
  assert.equal(rules.parseTab('dot'), 'dot')
  assert.equal(rules.parseTab('nope'), 'overview')
  assert.equal(rules.periodStart(TODAY, '3m'), '2026-10-01')
  assert.equal(rules.periodStart(TODAY, '6m'), '2026-07-01')
  assert.equal(rules.periodStart(TODAY, '1y'), '2026-01-01')
  assert.equal(rules.periodStart('2026-02-15', '6m'), '2025-09-01', 'crosses the year')
  assert.equal(rules.inRange('2026-07-01', '2026-07-01', TODAY), true)
  assert.equal(rules.inRange('2026-06-30', '2026-07-01', TODAY), false)
})

test('monthly counts are zero-filled and ignore days outside the months', () => {
  const months = ['2026-10', '2026-11', '2026-12']

  assert.deepEqual(rules.monthlyCounts(['2026-10-02', '2026-10-30', '2026-12-01', '2026-09-30', ''], months), [
    { month: '2026-10', count: 2 },
    { month: '2026-11', count: 0 },
    { month: '2026-12', count: 1 }
  ])
  const counted = rules.countBy(['b', 'a', 'b', 'c', 'b', 'a'], 2)

  assert.deepEqual(counted.map(item => [item.label, item.count]), [
    ['b', 3],
    ['Other', 3]
  ], 'past the limit, the rest are summed into Other')
  assert.deepEqual(rules.countBy(['b', 'a', 'b'], 2).map(item => [item.label, item.count]), [
    ['b', 2],
    ['a', 1]
  ])
})

test('observation impact: risk points, half for closed, fading after quiet days, credit capped at 5', () => {
  assert.equal(rules.observationRiskPoints('critical'), 10)
  assert.equal(rules.observationRiskPoints('HIGH'), 6)
  assert.equal(rules.observationRiskPoints('medium'), 3)
  assert.equal(rules.observationRiskPoints(null), 1)
  assert.equal(rules.isUnsafeObservation('NEAR_MISS'), true)
  assert.equal(rules.isPositiveObservation('IMPROVEMENT'), true)
  assert.equal(rules.isPositiveObservation('UNSAFE'), false)

  const unsafe = (band, status, day) => ({ type: 'UNSAFE', band, status, day })
  const fresh = rules.observationImpact({ observations: [unsafe('high', 'submitted', '2026-12-01'), unsafe('critical', 'closed', '2026-11-30')], lastIncidentDay: null, todayIso: TODAY })

  assert.deepEqual(fresh, { deduction: 11, credit: 0 })

  const at = days => rules.observationImpact({ observations: [unsafe('high', 'submitted', '2026-01-01')], lastIncidentDay: null, todayIso: new Date(Date.parse('2026-01-01') + days * 86400000).toISOString().slice(0, 10) })

  assert.equal(at(29).deduction, 6)
  assert.equal(at(30).deduction, 4)
  assert.equal(at(60).deduction, 2)
  assert.equal(at(90).deduction, 0)

  // A recent incident keeps an old observation's deduction in full.
  assert.equal(rules.observationImpact({ observations: [unsafe('high', 'submitted', '2026-01-01')], lastIncidentDay: '2026-11-20', todayIso: TODAY }).deduction, 6)

  const positives = Array.from({ length: 8 }, () => ({ type: 'SAFE', band: null, status: 'submitted', day: '2026-11-01' }))

  assert.equal(rules.observationImpact({ observations: positives, lastIncidentDay: null, todayIso: TODAY }).credit, 5)
})

test('group scores take off the observation deduction and add the credit, within 0 to 100', () => {
  const base = { openIncidents: 1, totalIncidents: 3, inspections: 4, training: 6, lastIncidentDay: '2026-11-01' }
  const plain = rules.groupScore({ ...base, observations: [] }, TODAY)
  const worse = rules.groupScore({ ...base, observations: [{ type: 'UNSAFE', band: 'critical', status: 'submitted', day: '2026-11-25' }] }, TODAY)
  const better = rules.groupScore({ ...base, observations: [{ type: 'SAFE', band: null, status: 'submitted', day: '2026-11-25' }] }, TODAY)

  assert.equal(worse.score, Math.round(plain.score - 10))
  assert.equal(better.score, Math.min(plain.score + 1, 100))
  assert.match(plain.grade, /^[A-F]$/)
  const floor = rules.groupScore({ ...base, openIncidents: 50, totalIncidents: 50, inspections: 0, training: 0, observations: Array.from({ length: 30 }, () => ({ type: 'UNSAFE', band: 'critical', status: 'submitted', day: '2026-12-01' })) }, TODAY)

  assert.equal(floor.score, 0)
})

test('insights name what needs attention, and say so when nothing does', () => {
  const none = { openIncidents: 0, injuries: 0, inspections: 0, inspectionsDone: 0, unsafeObservations: 0, highRiskObservations: 0, positiveObservations: 0, observations: 0, overdueActions: 0, overdueTraining: 0, dotCompliance: null, previousIncidents: 0, incidents: 0 }

  assert.deepEqual(rules.insightsFor(none), [{ tone: 'success', text: 'Nothing needs attention in this period.' }])
  const texts = rules.insightsFor({ ...none, openIncidents: 1, injuries: 2, incidents: 6, previousIncidents: 4, overdueActions: 3, inspections: 10, inspectionsDone: 5, dotCompliance: 75 }).map(item => item.text)

  assert.deepEqual(texts, [
    '1 incident from this period is still open.',
    '2 incidents involved an injury.',
    'Incidents are up 50% on the previous period.',
    '3 corrective actions are overdue.',
    'Only 50% of inspections in this period are complete.',
    'Driver files are 75% compliant.'
  ])
  // A module the person can't see (null) adds nothing.
  assert.equal(rules.insightsFor({ ...none, incidents: null, previousIncidents: null, dotCompliance: null }).length, 1)
})

test('performance ranges: presets, and custom ranges checked', () => {
  assert.deepEqual(rules.perfRange('ytd', null, null, TODAY), { preset: 'ytd', from: '2026-01-01', to: TODAY })
  assert.deepEqual(rules.perfRange('last_month', null, null, TODAY), { preset: 'last_month', from: '2026-11-01', to: '2026-11-30' })
  assert.deepEqual(rules.perfRange('last_quarter', null, null, TODAY), { preset: 'last_quarter', from: '2026-07-01', to: '2026-09-30' })
  assert.deepEqual(rules.perfRange('last_quarter', null, null, '2026-02-10'), { preset: 'last_quarter', from: '2025-10-01', to: '2025-12-31' })
  assert.deepEqual(rules.perfRange('last_year', null, null, TODAY), { preset: 'last_year', from: '2025-01-01', to: '2025-12-31' })
  assert.deepEqual(rules.perfRange('last_12_months', null, null, TODAY), { preset: 'last_12_months', from: '2025-12-04', to: TODAY })
  assert.deepEqual(rules.perfRange('bogus', null, null, TODAY), { preset: 'ytd', from: '2026-01-01', to: TODAY })
  assert.deepEqual(rules.perfRange('custom', '2026-03-01', '2026-04-30', TODAY), { preset: 'custom', from: '2026-03-01', to: '2026-04-30' })
  assert.equal(rules.perfRange('custom', '2026-03-01', '', TODAY).error, 'Enter both dates.')
  assert.equal(rules.perfRange('custom', 'March', '2026-04-30', TODAY).error, 'Enter both dates.')
  assert.equal(rules.perfRange('custom', '2026-05-01', '2026-04-30', TODAY).error, 'The end date is before the start date.')
  assert.equal(rules.perfRange('custom', '2020-01-01', '2026-01-01', TODAY).error, 'Choose a period of three years or less.')
})

test('performance settings parse safely', () => {
  assert.equal(rules.parseGroupBy('department'), 'department')
  assert.equal(rules.parseGroupBy('area'), 'location')
  assert.deepEqual(rules.parseSections(['osha', 'nope', 'incidents']), ['incidents', 'osha'], 'kept in report order')
  assert.deepEqual(rules.parseSections('loto'), ['loto'])
  assert.deepEqual(rules.parseSections(undefined), rules.PERF_SECTION_KEYS)
  assert.equal(rules.parseEmployeeLimit('100'), 25)
  assert.equal(rules.parseEmployeeLimit('0'), 5)
  assert.equal(rules.parseEmployeeLimit('7'), 7)
  assert.equal(rules.parseHours('200,000'), 200000)
  assert.equal(rules.parseHours('-5'), null)
  assert.equal(rules.parseHours(''), null)
  assert.equal(rules.parseHours('lots'), null)
  // Every section other than the computed score is read with a module permission.
  for (const section of rules.PERF_SECTIONS) if (section.key !== 'safety_score') assert.match(section.permission, /\.view$/, section.key)
})

test('TRIR and DART per 200,000 hours, unknown without hours', () => {
  assert.deepEqual(rules.rates(2, 1, 1, 200000), { trir: 2, dart: 2 })
  assert.deepEqual(rules.rates(3, 0, 0, 400000), { trir: 1.5, dart: 0 })
  const unknown = rules.rates(3, 1, 0, null)

  assert.equal(unknown.trir, null)
  assert.equal(unknown.dart, null)
})

test('hours worked: typed in, then Form 300A prorated, then 2,000 a year per person', () => {
  const people = [
    { id: 'a', groupKey: 'L1', locationId: 'L1' },
    { id: 'b', groupKey: 'L1', locationId: 'L1' },
    { id: 'c', groupKey: 'L2', locationId: 'L2' },
    { id: 'd', groupKey: 'none', locationId: null }
  ]
  const manual = rules.allocateHours({ people, manualHours: 100000, establishments: [], from: '2026-01-01', to: '2026-12-31' })

  assert.equal(manual.source, 'manual')
  assert.equal(manual.total, 100000)
  assert.equal(manual.byGroup.get('L1'), 50000)

  const year = rules.allocateHours({ people, manualHours: null, establishments: [{ locationId: 'L1', year: 2026, hours: 9000 }], from: '2026-01-01', to: '2026-12-31' })

  assert.equal(year.source, 'mixed')
  assert.equal(year.byGroup.get('L1'), 9000)
  assert.equal(year.byGroup.get('L2'), 2000)
  assert.equal(year.byGroup.get('none'), 2000)
  assert.equal(year.total, 13000)

  // Half of 2025 (a 365-day year) from its 300A, then the rest of the range from 2026's.
  const span = rules.allocateHours({ people: people.slice(0, 2), manualHours: null, establishments: [{ locationId: 'L1', year: 2025, hours: 7300 }, { locationId: 'L1', year: 2026, hours: 3650 }], from: '2025-07-03', to: '2026-01-31' })
  const shares = rules.yearShares('2025-07-03', '2026-01-31')

  assert.deepEqual(shares.map(item => item.year), [2025, 2026])
  assert.equal(span.source, 'osha_300a')
  assert.equal(span.total, Math.round(7300 * shares[0].share + 3650 * shares[1].share))

  assert.equal(rules.allocateHours({ people, manualHours: null, establishments: [], from: '2026-01-01', to: '2026-12-31' }).source, 'estimate')
  assert.deepEqual(rules.allocateHours({ people: [], manualHours: null, establishments: [], from: '2026-01-01', to: '2026-12-31' }).source, 'none')
})

test('employee score and reasons', () => {
  const clean = { openIncidents: 0, recordables: 0, overdueTraining: 0, expiredCerts: 0, expiringCerts: 0, openClaims: 0, completedTraining: 0 }

  assert.equal(rules.employeeScore(clean), 100)
  assert.equal(rules.employeeScore({ ...clean, completedTraining: 9 }), 100, 'capped at 100')
  assert.equal(rules.employeeScore({ ...clean, openIncidents: 1, recordables: 1, overdueTraining: 1, expiredCerts: 1, expiringCerts: 1, openClaims: 1, completedTraining: 2 }), 100 - 12 - 8 - 6 - 5 - 2 - 4 + 4)
  assert.equal(rules.employeeScore({ ...clean, openIncidents: 20 }), 0)
  assert.deepEqual(rules.employeeReasons({ ...clean, openIncidents: 2, expiringCerts: 1, openClaims: 1 }), ['2 open incidents', '1 certification expiring', "1 open workers' comp claim"])
})

test('formatting, CSV and file names', () => {
  assert.equal(rules.formatMetric(null, 'count'), '—')
  assert.equal(rules.formatMetric(1.5, 'rate'), '1.50')
  assert.equal(rules.formatMetric(80, 'percent'), '80%')
  assert.equal(rules.formatMetric(123456.4, 'hours'), '123,456')
  const csv = rules.toCsv([
    ['Name', 'Value'],
    ['=HYPERLINK("x")', -5],
    ['a,b', null],
    ['+1 line\nbreak', 0]
  ])

  assert.equal(csv, '﻿Name,Value\r\n"\'=HYPERLINK(""x"")",-5\r\n"a,b",\r\n"\'+1 line\nbreak",0\r\n')
  assert.equal(rules.exportFileName('safety-analytics', '2026-07-01', TODAY, 'xlsx'), 'safety-analytics-2026-07-01-to-2026-12-03.xlsx')
})

test('monthly statistics: per month and location, hidden modules blank', () => {
  const people = new Map([['p1', { locationId: 'L1' }]])
  const rows = rules.monthlyStatRows({
    incidents: [
      { day: '2026-11-03', locationId: 'L1', injury: true },
      { day: '2026-11-20', locationId: 'L1', injury: false },
      { day: '2026-10-01', locationId: null, injury: false }
    ],
    osha: null,
    observations: [{ day: '2026-11-04', locationId: 'L1', type: 'NEAR_MISS' }],
    inspections: [{ day: '2026-11-05', locationId: 'L1', status: 'closed' }, { day: '2026-11-06', locationId: 'L1', status: 'draft' }],
    actions: [{ created: '2026-10-10', closed: '2026-11-02', locationId: 'L1' }],
    training: { completions: [{ personnelId: 'p1', day: '2026-11-09' }, { personnelId: 'gone', day: '2026-11-09' }], people },
    jsas: []
  })

  assert.deepEqual(
    rows.map(row => row.month),
    ['2026-11', '2026-11', '2026-10', '2026-10'],
    'newest month first, one row per month and location'
  )
  const nov = rows.find(row => row.month === '2026-11' && row.locationId === 'L1').counts

  assert.deepEqual(nov, {
    incidents: 2,
    injuries: 1,
    recordables: null,
    observations: 1,
    unsafe_observations: 1,
    inspections: 2,
    inspections_completed: 1,
    actions_opened: 0,
    actions_closed: 1,
    training_completions: 1,
    jsas: 0
  })
  assert.equal(rows.find(row => row.month === '2026-10' && row.locationId === 'L1').counts.actions_opened, 1)
  assert.equal(rows.find(row => row.month === '2026-11' && row.locationId === null).counts.training_completions, 1, 'a person not found has no location')
  assert.equal(rows.find(row => row.month === '2026-10' && row.locationId === null).counts.incidents, 1)
  assert.deepEqual(
    rules.MONTHLY_STAT_COLUMNS.map(item => item.key),
    Object.keys(nov)
  )
})

test('XLSX writer: sheet names, columns, and a workbook the importer reads back', () => {
  assert.equal(writer.columnName(0), 'A')
  assert.equal(writer.columnName(25), 'Z')
  assert.equal(writer.columnName(26), 'AA')
  assert.equal(writer.columnName(701), 'ZZ')
  assert.deepEqual(writer.sheetNames(['Summary', 'summary', 'a/b:c*?', "'Quoted'", '', 'x'.repeat(40)]), ['Summary', 'summary 2', 'a b c', 'Quoted', 'Sheet5', 'x'.repeat(31)])
  assert.equal(writer.crc32(new TextEncoder().encode('123456789')), 0xcbf43926)

  const bytes = writer.writeXlsx([
    {
      name: 'Report',
      rows: [
        ['Metric', 'All'],
        ['TRIR', 1.25],
        ['Formula-looking', '=1+1'],
        ['Tags & <brackets>', true],
        ['Empty', null]
      ]
    },
    { name: 'Report', rows: [['Second'], ['row']] }
  ])

  assert.equal(reader.isZip(bytes), true)
  const book = reader.readXlsx(bytes)

  assert.deepEqual(
    book.sheets.map(sheet => sheet.name),
    ['Report', 'Report 2']
  )
  assert.deepEqual(book.rows.slice(0, 4), [
    ['Metric', 'All'],
    ['TRIR', '1.25'],
    ['Formula-looking', '=1+1'],
    ['Tags & <brackets>', 'TRUE']
  ])
  assert.deepEqual(book.risks, { macros: false, embeddedObjects: false, activeX: false, externalLinks: false })
  assert.deepEqual(reader.readXlsx(bytes, { sheet: 'Report 2' }).rows, [['Second'], ['row']])
})
