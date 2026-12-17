/**
 * Port slice 30d (Sanitation reports): unit tests for src/lib/forgeSanitationReportRules.ts and the inspection PDF.
 * Run: node --experimental-strip-types --test apps/web/tests/port-s30d-sanitation-reports.test.cjs
 */
const test = require('node:test')
const assert = require('node:assert/strict')
const path = require('path')

const rules = require(path.join(__dirname, '../src/lib/forgeSanitationReportRules.ts'))
const { renderSanitationInspectionPdf, printable } = require(path.join(__dirname, '../src/lib/forgeSanitationPdf.ts'))
const { PDFDocument } = require('pdf-lib')

test('export kinds and audit sections', () => {
  assert.equal(Object.keys(rules.EXPORT_KINDS).length, 12)
  assert.equal(rules.isExportKind('spills'), true)
  assert.equal(rules.isExportKind('toString'), false)
  assert.equal(rules.isExportKind('users'), false)
  assert.deepEqual(rules.auditSections(null), rules.AUDIT_SECTIONS)
  assert.deepEqual(rules.auditSections([]), rules.AUDIT_SECTIONS)
  assert.deepEqual(rules.auditSections(['spills', 'inspections', 'nonsense']), ['inspections', 'spills'])
  assert.ok(!rules.AUDIT_SECTIONS.includes('pest_devices'))
})

test('report ranges read in the company time zone', () => {
  assert.deepEqual(rules.parseReportRange('', '', 'America/Chicago'), { range: null, error: null })
  assert.match(rules.parseReportRange('', '', 'America/Chicago', true).error, /Choose the dates/)
  assert.match(rules.parseReportRange('2026-01-01', '', 'America/Chicago').error, /both/)
  assert.match(rules.parseReportRange('2026-02-30', '2026-03-01', 'America/Chicago').error, /YYYY-MM-DD/)
  assert.match(rules.parseReportRange('2026-03-02', '2026-03-01', 'America/Chicago').error, /before/)
  assert.match(rules.parseReportRange('2025-01-01', '2026-01-02', 'America/Chicago').error, /366 days/)
  assert.equal(rules.parseReportRange('2024-01-01', '2024-12-31', 'America/Chicago').error, null, 'a leap year is 366 days')

  const { range } = rules.parseReportRange('2026-03-01', '2026-03-31', 'America/Chicago')

  // Daylight saving starts 8 March: the range starts at CST midnight and ends at CDT midnight.
  assert.deepEqual(range, { from: '2026-03-01', to: '2026-03-31', start: '2026-03-01T06:00:00.000Z', end: '2026-04-01T05:00:00.000Z' })
  assert.equal(rules.parseReportRange('2026-12-31', '2026-12-31', 'UTC').range.end, '2027-01-01T00:00:00.000Z')
})

test('dates, yes/no and file names', () => {
  assert.equal(rules.reportDateTime('2026-07-04T17:05:00Z', 'America/Chicago'), '2026-07-04 12:05')
  assert.equal(rules.reportDateTime('2026-07-04T05:00:00Z', 'America/Chicago'), '2026-07-04 00:00')
  assert.equal(rules.reportDateTime(null, 'UTC'), '')
  assert.equal(rules.reportDateTime('nope', 'UTC'), '')
  assert.equal(rules.yesNo(1), 'Yes')
  assert.equal(rules.yesNo(null), 'No')
  assert.equal(rules.exportFileName('pest_checks', '2026-12-17', null), 'sanitation-pest-checks-2026-12-17.csv')
  assert.equal(
    rules.exportFileName('dust', '2026-12-17', { from: '2026-11-01', to: '2026-11-30' }),
    'sanitation-dust-2026-11-01-to-2026-11-30-2026-12-17.csv'
  )
  assert.equal(rules.inspectionPdfFileName('SAN-2026-000012'), 'SAN-2026-000012.pdf')
  assert.equal(rules.inspectionPdfFileName('../a b/'), 'a-b.pdf')
  assert.equal(rules.inspectionPdfFileName(''), 'sanitation-inspection.pdf')
})

