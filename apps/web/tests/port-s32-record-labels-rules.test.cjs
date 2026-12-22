/**
 * Port slice 32c (Labels & Printing: printing from records): unit tests for src/lib/forgeRecordLabels.ts and
 * src/lib/forgeModuleLabels.ts.
 * Run: node --experimental-strip-types --test apps/web/tests/port-s32-record-labels-rules.test.cjs
 */
const test = require('node:test')
const assert = require('node:assert/strict')
const path = require('path')

const labels = require(path.join(__dirname, '../src/lib/forgeRecordLabels.ts'))
const modules = require(path.join(__dirname, '../src/lib/forgeModuleLabels.ts'))
const render = require(path.join(__dirname, '../src/lib/forgeLabelRender.ts'))

test('record values: strings only, empty ones dropped, odd keys refused, sizes capped', () => {
  const values = labels.cleanValues({ title: ' Pump 4 ', serialNumber: 12, empty: '  ', missing: null, 'bad key': 'x', long: 'y'.repeat(5000) })

  assert.deepEqual(Object.keys(values), ['title', 'serialNumber', 'long'])
  assert.equal(values.title, 'Pump 4')
  assert.equal(values.serialNumber, '12')
  assert.equal(values.long.length, 2000)
  assert.deepEqual(labels.cleanValues(['a']), {})
  assert.deepEqual(labels.cleanValues(null), {})
})

test('content choices: placed fields always print, the rest only when ticked, a title always', () => {
  const values = { title: 'Pump 4', qr: 'https://x/q/abc', assetTag: 'A-1', model: 'M2' }

  assert.deepEqual(labels.choosableKeys(values), ['assetTag', 'model'])
  assert.deepEqual(labels.includedValues(values, ['model'], 'x'), { title: 'Pump 4', qr: 'https://x/q/abc', model: 'M2' })
  assert.deepEqual(labels.includedValues({ assetTag: 'A-1' }, [], 'Equipment'), { title: 'Equipment' })
  assert.equal(labels.fieldName('serialNumber'), 'Serial number')
  assert.equal(labels.fieldName('asset_tag'), 'Asset tag')
  assert.equal(labels.fieldName('description'), 'Your own description')
})

test('the standard label: 1.0 layout, lines in order, placed text, sizes clamped, no placeholders', () => {
  const layout = labels.recordLayout(
    { title: 'Pump {{date}}', assetTag: 'A-1', station: 'Dock', instructions: 'Lock out\n\nTry start', footer: 'Call x100', qr: 'https://x/q/abc', brand: 'FORGE' },
    { module: 'Equipment', qrScale: 9, textScale: 0.8 }
  )

  assert.equal(layout.kind, 'FIELDS')
  assert.equal(layout.title, 'Pump { {date} }')
  assert.deepEqual(layout.lines, ['Asset tag: A-1'])
  assert.equal(layout.caption, 'Dock')
  assert.deepEqual(layout.footerLines, ['Lock out', 'Try start', 'Call x100'])
  assert.equal(layout.qrPayload, 'https://x/q/abc')
  assert.equal(layout.brand, 'FORGE')
  assert.equal(layout.qrScale, 1.5)
  assert.equal(layout.textScale, 0.8)
  assert.equal(labels.recordLayout({}, { module: 'OSHA' }).title, 'OSHA label')
  assert.equal(labels.recordLayout({}, { qrScale: 1 }).qrScale, undefined)
  const many = Object.fromEntries(Array.from({ length: 20 }, (_, i) => ['k' + i, String(i)]))

  assert.equal(labels.recordLayout(many).lines.length, 12)
})

test('sizes and scales: label stock checked, scales held between 50% and 150%', () => {
  assert.deepEqual(labels.cleanSize(4, 2), { widthIn: 4, heightIn: 2 })
  assert.equal(labels.cleanSize(0.2, 2), null)
  assert.equal(labels.cleanSize(13, 2), null)
  assert.equal(labels.cleanSize('x', 2), null)
  assert.equal(render.scaleOf(0.1), 0.5)
  assert.equal(render.scaleOf(3), 1.5)
  assert.equal(render.scaleOf('nope'), 1)
  assert.equal(labels.BUILTIN_STOCK.length, 4)
})

test('the standard label renders, and the QR and text sliders change it', () => {
  const size = { widthIn: 4, heightIn: 4, dpi: 300 }
  const base = labels.recordLayout({ title: 'Pump 4', assetTag: 'A-1', qr: 'https://x/q/abc' })
  const plain = render.renderLabel(base, size, {})
  const bigger = render.renderLabel({ ...base, qrScale: 1.5, textScale: 1.3 }, size, {})

  assert.ok(plain.printable)
  assert.ok(plain.svg.includes('Pump 4'))
  assert.notEqual(plain.svg, bigger.svg)
  const normalized = render.normalizeLayout({ kind: 'FIELDS', title: 't', qrScale: 7 })

  assert.equal(normalized.qrScale, 1.5)
})

test('module labels: 1.0 fields from 2.0 records, QR only when there is one, no employee on OSHA', () => {
  const asset = modules.assetLabel({ id: 'a1', name: 'Pump 4', asset_number: 'A-1', serial_number: 'S9', asset_type: 'Pump' }, { location: 'Plant', qr: 'https://x/q/t' })

  assert.equal(asset.recordId, 'a1')
  assert.deepEqual(asset.values, { title: 'Pump 4', assetTag: 'A-1', location: 'Plant', type: 'Pump', serialNumber: 'S9', qr: 'https://x/q/t' })
  assert.equal(modules.assetLabel({ id: 'a2', name: 'Fan' }).values.qr, undefined)

  const loto = modules.lotoLabel({ id: 'p1', title: 'Proc', procedure_number: 'LOTO-1', revision_number: 2 }, { equipment: 'Pump 4' })

  assert.equal(loto.title, 'Pump 4')
  assert.equal(loto.values.procedure, 'LOTO-1')

  const osha = modules.oshaCaseLabel({ id: 'o1', case_number: '2026-004', employee_name: 'Pat Doe', calendar_year: 2026, status: 'open' })

  assert.equal(osha.title, 'OSHA 2026-004')
  assert.ok(!JSON.stringify(osha.values).includes('Pat'))

  assert.equal(modules.personnelLabel({ id: 'u', first_name: 'Sam', last_name: 'Lee', preferred_name: 'Sammy' }).title, 'Sammy Lee')
  assert.equal(modules.vehicleLabel({ id: 'v', unit_number: 'T-12', vin: '1HGBH41JXMN109186' }).values.vin, '1HGBH41JXMN109186')
  assert.deepEqual(modules.trainingPortalLabel({ name: 'Dock kiosk', url: 'https://x/training-portal/abc' }).values, {
    title: 'Dock kiosk',
    brand: 'FORGE',
    subtitle: 'Scan to open training',
    qr: 'https://x/training-portal/abc'
  })
  assert.equal(modules.supplyStationLabel({ id: 's', name: 'Dock cage' }, { qr: 'https://x/q/s' }).values.subtitle, 'Scan to request supplies')
  for (const [module] of Object.entries(labels.PRINT_MODULES)) assert.match(module, /^[a-z]+$/)
})
