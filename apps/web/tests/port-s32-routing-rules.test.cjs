/**
 * Port slice 32d (Labels & Printing: routing, supplies, analytics, Bluetooth and HTML labels): unit tests for
 * src/lib/forgePrintRoutingRules.ts, src/lib/directBatch.ts, the HTML label in src/lib/forgeLabelRender.ts, and the
 * records' locations in src/lib/forgeModuleLabels.ts. 1.0's own cases are from industrial-print-routing.test.ts and
 * industrial-print-phase7.test.ts.
 * Run: node --experimental-strip-types --test apps/web/tests/port-s32-routing-rules.test.cjs
 */
const test = require('node:test')
const assert = require('node:assert/strict')
const path = require('path')

const rules = require(path.join(__dirname, '../src/lib/forgePrintRoutingRules.ts'))
const batch = require(path.join(__dirname, '../src/lib/directBatch.ts'))
const render = require(path.join(__dirname, '../src/lib/forgeLabelRender.ts'))
const printing = require(path.join(__dirname, '../src/lib/forgePrintingRules.ts'))
const records = require(path.join(__dirname, '../src/lib/forgeRecordLabels.ts'))
const modules = require(path.join(__dirname, '../src/lib/forgeModuleLabels.ts'))

const rule = (fields = {}) => ({
  id: fields.id || 'r1',
  name: 'Rule',
  priority: 100,
  enabled: true,
  location_id: null,
  division_id: null,
  source_module: null,
  record_type: null,
  printer_id: 'p1',
  group_id: null,
  ...fields
})

// ---------------------------------------------------------------------------
// Routing
// ---------------------------------------------------------------------------

test('a rule matches when every condition it sets matches; an empty one matches every label', () => {
  const context = { locationId: 'L1', divisionId: 'D1', module: 'equipment', recordType: 'asset' }

  assert.equal(rules.ruleMatches(rule(), context), true)
  assert.equal(rules.ruleMatches(rule({ location_id: 'L1', source_module: 'equipment' }), context), true)
  assert.equal(rules.ruleMatches(rule({ location_id: 'L2' }), context), false)
  assert.equal(rules.ruleMatches(rule({ record_type: 'asset', division_id: 'D2' }), context), false)
  assert.equal(rules.ruleMatches(rule({ enabled: false }), context), false)
  assert.equal(rules.ruleMatches(rule({ location_id: 'L1' }), {}), false, 'a record with no location matches no location rule')
})

test('the highest priority match wins, then by name (1.0)', () => {
  const list = [
    rule({ id: 'low', name: 'B', priority: 50 }),
    rule({ id: 'high-b', name: 'B', priority: 200 }),
    rule({ id: 'high-a', name: 'A', priority: 200 }),
    rule({ id: 'off', name: 'A', priority: 900, enabled: false }),
    rule({ id: 'other', name: 'A', priority: 999, source_module: 'loto' })
  ]

  assert.equal(rules.pickRule(list, { module: 'equipment' }).id, 'high-a')
  assert.equal(rules.pickRule(list, { module: 'loto' }).id, 'other')
  assert.equal(rules.pickRule([rule({ source_module: 'loto' })], { module: 'equipment' }), null)
})

test('without a rule: the default where the record is, then the company default, then the only default', () => {
  const site = { id: 'site', is_default: true, location_id: 'L1' }
  const company = { id: 'company', is_default: true, location_id: null }
  const plain = { id: 'plain', is_default: false, location_id: null }

  assert.equal(rules.pickDefault([plain, site, company], 'L1').id, 'site')
  assert.equal(rules.pickDefault([plain, site, company], 'L2').id, 'company')
  assert.equal(rules.pickDefault([plain, site, company], null).id, 'company')
  assert.equal(rules.pickDefault([plain, site], null).id, 'site', 'one default anywhere is the default')
  assert.equal(rules.pickDefault([plain, site], 'L2'), null, 'another location’s default isn’t used for a record elsewhere')
  assert.equal(rules.pickDefault([plain], 'L1'), null)
})

test('a group uses its first printer that can print; with none, the first (the job waits there)', () => {
  const members = [{ id: 'a' }, { id: 'b' }, { id: 'c' }]

  assert.deepEqual(rules.pickMember(members, m => m.id !== 'a'), { printer: { id: 'b' }, skipped: [{ id: 'a' }] })
  assert.deepEqual(rules.pickMember(members, () => true), { printer: { id: 'a' }, skipped: [] })
  assert.deepEqual(rules.pickMember(members, () => false), { printer: { id: 'a' }, skipped: [] })
  assert.equal(rules.pickMember([], () => true), null)
})

