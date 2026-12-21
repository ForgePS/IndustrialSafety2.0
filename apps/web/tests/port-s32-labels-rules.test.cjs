/**
 * Port slice 32a (Labels & Printing): unit tests for src/lib/forgeLabelRender.ts and src/lib/forgeLabelRules.ts.
 * Run: node --experimental-strip-types --test apps/web/tests/port-s32-labels-rules.test.cjs
 */
const test = require('node:test')
const assert = require('node:assert/strict')
const path = require('path')

const render = require(path.join(__dirname, '../src/lib/forgeLabelRender.ts'))
const rules = require(path.join(__dirname, '../src/lib/forgeLabelRules.ts'))

const SIZE = { widthIn: 4, heightIn: 2, dpi: 300 }

test('placeholders: filled from values, dotted keys fall back to underscores, unknown ones go empty', () => {
  const values = { title: 'Forklift 12', asset_tag: 'EQ-12', 'date.current': '2026-12-17' }

  assert.equal(render.fillPlaceholders('{{ title }} / {{asset.tag}} / {{date.current}} / {{nope}}', values), 'Forklift 12 / EQ-12 / 2026-12-17 / ')
  assert.deepEqual(render.placeholderKeys('{{a}} {{ b.c }} {{a}}'), ['a', 'b.c'])
})

test('label values: defaults, then what was entered; required fields still empty are named', () => {
  const fields = [
    { key: 'title', type: 'string', label: 'Title', required: true, defaultValue: null },
    { key: 'site', type: 'string', label: 'Site', required: true, defaultValue: 'Bay 4' },
    { key: 'note', type: 'string', label: null, required: false, defaultValue: null }
  ]
  const none = render.labelValues(fields, { title: '   ' }, render.builtInValues('2026-12-17', '08:30'))

  assert.deepEqual(none.missing, ['Title'])
  assert.equal(none.values.site, 'Bay 4')
  assert.equal(none.values['datetime.current'], '2026-12-17 08:30')
  const filled = render.labelValues(fields, { title: 'Forklift', site: 'Dock' }, {})

  assert.deepEqual(filled.missing, [])
  assert.equal(filled.values.site, 'Dock')
})

test('Code 128: check digits for code sets B and C, stop pattern, and refusals', () => {
  // Start B (104) + P J J 1 2 3 C; check = (104 + 48*1 + 42*2 + 42*3 + 17*4 + 18*5 + 19*6 + 35*7) % 103 = 55
  assert.deepEqual(render.code128Values('PJJ123C'), [104, 48, 42, 42, 17, 18, 19, 35, 55])
  // Start C (105) + 12 34 56; check = (105 + 12 + 34*2 + 56*3) % 103 = 44
  assert.deepEqual(render.code128Values('123456'), [105, 12, 34, 56, 44])
  // An odd digit count stays in code set B
  assert.equal(render.code128Values('12345')[0], 104)
  assert.equal(render.code128Values('Ünïcode'), null)
  const modules = render.code128Modules('AB')

  assert.ok(modules.startsWith('11010010000'), 'start B')
  assert.ok(modules.endsWith('1100011101011'), 'stop')
  assert.equal(modules.length, 11 * 4 + 13)
  assert.equal(render.CODE128_PATTERNS.length, 107)
  for (const pattern of render.CODE128_PATTERNS.slice(0, 106)) assert.equal(pattern.length, 11)
})

test('wrapping: words wrap, long codes hard-break, nothing passes the width', () => {
  const lines = render.wrapText('Inspect before each shift ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789', 200, 20)

  assert.ok(lines.length >= 3)
  for (const line of lines) assert.ok(render.textWidth(line, 20) <= 200, line)
  assert.deepEqual(render.wrapText('one\ntwo', 1000, 10), ['one', 'two'])
})

