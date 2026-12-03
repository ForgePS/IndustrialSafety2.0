/**
 * Port slice 23c (Import Center follow-ups): unit tests for src/lib/forgeXlsx.ts and src/lib/forgeImportScan.ts.
 * Workbooks are built in memory with a tiny zip writer; the EICAR test string is assembled at run time.
 * Run: node --experimental-strip-types --test apps/web/tests/port-s23c-xlsx-scan.test.cjs
 */
const test = require('node:test')
const assert = require('node:assert/strict')
const path = require('path')
const net = require('net')
const zlib = require('zlib')

const xlsx = require(path.join(__dirname, '../src/lib/forgeXlsx.ts'))
const scan = require(path.join(__dirname, '../src/lib/forgeImportScan.ts'))

const EICAR = ['X5O!P%@AP[4\\PZX54(P^)7CC)7}', '$EICAR-STANDARD-ANTIVIRUS', '-TEST-FILE!$H+H*'].join('')

const crc32 = buffer => {
  let crc = ~0

  for (const byte of buffer) {
    crc ^= byte
    for (let k = 0; k < 8; k += 1) crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1))
  }

  return ~crc >>> 0
}

/** files: { name: string | Buffer } → a zip (deflate). */
const zip = files => {
  const locals = []
  const centrals = []
  let offset = 0

  for (const [name, content] of Object.entries(files)) {
    const data = Buffer.isBuffer(content) ? content : Buffer.from(content, 'utf8')
    const packed = zlib.deflateRawSync(data)
    const nameBytes = Buffer.from(name, 'utf8')
    const local = Buffer.alloc(30)

    local.writeUInt32LE(0x04034b50, 0)
    local.writeUInt16LE(20, 4)
    local.writeUInt16LE(8, 8)
    local.writeUInt32LE(crc32(data), 14)
    local.writeUInt32LE(packed.length, 18)
    local.writeUInt32LE(data.length, 22)
    local.writeUInt16LE(nameBytes.length, 26)
    const central = Buffer.alloc(46)

    central.writeUInt32LE(0x02014b50, 0)
    central.writeUInt16LE(20, 4)
    central.writeUInt16LE(20, 6)
    central.writeUInt16LE(8, 10)
    central.writeUInt32LE(crc32(data), 16)
    central.writeUInt32LE(packed.length, 20)
    central.writeUInt32LE(data.length, 24)
    central.writeUInt16LE(nameBytes.length, 28)
    central.writeUInt32LE(offset, 42)
    locals.push(local, nameBytes, packed)
    centrals.push(central, nameBytes)
    offset += local.length + nameBytes.length + packed.length
  }
  const dir = Buffer.concat(centrals)
  const end = Buffer.alloc(22)

  end.writeUInt32LE(0x06054b50, 0)
  end.writeUInt16LE(Object.keys(files).length, 8)
  end.writeUInt16LE(Object.keys(files).length, 10)
  end.writeUInt32LE(dir.length, 12)
  end.writeUInt32LE(offset, 16)

  return new Uint8Array(Buffer.concat([...locals, dir, end]))
}

const CONTENT_TYPES = '<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/></Types>'

const workbook = (extra = {}, { date1904 = false } = {}) =>
  zip({
    '[Content_Types].xml': CONTENT_TYPES,
    'xl/workbook.xml': `<workbook xmlns:r="r"><workbookPr${date1904 ? ' date1904="1"' : ''}/><sheets><sheet name="Hidden" sheetId="1" state="hidden" r:id="rId1"/><sheet name="People &amp; Sites" sheetId="2" r:id="rId2"/></sheets></workbook>`,
    'xl/_rels/workbook.xml.rels': '<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Target="/xl/worksheets/sheet2.xml"/></Relationships>',
    'xl/sharedStrings.xml': '<sst><si><t>First</t></si><si><t>Hired</t></si><si><r><t>Ann</t></r><r><t xml:space="preserve">e </t></r><rPh><t>X</t></rPh></si><si><t>R&amp;D</t></si></sst>',
    'xl/styles.xml': '<styleSheet><numFmts><numFmt numFmtId="164" formatCode="dd/mm/yyyy"/><numFmt numFmtId="165" formatCode="&quot;day&quot;0"/></numFmts><cellXfs><xf numFmtId="0"/><xf numFmtId="14"/><xf numFmtId="164"/><xf numFmtId="165"/></cellXfs></styleSheet>',
    'xl/worksheets/sheet1.xml': '<worksheet><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>hidden</t></is></c></row></sheetData></worksheet>',
    'xl/worksheets/sheet2.xml':
      '<worksheet><sheetData>' +
      '<row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c><c r="D1" t="inlineStr"><is><t>Score</t></is></c></row>' +
      '<row r="2"><c r="A2" t="s"><v>2</v></c><c r="B2" s="1"><v>46082</v></c><c r="C2" t="b"><v>1</v></c><c r="D2"><v>0.30000000000000004</v></c><c r="E2" t="str"><f>A2&amp;"x"</f><v>Annex</v></c></row>' +
      '<row r="4"><c r="A4" t="s"><v>3</v></c><c r="B4" s="2"><v>45658.75</v></c><c r="D4" s="3"><v>7</v></c><c r="F4" t="e"><v>#N/A</v></c></row>' +
      '<row r="5"><c r="A5"/></row>' +
      '</sheetData></worksheet>',
    ...extra
  }, { date1904 })