test('a batch is routed by its records’ place only when they all share it', () => {
  assert.deepEqual(records.sharedPlace([{ locationId: 'L1', divisionId: 'D1' }, { locationId: 'L1' }]), { locationId: 'L1', divisionId: null })
  assert.deepEqual(records.sharedPlace([{ locationId: 'L1' }, { locationId: 'L2' }]), { locationId: null, divisionId: null })
  assert.deepEqual(records.sharedPlace([]), { locationId: null, divisionId: null })
})

test('module labels carry the record’s location and division; LOTO uses its equipment’s', () => {
  const asset = modules.assetLabel({ id: 'a1', name: 'Pump', location_id: 'L1', division_id: 'D1' })

  assert.equal(asset.locationId, 'L1')
  assert.equal(asset.divisionId, 'D1')
  assert.equal(modules.lotoLabel({ id: 'p1', title: 'Pump LOTO', forge_assets: { location_id: 'L2' } }).locationId, 'L2')
  assert.equal(Object.hasOwn(modules.oshaCaseLabel({ id: 'o1', case_number: '7' }), 'locationId'), false)
})

test('Bluetooth printers take jobs without a bridge and are always available', () => {
  const direct = { bridge_id: null, transport_type: 'BRADY_WEB_BLUETOOTH', enabled: true, archived_at: null, ready: false }

  assert.equal(printing.isDirectPrinter(direct), true)
  assert.equal(printing.takesJobs(direct), true)
  assert.equal(printing.takesJobs({ bridge_id: null, transport_type: 'WINDOWS_SPOOLER' }), false)
  assert.equal(printing.isDirectPrinter({ bridge_id: 'b', transport_type: 'BRADY_WEB_BLUETOOTH' }), false, 'a bridge’s Bluetooth printer prints through the bridge')
  assert.deepEqual(printing.printerAvailable(direct, null), { ok: true, reason: null })
  assert.equal(printing.printerAvailable({ ...direct, enabled: false }, null).ok, false)
  assert.equal(printing.printerAvailable({ bridge_id: null, transport_type: 'WINDOWS_SPOOLER', enabled: true, archived_at: null, ready: true }, null).reason, 'No bridge.')
})

// ---------------------------------------------------------------------------
// Supplies
// ---------------------------------------------------------------------------

test('supply form: names, kinds and whole numbers; critical never above low', () => {
  const ok = rules.cleanSupply({ name: ' Ribbon ', supplyType: 'RIBBON', warningThreshold: '20', criticalThreshold: '5', unit: '' })

  assert.equal(ok.error, null)
  assert.deepEqual(ok.values, { name: 'Ribbon', supply_type: 'RIBBON', sku: null, unit: 'labels', warning_threshold: 20, critical_threshold: 5, enabled: true })
  assert.equal(rules.cleanSupply({ name: '', supplyType: 'LABELS', warningThreshold: 1, criticalThreshold: 0 }).error, 'Name the supply.')
  assert.match(rules.cleanSupply({ name: 'x', supplyType: 'GLITTER', warningThreshold: 1, criticalThreshold: 0 }).error, /kind/)
  assert.match(rules.cleanSupply({ name: 'x', supplyType: 'LABELS', warningThreshold: 1.5, criticalThreshold: 0 }).error, /whole numbers/)
  assert.match(rules.cleanSupply({ name: 'x', supplyType: 'LABELS', warningThreshold: 5, criticalThreshold: 6 }).error, /critical/)
  assert.equal(rules.cleanQuantity(''), null)
  assert.equal(rules.cleanQuantity('-1'), null)
  assert.equal(rules.cleanQuantity('0'), 0)
})

test('supply percent (1.0): of the starting quantity, 0 to 100, none without one', () => {
  assert.equal(rules.supplyPercent(200, 50), 25)
  assert.equal(rules.supplyPercent(0, 10), null)
  assert.equal(rules.supplyPercent(10, 20), 100)
  assert.equal(rules.supplyPercent(10, -5), 0)
})

test('the types a label uses up match 1.0 (the database trigger has the same list)', () => {
  assert.deepEqual([...rules.COUNTED_TYPES].sort(), ['CARDS', 'LABELS', 'PAPER', 'RIBBON', 'SPECIALTY_MEDIA'])
})

// ---------------------------------------------------------------------------
// Analytics
// ---------------------------------------------------------------------------