test('elements layout: real size in inches, text escaped, QR and barcode as shapes', () => {
  const layout = render.normalizeLayout({ kind: 'ELEMENTS', elements: render.starterElements() })
  const values = render.sampleValues(render.starterFields())

  values.title = 'Tank <A> & "B"'
  values.qr = 'https://forge.test/q/ABC'
  values.asset = 'EQ-0012'
  const out = render.renderLabel(layout, SIZE, values)

  assert.equal(out.printable, true)
  assert.deepEqual(out.warnings, [])
  assert.match(out.svg, /^<svg [^>]*width="4in" height="2in" viewBox="0 0 1200 600"/)
  assert.ok(out.svg.includes('Tank &lt;A&gt; &amp; &quot;B&quot;'))
  assert.ok(!out.svg.includes('<A>'))
  assert.ok(out.svg.includes('>EQ-0012</text>'), 'barcode text under the bars')
  assert.ok((out.svg.match(/<path /g) || []).length >= 2, 'QR and barcode drawn as paths')
  assert.ok(!out.svg.includes('<image'), 'no embedded images')
})

test('elements layout: too-long QR content and unsupported barcode text are warned and outlined', () => {
  const layout = render.normalizeLayout({
    kind: 'ELEMENTS',
    elements: [
      { id: 'q', type: 'qr', x: 0, y: 0, width: 1, height: 1, content: 'x'.repeat(200) },
      { id: 'b', type: 'barcode', x: 1, y: 0, width: 2, height: 0.5, content: 'Ω' }
    ]
  })
  const out = render.renderLabel(layout, SIZE, {})

  assert.equal(out.warnings.length, 2)
  assert.match(out.warnings[0], /more than 134 characters/)
  assert.match(out.warnings[1], /Code 128 can't hold/)
  assert.equal((out.svg.match(/stroke-dasharray/g) || []).length, 2)
})

test('standard layout: shrinks to fit a small label and keeps the title', () => {
  const layout = render.normalizeLayout({
    kind: 'FIELDS',
    brand: 'Forge',
    title: '{{title}}',
    subtitle: 'Main plant',
    lines: ['One', 'Two', 'Three', 'Four'],
    qrPayload: 'https://forge.test/q/1',
    caption: 'Scan',
    footerLines: ['A', 'B', 'C', 'D']
  })
  const small = render.renderLabel(layout, { widthIn: 2, heightIn: 1, dpi: 300 }, { title: 'Eye wash station 3' })
  const big = render.renderLabel(layout, { widthIn: 4, heightIn: 4, dpi: 300 }, { title: 'Eye wash station 3' })

  assert.ok(small.svg.includes('Eye wash'))
  assert.ok(big.svg.includes('Four'), 'room for every detail line on 4x4')
  assert.ok(!small.svg.includes('Four'), 'detail lines dropped on 2x1')
  for (const [, y] of small.svg.matchAll(/<text x="[^"]+" y="([^"]+)"/g)) assert.ok(Number(y) <= 300, 'every line on the 2x1 label')
})

test('HTML layouts print their text on the standard label, as 1.0 did without a browser (slice 32d)', () => {
  const out = render.renderLabel(render.normalizeLayout({ kind: 'HTML', html: '<b>x</b>' }), SIZE, {})

  assert.equal(out.printable, true)
  assert.ok(!out.svg.includes('<b>'))
  assert.ok(out.svg.includes('>x</text>'))
  assert.ok(out.warnings.some(warning => warning.includes('without its styling')))
})

test('normalizing: unknown types become text, sizes clamp, fields need valid keys', () => {
  const element = render.normalizeElement({ type: 'sparkle', x: -3, y: 99, width: 0, fontSizePt: 500 }, 2)

  assert.equal(element.type, 'text')
  assert.equal(element.id, 'el-3')
  assert.equal(element.x, 0)
  assert.equal(element.y, 24)
  assert.equal(element.width, 0.01)
  assert.equal(element.fontSizePt, 72)
  const fields = render.normalizeFields([{ fieldKey: 'asset.tag', fieldType: 'string', required: true }, { key: 'bad key' }, null])

  assert.deepEqual(fields, [{ key: 'asset.tag', type: 'string', label: null, required: true, defaultValue: null }])
})

test('ZPL: size in dots, fields filled, ^ and ~ and control characters kept out', () => {
  const layout = render.normalizeLayout({
    kind: 'ELEMENTS',
    elements: [
      { id: 't', type: 'text', x: 0.1, y: 0.1, width: 3, height: 0.3, content: 'A^B~C\nD {{x}}', fontSizePt: 12 },
      { id: 'q', type: 'qr', x: 3, y: 0.1, width: 0.9, height: 0.9, content: '{{x}}' },
      { id: 'b', type: 'barcode', x: 0.1, y: 1.4, width: 3.8, height: 0.5, content: '{{x}}' },
      { id: 'r', type: 'rectangle', x: 0, y: 0, width: 4, height: 2, strokeWidthPt: 2 }
    ]
  })
  const zpl = render.labelZpl(layout, SIZE, { x: 'EQ-1' })

  assert.match(zpl, /^\^XA\n\^PW1200\n\^LL600\n/)
  assert.ok(zpl.includes('^FO30,30^A0N,50,30^FDA B C D EQ-1^FS'))
  assert.ok(zpl.includes('^BQN,2,') && zpl.includes('^FDQA,EQ-1^FS'))
  assert.ok(zpl.includes('^BCN,') && zpl.includes('^FDEQ-1^FS'))
  assert.ok(zpl.includes('^FO0,0^GB1200,600,8^FS'))
  assert.ok(zpl.endsWith('^XZ'))
})

test('layout problems: duplicate fields, elements off the label, field text without a field', () => {
  const layout = render.normalizeLayout({
    kind: 'ELEMENTS',
    elements: [
      { id: 'off', type: 'text', x: 5, y: 0, content: 'x' },
      { id: 'dyn', type: 'dynamicText', x: 0, y: 0 }
    ]
  })
  const fields = render.normalizeFields([{ key: 'a' }, { key: 'a' }])
  const problems = render.layoutProblems(layout, fields, SIZE)

  assert.equal(problems.length, 3)
})

test('template details: name and code required, codes are plain', () => {
  assert.equal(rules.checkTemplateMeta({ name: '', code: 'A' }).error, 'Give the template a name.')
  assert.match(rules.checkTemplateMeta({ name: 'A', code: 'has space' }).error, /letters, numbers/)
  const ok = rules.checkTemplateMeta({ name: ' Asset tag ', code: 'ASSET-4X2', description: '  ' })

  assert.deepEqual(ok.value, { code: 'ASSET-4X2', name: 'Asset tag', category: 'Custom Labels', description: null })
  assert.equal(rules.codeFromName('Asset tag 4x2 (Brady)'), 'ASSET-TAG-4X2-BRADY')
})

test('drafts: size and DPI checked, the layout cleaned, problems stop the save', () => {
  assert.match(rules.checkDraft({ widthIn: 0, heightIn: 2, dpi: 300 }).error, /between 0 and 24/)
  assert.match(rules.checkDraft({ widthIn: 4, heightIn: 2, dpi: 250 }).error, /203, 300 or 600/)
  assert.match(rules.checkDraft({ widthIn: 4, heightIn: 2, dpi: 300, layout: { kind: 'TEST_PRINT' } }).error, /Choose the elements/)
  assert.match(
    rules.checkDraft({ widthIn: 4, heightIn: 2, dpi: 300, layout: { kind: 'ELEMENTS', elements: [{ type: 'text', x: 9 }] } }).error,
    /off the label/
  )
  const ok = rules.checkDraft({ widthIn: '4', heightIn: '2', dpi: '300', layout: { kind: 'ELEMENTS', elements: render.starterElements() }, fields: render.starterFields() })

  assert.equal(ok.error, null)
  assert.equal(ok.value.layout.elements.length, 4)
})

test('media: name and size required, printable area fits inside', () => {
  assert.equal(rules.checkMedia({ name: '', widthIn: 4, heightIn: 2 }).error, 'Give the media a name.')
  assert.match(rules.checkMedia({ name: 'X', widthIn: 4, heightIn: 2, printableWidthIn: 5 }).error, /printable width/)
  const ok = rules.checkMedia({ name: 'B-427', widthIn: '1.5', heightIn: '0.75', partNumber: ' B-427 ', continuous: true })

  assert.equal(ok.error, null)
  assert.equal(ok.value.manufacturer, 'Brady')
  assert.equal(ok.value.part_number, 'B-427')
  assert.equal(ok.value.continuous, true)
  assert.equal(ok.value.die_cut, true)
  assert.equal(ok.value.printable_width_in, null)
})