test('a workbook reads like a CSV: strings, numbers, booleans, formulas, dates and gaps', () => {
  const book = xlsx.readXlsx(workbook())

  assert.deepEqual(book.sheets, [{ name: 'Hidden', hidden: true }, { name: 'People & Sites', hidden: false }])
  assert.equal(book.sheetName, 'People & Sites', 'the first visible sheet')
  assert.deepEqual(book.rows, [
    ['First', 'Hired', '', 'Score'],
    ['Anne ', '2026-03-01', 'TRUE', '0.3', 'Annex'],
    [],
    ['R&D', '2025-01-01', '', '7', '', '']
  ])
  assert.deepEqual(xlsx.readXlsx(workbook(), { sheet: 'Hidden' }).rows, [['hidden']])
  assert.throws(() => xlsx.readXlsx(workbook(), { sheet: 'Nope' }), /no sheet named "Nope"/)
  assert.deepEqual(book.risks, { macros: false, embeddedObjects: false, activeX: false, externalLinks: false })
})

test('Excel serial dates, both date systems', () => {
  assert.equal(xlsx.excelSerialToIso(1), '1900-01-01')
  assert.equal(xlsx.excelSerialToIso(59), '1900-02-28')
  assert.equal(xlsx.excelSerialToIso(61), '1900-03-01')
  assert.equal(xlsx.excelSerialToIso(46082), '2026-03-01')
  assert.equal(xlsx.excelSerialToIso(0, true), '1904-01-01')
  assert.equal(xlsx.readXlsx(workbook({}, { date1904: true })).rows[1][1], '2030-03-02')
  assert.equal(xlsx.columnIndex('A1'), 0)
  assert.equal(xlsx.columnIndex('AA10'), 26)
})