test('report dates: the last 30 days, swapped when backwards, at most a year, real dates only', () => {
  assert.deepEqual(rules.reportRange(undefined, undefined, '2026-12-21'), { from: '2026-11-22', to: '2026-12-21' })
  assert.deepEqual(rules.reportRange('2026-12-10', '2026-12-01', '2026-12-21'), { from: '2026-12-01', to: '2026-12-10' })
  assert.deepEqual(rules.reportRange('2020-01-01', '2026-12-21', '2026-12-21'), { from: '2025-12-21', to: '2026-12-21' })
  assert.deepEqual(rules.reportRange('2026-02-30', 'nope', '2026-03-31'), { from: '2026-03-02', to: '2026-03-31' })
})

test('shares and durations read as people say them', () => {
  assert.equal(rules.share(1, 3), '33.3%')
  assert.equal(rules.share(0, 0), '—')
  assert.equal(rules.spell(null), '—')
  assert.equal(rules.spell(8.4), '8 s')
  assert.equal(rules.spell(125), '2 min 5 s')
  assert.equal(rules.spell(3840), '1 h 4 min')
})

// ---------------------------------------------------------------------------
// HTML labels
// ---------------------------------------------------------------------------

test('HTML labels: a line for each block, tags and scripts gone, entities read, the first line the title', () => {
  const html = '<style>p{color:red}</style><h1>Pump  {{tag}}</h1><p>Serial: <b>{{serial}}</b></p><script>alert(1)</script><div>A &amp; B &lt;ok&gt;</div><br>'

  assert.deepEqual(render.htmlLines(html), ['Pump {{tag}}', 'Serial: {{serial}}', 'A & B <ok>'])
  assert.deepEqual(render.htmlAsFields(html, { tag: 'P-4', serial: '' }), { kind: 'FIELDS', title: 'Pump P-4', lines: ['Serial:', 'A & B <ok>'] })
  assert.deepEqual(render.htmlAsFields('', {}), { kind: 'FIELDS', title: 'Forge Label', lines: [] })
})

test('HTML labels: values are printed as written, never read as tags or placeholders', () => {
  const layout = render.htmlAsFields('<p>{{a}}</p><p>{{b}}</p>', { a: '<b>bold</b>', b: '{{secret}}' })
  const out = render.renderLabel({ kind: 'HTML', html: '<p>{{a}}</p><p>{{b}}</p>' }, { widthIn: 4, heightIn: 2, dpi: 300 }, { a: '<i>x</i>', b: '{{secret}}', secret: 'leak' })

  assert.equal(layout.title, '<b>bold</b>')
  assert.ok(out.svg.includes('&lt;i&gt;x&lt;/i&gt;'))
  assert.ok(!out.svg.includes('leak'))
})

test('HTML labels export to ZPL as their text', () => {
  const zpl = render.labelZpl({ kind: 'HTML', html: '<p>Tag {{t}}</p>' }, { widthIn: 2, heightIn: 1, dpi: 300 }, { t: '7' })

  assert.ok(zpl.includes('^FDTag 7^FS'))
})

// ---------------------------------------------------------------------------
// Bluetooth batches
// ---------------------------------------------------------------------------

const fakePrinter = (script = {}) => {
  const log = []
  let calls = 0

  const deps = {
    state: async () => {
      calls += 1

      return (script.state && script.state(calls)) || { fault: null, labelsLeft: null, ribbonLeft: null, directThermal: null }
    },
    label: async id => {
      if (script.missing?.includes(id)) throw new Error('gone')

      return new Uint8Array([id.length])
    },
    send: async (labels, copies) => {
      if (script.sendFails) throw new Error('Bluetooth to the printer dropped.')
      log.push(['send', labels.length, copies])
    },
    report: async (ids, status, message) => {
      log.push([status, ids.join(','), message || null])

      return script.reportFails && status === 'COMPLETED' ? { error: 'offline' } : {}
    },
    wait: async () => undefined
  }

  return { deps, log }
}

const ids = n => Array.from({ length: n }, (_, index) => 'j' + (index + 1))

test('a batch goes in print jobs of ten, each marked printing, then printed', async () => {
  const { deps, log } = fakePrinter()
  const progress = []
  const outcome = await batch.runDirect({ jobIds: ids(23), copies: 2 }, deps, text => progress.push(text))

  assert.deepEqual(outcome, { kind: 'done', sent: 23, failed: 0 })
  assert.deepEqual(
    log.filter(entry => entry[0] === 'send'),
    [
      ['send', 10, 2],
      ['send', 10, 2],
      ['send', 3, 2]
    ]
  )
  assert.equal(log.filter(entry => entry[0] === 'COMPLETED').length, 3)
  assert.equal(progress[2], 'Printing labels 21–23 of 23…')
})