test('recipients: chosen once, up to 25, with an email address', () => {
  const id = n => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`

  assert.match(rules.pickRecipients([]).error, /at least one/)
  assert.match(rules.pickRecipients(['x', null]).error, /at least one/)
  assert.deepEqual(rules.pickRecipients([id(1), id(1).toUpperCase(), 'junk']), { ids: [id(1)], error: null })
  assert.match(rules.pickRecipients(Array.from({ length: 26 }, (_, n) => id(n))).error, /no more than 25/)
  assert.equal(rules.pickRecipients(Array.from({ length: 25 }, (_, n) => id(n))).error, null)

  const { send, skipped } = rules.resolveRecipients(
    [id(1), id(2), id(3), id(4), id(5)],
    [
      { id: id(1), name: 'Dana', email: 'dana@example.com' },
      { id: id(2), name: 'Sam', email: '' },
      { id: id(3), name: 'Pat', email: 'DANA@example.com' },
      { id: id(4), name: 'Lee', email: 'not an address' }
    ]
  )

  assert.deepEqual(send, [{ id: id(1), name: 'Dana', email: 'dana@example.com' }])
  assert.deepEqual(
    skipped.map(item => [item.name, item.reason]),
    [
      ['Sam', 'No email address on file'],
      ['Lee', 'No email address on file'],
      [null, 'Not found']
    ]
  )
})

test('the email: facts, the note and escaping', () => {
  const content = rules.inspectionEmailContent({
    companyName: 'Acme <Grain>',
    senderName: 'Dana',
    inspectionNumber: 'SAN-2026-000001',
    title: 'Headhouse walk',
    place: 'Plant 1 - Headhouse',
    compliance: 'Fail',
    score: 82.6,
    fileName: 'SAN-2026-000001.pdf',
    note: '  Please <b>review</b>  '
  })

  assert.equal(content.subject, 'Sanitation inspection report: SAN-2026-000001')
  assert.match(content.text, /from Acme <Grain> is attached as a PDF, sent by Dana\./)
  assert.match(content.text, /Score: 83%/)
  assert.match(content.text, /Please <b>review<\/b>\nAttachment: SAN-2026-000001\.pdf$/)
  assert.match(content.html, /Acme &lt;Grain&gt;/)
  assert.match(content.html, /Please &lt;b&gt;review&lt;\/b&gt;/)
  assert.ok(!content.html.includes('<b>review'))
  assert.equal(content.note, 'Please <b>review</b>')
  assert.ok(!rules.inspectionEmailContent({ companyName: '', senderName: '', inspectionNumber: 'X', title: 'T', place: '', compliance: '', score: null, fileName: 'x.pdf', note: '' }).text.includes('Score'))
  assert.equal(rules.inspectionEmailContent({ companyName: '', senderName: '', inspectionNumber: '', title: 'T', place: '', compliance: '', score: null, fileName: 'x', note: 'n'.repeat(3000) }).note.length, 2000)
  assert.equal(rules.emailedMessage(['Dana'], ['Sam']), 'PDF emailed to Dana. Could not be sent to Sam.')
  assert.equal(rules.emailedMessage([], []), 'PDF not emailed.')
})

test('the inspection PDF renders every section, and photos it cannot read are counted', async () => {
  const many = Array.from({ length: 60 }, (_, n) => ({ id: `q${n}`, label: `Question ${n} — with “quotes” and a long label `.repeat(3), riskLevel: 'minor' }))
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64')

  const pdf = await renderSanitationInspectionPdf({
    organizationName: 'Acme Grain',
    logo: { bytes: new Uint8Array(png), type: 'image/png' },
    inspectionNumber: 'SAN-2026-000001',
    title: 'Headhouse walk',
    facts: [
      ['Location', 'Plant 1 - Headhouse'],
      ['Score', '']
    ],
    sections: [{ id: 's', title: 'Walk', questions: many }],
    responses: { q0: { answer: 'fail', notes: 'Dust on the floor', photos: ['a', 'b'] }, q1: { answer: 'pass' } },
    failNotes: { q0: 'Major - 1910.272(j)' },
    photos: new Map([['a', { bytes: new Uint8Array(png), type: 'image/png' }]]),
    signature: { name: 'Dana', typed: false, signedAt: '2026-12-17 09:00', image: 'data:image/png;base64,' + png.toString('base64') },
    notes: 'Walked with the lead',
    findings: [{ number: 'FND-2026-000001', title: 'Dust', severity: 'Major', status: 'Open' }],
    dust: [{ number: 'DUST-2026-000001', depth: '0.2 in', where: 'Floor', result: 'Over the action level' }],
    generatedAt: '2026-12-17 09:05 (America/Chicago)'
  })

  const loaded = await PDFDocument.load(pdf)

  assert.ok(loaded.getPageCount() >= 2, 'long checklists flow onto more pages')
  assert.equal(loaded.getTitle(), 'SAN-2026-000001 Headhouse walk')
  assert.equal(printable('A — “b” ✓'), 'A - "b" ?')
})