test('unsafe or unreadable containers are refused', () => {
  assert.throws(() => xlsx.readXlsx(new Uint8Array([1, 2, 3, 4])), /isn't an Excel workbook/)
  assert.throws(() => xlsx.readXlsx(zip({ '../evil.txt': 'x' })), error => error.kind === 'unsafe' && /unsafe file path/.test(error.message))
  assert.throws(() => xlsx.readXlsx(zip({ 'a.txt': 'x' })), /isn't an Excel workbook/)
  const bomb = zip({ '[Content_Types].xml': CONTENT_TYPES, 'xl/big.xml': Buffer.alloc(5 * 1024 * 1024, 0x41) })

  assert.throws(() => xlsx.readXlsx(bomb), error => error.kind === 'unsafe' && /zip bomb/.test(error.message))
  assert.equal(xlsx.unsafeZipPath('xl/worksheets/sheet1.xml'), false)
  assert.equal(xlsx.unsafeZipPath('C:/x'), true)
  assert.equal(xlsx.unsafeZipPath('a\\b'), true)
})

test('format detection', () => {
  assert.deepEqual(scan.detectImportFormat(new TextEncoder().encode('a,b\n1,2'), 'people.csv'), { format: 'csv' })
  assert.deepEqual(scan.detectImportFormat(workbook(), 'people.xlsx'), { format: 'xlsx' })
  assert.match(scan.detectImportFormat(new Uint8Array([0xd0, 0xcf, 0x11, 0xe0, 0]), 'old.xls').problem, /\.xls/)
  assert.match(scan.detectImportFormat(workbook(), 'm.xlsm').problem, /Macro-enabled/)
  assert.match(scan.detectImportFormat(new TextEncoder().encode('a,b'), 'fake.xlsx').problem, /isn't an Excel workbook/)
  assert.match(scan.detectImportFormat(new Uint8Array(), 'e.csv').problem, /empty/)
})

test('built-in scan verdicts', () => {
  const text = value => new TextEncoder().encode(value)

  assert.deepEqual(scan.builtinScan(text('name\nAnn'), 'csv'), { verdict: 'clean', engine: 'forge-builtin-1', detail: null })
  assert.equal(scan.builtinScan(text(`name\n${EICAR}`), 'csv').verdict, 'infected')
  assert.equal(scan.builtinScan(new Uint8Array([0x4d, 0x5a, 0x90, 0]), 'csv').verdict, 'suspicious')
  assert.equal(scan.builtinScan(text('a\0b'), 'csv').detail, 'Binary content in a CSV file')
  assert.equal(scan.builtinScan(workbook(), 'xlsx').verdict, 'clean')
  assert.deepEqual(scan.builtinScan(workbook({ 'xl/vbaProject.bin': 'macro' }), 'xlsx'), { verdict: 'suspicious', engine: 'forge-builtin-1', detail: 'The workbook contains macros' })
  assert.match(scan.builtinScan(workbook({ 'xl/embeddings/oleObject1.bin': 'x', 'xl/externalLinks/externalLink1.xml': '<x/>' }), 'xlsx').detail, /embedded objects, links to other workbooks/)
  assert.deepEqual(scan.builtinScan(workbook({ 'xl/media/note.txt': EICAR }), 'xlsx'), { verdict: 'infected', engine: 'forge-builtin-1', detail: 'EICAR test signature in xl/media/note.txt' })
  assert.equal(scan.builtinScan(zip({ '../x': 'y' }), 'xlsx').verdict, 'suspicious')
})

test('clamd replies and config', () => {
  assert.deepEqual(scan.parseClamdReply('stream: OK\0'), { verdict: 'clean', engine: 'clamav', detail: null })
  assert.deepEqual(scan.parseClamdReply('stream: Win.Test.EICAR_HDB-1 FOUND\0'), { verdict: 'infected', engine: 'clamav', detail: 'Win.Test.EICAR_HDB-1' })
  assert.equal(scan.parseClamdReply('INSTREAM size limit exceeded. ERROR').verdict, 'failed')
  assert.equal(scan.clamdConfig({}), null)
  assert.deepEqual(scan.clamdConfig({ FORGE_CLAMAV_HOST: 'clam', FORGE_CLAMAV_PORT: 'x' }), { host: 'clam', port: 3310, timeoutMs: 30000 })
})

test('clamd INSTREAM over a socket, and fail closed when it is down', async () => {
  let received = Buffer.alloc(0)
  const server = net.createServer(socket => {
    socket.on('data', data => {
      received = Buffer.concat([received, data])
      // The stream ends with a zero-length chunk.
      if (received.length >= 14 && received.subarray(received.length - 4).equals(Buffer.alloc(4))) {
        socket.end(received.includes(Buffer.from('EICAR')) ? 'stream: Eicar-Signature FOUND\0' : 'stream: OK\0')
      }
    })
  })

  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  const config = { host: '127.0.0.1', port: server.address().port, timeoutMs: 5000 }

  try {
    const clean = await scan.scanImportFile(new TextEncoder().encode('name\nAnn'), 'csv', config)

    assert.deepEqual(clean, { verdict: 'clean', engine: 'forge-builtin-1+clamav', detail: null })
    assert.ok(received.subarray(0, 10).equals(Buffer.from('zINSTREAM\0')), 'clamd INSTREAM command')
    received = Buffer.alloc(0)
    const hit = await scan.clamdScan(new TextEncoder().encode('xx EICAR xx'), config)

    assert.deepEqual(hit, { verdict: 'infected', engine: 'clamav', detail: 'Eicar-Signature' })
  } finally {
    await new Promise(resolve => server.close(resolve))
  }
  const down = await scan.scanImportFile(new TextEncoder().encode('name\nAnn'), 'csv', { ...config, timeoutMs: 2000 })

  assert.equal(down.verdict, 'failed')
  assert.match(down.detail, /ClamAV unavailable/)
})