test('a new fault pauses at the labels not yet printed; Resume carries on from there', async () => {
  // The second job's check after sending sees the printer out of labels.
  const states = { 1: 80, 2: 80, 3: 80, 4: 80, 5: 0 }
  const { deps, log } = fakePrinter({ state: call => ({ fault: null, labelsLeft: states[call] ?? 50, ribbonLeft: null, directThermal: null }) })
  const paused = await batch.runDirect({ jobIds: ids(25), copies: 1 }, deps)

  assert.equal(paused.kind, 'paused')
  assert.equal(paused.nextIndex, 10)
  assert.equal(paused.sent, 10)
  assert.match(paused.message, /^Paused at label 11 of 25\. The printer is out of labels\./)
  assert.ok(!log.some(entry => entry[0] === 'COMPLETED' && entry[1].includes('j11')), 'the paused labels are not marked printed')

  const again = fakePrinter()
  const resumed = await batch.runDirect({ jobIds: ids(25), copies: 1, from: paused.nextIndex, sent: paused.sent }, again.deps)

  assert.deepEqual(resumed, { kind: 'done', sent: 25, failed: 0 })
  assert.equal(again.log.filter(entry => entry[0] === 'send').length, 2)
})

test('a fault already showing when the run starts doesn’t stop it; a different one does', async () => {
  const same = fakePrinter({ state: () => ({ fault: { key: 'cover', text: 'Cover open.' }, labelsLeft: null, ribbonLeft: null, directThermal: null }) })

  assert.equal((await batch.runDirect({ jobIds: ids(3), copies: 1 }, same.deps)).kind, 'done')

  const changed = fakePrinter({ state: call => ({ fault: call > 2 ? { key: 'jam', text: 'Label jam.' } : null, labelsLeft: null, ribbonLeft: null, directThermal: null }) })
  const outcome = await batch.runDirect({ jobIds: ids(1), copies: 1 }, changed.deps)

  assert.equal(outcome.kind, 'paused')
  assert.match(outcome.message, /^Label jam\. Fix the printer/)
})

test('running out of ribbon is ignored on direct thermal labels', async () => {
  const thermal = fakePrinter({ state: call => ({ fault: null, labelsLeft: null, ribbonLeft: call > 2 ? 0 : 40, directThermal: true }) })

  assert.equal((await batch.runDirect({ jobIds: ids(2), copies: 1 }, thermal.deps)).kind, 'done')

  const ribbon = fakePrinter({ state: call => ({ fault: null, labelsLeft: null, ribbonLeft: call > 2 ? 0 : 40, directThermal: false }) })

  assert.equal((await batch.runDirect({ jobIds: ids(2), copies: 1 }, ribbon.deps)).kind, 'paused')
})

test('a send that fails pauses without marking anything printed', async () => {
  const { deps, log } = fakePrinter({ sendFails: true })
  const outcome = await batch.runDirect({ jobIds: ids(2), copies: 1 }, deps)

  assert.equal(outcome.kind, 'paused')
  assert.equal(outcome.nextIndex, 0)
  assert.match(outcome.message, /Bluetooth to the printer dropped/)
  assert.ok(!log.some(entry => entry[0] === 'COMPLETED'))
})

test('labels that can’t load fail; with "stop at the first failure" the run ends there', async () => {
  const carry = fakePrinter({ missing: ['j2'] })

  assert.deepEqual(await batch.runDirect({ jobIds: ids(3), copies: 1 }, carry.deps), { kind: 'done', sent: 2, failed: 1 })
  assert.ok(carry.log.some(entry => entry[0] === 'FAILED' && entry[1] === 'j2'))

  const stop = fakePrinter({ missing: ['j2'] })
  const outcome = await batch.runDirect({ jobIds: ids(3), copies: 1, stopOnFail: true }, stop.deps)

  assert.equal(outcome.kind, 'done')
  assert.equal(outcome.sent, 0)
  assert.match(outcome.message, /^Stopped/)
  assert.ok(!stop.log.some(entry => entry[0] === 'send'))
})

test('labels that printed but couldn’t be recorded say so instead of printing on', async () => {
  const { deps, log } = fakePrinter({ reportFails: true })
  const outcome = await batch.runDirect({ jobIds: ids(12), copies: 1 }, deps)

  assert.equal(outcome.kind, 'done')
  assert.equal(outcome.sent, 10)
  assert.match(outcome.message, /couldn’t record it: offline/)
  assert.equal(log.filter(entry => entry[0] === 'send').length, 1)
})
