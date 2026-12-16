/**
 * Unit tests for emailing a medical refusal acknowledgment: the address and message rules
 * (src/lib/forgeMedicalRefusalEmailRules.ts) and the PDF attachment (src/lib/forgeMedicalRefusalPdf.ts).
 * Run: node --experimental-strip-types --test apps/web/tests/incident-medical-refusal-email.test.cjs
 */
const test = require('node:test')
const assert = require('node:assert/strict')
const path = require('path')

const email = require(path.join(__dirname, '../src/lib/forgeMedicalRefusalEmailRules.ts'))
const { renderMedicalRefusalPdf } = require(path.join(__dirname, '../src/lib/forgeMedicalRefusalPdf.ts'))
const rules = require(path.join(__dirname, '../src/lib/forgeMedicalRefusalRules.ts'))
const { PDFDocument, PDFName } = require('pdf-lib')

// Small drawn signatures (a wavy line), as 2.0's pad (PNG) and 1.0's pad (JPEG) save them.
const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAGAAAAAcCAIAAAARGi3VAAAACXBIWXMAAAPoAAAD6AG1e1JrAAAAzElEQVR4nO2YQQ6AIAwE+4j9/1fx4EUTpUp3pZLO1YQOYyKqtaKL9S8XFcihAjlUoKmBcEY6S+Rg32gdEU0UOdjHZjuKoSIHfiDcSwz4TXcgB8KD2epGXAdmIDyeqmtEd6AFwss9KxopHDiBMLRbbiORAyEQAvtkNdI5RAMhvMPkK4QCIf39j68zHgh/eILEVzsFWu8MeosfaLG3mAH8QCu9B8extb+k4lw8pOHR9GRw6J1iGcyQwME55jFPK49D/ZN2qEAOFcihArU+G60Hix1Of0LKAAAAAElFTkSuQmCC'
const JPEG = '/9j/2wBDAA4KCw0LCQ4NDA0QDw4RFiQXFhQUFiwgIRokNC43NjMuMjI6QVNGOj1OPjIySGJJTlZYXV5dOEVmbWVabFNbXVn/2wBDAQ8QEBYTFioXFypZOzI7WVlZWVlZWVlZWVlZWVlZWVlZWVlZWVlZWVlZWVlZWVlZWVlZWVlZWVlZWVlZWVlZWVn/wAARCAAcAGADASIAAhEBAxEB/8QAGgABAAMBAQEAAAAAAAAAAAAAAAIEBgUDB//EADUQAAEDAwIDAwoGAwAAAAAAAAECAwQABRESITFBUQYycRMUFiRCUmGRwfAVIiNDU2KBsdH/xAAUAQEAAAAAAAAAAAAAAAAAAAAA/8QAFBEBAAAAAAAAAAAAAAAAAAAAAP/aAAwDAQACEQMRAD8A+k0pSgVzrzeoNkjB6c9o1ZCEJGVLIGcAfU7bjJ3qN8vLFmipW4lT0h06GI6N1vL6D5jJ+pANCzWJxUk3a+huRc3MFKCAURUg5CUDqOvyPEkI2ntraLrKTGQp6O8shLaX0gayc7AgkfPGcjGa0lULtaIV4iqYmspWMEJXga2843SeXAeON81yLVc5Vrnost9c1uK2hzT3ZKfdV0Xw8fHBUGmpSlArKzu31liSSygvytOxWwgFOckYySM+IyN+NRmS3+1Upy3Wx1TVpaOmXMR+71bbP+z9MBWjgwYtujCPCYbYaHsoGMnAGT1Ow3O9BG3XGJdIokwX0vMklOoAjBHIg7j/AD8Kt1l7jaH7NKN27PMpBAAlQEDCH0DmkDgofD/oV27Vc4t3gIlw3NbatiD3kK5pUOR++FBS7QfijHm8+1/rebavLQ/50HGcf2GNvE8eB43p+yv1ePaZ7txGxjaRsod4ZGTtg+zy5Vs6UGfsdmfTKVd7ypL11dGEpG6IyPcR89z49SToKUoFUrrbIt3gLiTG9batwR3kK5KSeR++FXaUGM9IZ3Zj1O/Rn5bCNmZ7Iz5UeyFA7asA53ztz7xefzu2Xq0Nh+32dW70pey308ChHIbgg4J4b+6dnSg8IcRiDFbjRWktMNDSlCeX31r3pSgVSiWyLDny5cdvybkvSXQO6VJz+bHU6t+vjnN2lB//2Q=='

const refusal = overrides => ({
  ...rules.emptyMedicalRefusal(),
  confirmations: Object.fromEntries(rules.MEDICAL_REFUSAL_CONFIRMATION_OPTIONS.map(option => [option.id, true])),
  servicesOffered: ['clinic', 'other'],
  servicesOther: 'Telehealth call',
  employeeDecision: 'decline-all',
  patientStatement: 'I bumped my knee and it feels fine.\nI will tell my supervisor if it gets worse.',
  employeeStatementAck: true,
  employeeSignature: 'data:image/png;base64,' + PNG,
  employeeSignedAt: '2026-12-15T09:30',
  witnessName: 'Pat Lee',
  witnessTitle: 'Supervisor',
  witnessSignature: 'data:image/jpeg;base64,' + JPEG,
  witnessSignedAt: '2026-12-15T09:35',
  additionalComments: 'Walked normally afterwards.',
  ...overrides
})

test('recipients: typed once each, lower-cased, checked and limited', () => {
  assert.deepEqual(email.parseMedicalRefusalRecipients(' Nurse@Clinic.example; hr@example.com,nurse@clinic.example '), {
    valid: ['nurse@clinic.example', 'hr@example.com'],
    invalid: []
  })
  assert.equal(email.medicalRefusalRecipientsError(email.parseMedicalRefusalRecipients('')), 'Enter an email address.')
  assert.match(email.medicalRefusalRecipientsError(email.parseMedicalRefusalRecipients('ok@example.com, not-an-address')), /Not a valid email address: not-an-address/)
  assert.match(
    email.medicalRefusalRecipientsError(email.parseMedicalRefusalRecipients(['a', 'b', 'c', 'd', 'e', 'f'].map(name => `${name}@example.com`).join(','))),
    /5 addresses or fewer/
  )
  assert.equal(email.medicalRefusalRecipientsError(email.parseMedicalRefusalRecipients('a@example.com')), null)
})

test('message: the note first, no medical details, a safe file name', () => {
  const content = email.medicalRefusalEmailContent({ organizationName: 'Acme Mill', incidentNumber: 'INC-2026-000012', senderName: 'sam@acme.example', note: '  For the claim file.  ' })

  assert.equal(content.subject, 'Acme Mill: Medical refusal acknowledgment for incident INC-2026-000012')
  assert.equal(content.note, 'For the claim file.')
  assert.match(content.text, /^For the claim file\.\n\nsam@acme\.example sent you the signed .* incident INC-2026-000012\. It is attached as a PDF\.\n\nThis attachment is a confidential/)
  assert.equal(email.medicalRefusalFileName('INC-2026-000012'), 'INC-2026-000012 Medical Refusal Acknowledgment.pdf')
  assert.equal(email.medicalRefusalFileName('../x y'), 'x-y Medical Refusal Acknowledgment.pdf')
  assert.equal(email.medicalRefusalEmailContent({ organizationName: 'A', incidentNumber: 'I', senderName: '', note: 'x'.repeat(5000) }).note.length, email.MEDICAL_REFUSAL_EMAIL_NOTE_MAX)
})

const imageCount = async bytes => {
  const document = await PDFDocument.load(bytes)

  return document.context.enumerateIndirectObjects().filter(([, object]) => object.dict?.get(PDFName.of('Subtype')) === PDFName.of('Image')).length
}

const pdfText = async bytes => {
  const { extractText, getDocumentProxy } = await import('unpdf')
  const { text } = await extractText(await getDocumentProxy(new Uint8Array(bytes)), { mergePages: true })

  return text.replace(/\s+/g, ' ')
}

test('PDF: the whole form, both signatures (PNG from 2.0, JPEG copied from 1.0), letter size', async () => {
  const bytes = await renderMedicalRefusalPdf({
    organizationName: 'Acme Mill',
    incidentNumber: 'INC-2026-000012',
    summary: 'Knee bumped on a pallet',
    occurred: '12/15/2026, 9:00:00 AM',
    location: 'Mill · Milling',
    refusal: refusal(),
    generatedOn: 'December 15, 2026'
  })
  const document = await PDFDocument.load(bytes)
  const [width, height] = [document.getPage(0).getWidth(), document.getPage(0).getHeight()]

  assert.deepEqual([width, height], [612, 792])
  assert.ok(document.getPageCount() >= 1 && document.getPageCount() <= 3, `pages: ${document.getPageCount()}`)
  assert.equal(document.getTitle(), 'INC-2026-000012 Medical Evaluation / Treatment Refusal Acknowledgment')

  const text = await pdfText(bytes)

  for (const expected of [
    'Medical Evaluation / Treatment Refusal Acknowledgment',
    'INC-2026-000012 · Knee bumped on a pallet',
    'I am making this decision voluntarily and without coercion.',
    'Other: Telehealth call',
    'I decline all medical evaluation and treatment offered at this time.',
    'I accepted limited first aid but decline additional medical evaluation or treatment.',
    'I decline ambulance transportation and intend to seek medical evaluation by another means.',
    rules.MEDICAL_REFUSAL_PATIENT_STATEMENT_PROMPT,
    'I bumped my knee and it feels fine.',
    'Date / time: 12/15/2026 9:30 AM',
    'Name: Pat Lee',
    'Title: Supervisor',
    'Walked normally afterwards.',
    'Emergency Notice:'
  ]) {
    assert.ok(text.includes(expected), `missing "${expected}"`)
  }

  assert.equal(await imageCount(bytes), 2, 'both signatures are drawn')
})

test('PDF: no statement, no signatures and text outside the PDF fonts still render', async () => {
  const bytes = await renderMedicalRefusalPdf({
    organizationName: 'Ünïcode “Co” 🙂',
    incidentNumber: 'INC-1',
    summary: 'A'.repeat(600),
    occurred: '',
    location: '',
    refusal: refusal({ patientStatement: '', employeeSignature: '', witnessSignature: 'data:image/png;base64,' + 'A'.repeat(400), additionalComments: '' }),
    generatedOn: 'today'
  })
  const text = await pdfText(bytes)

  assert.ok(text.includes('The employee did not write a statement.'))
  assert.ok(text.includes('Additional comments / observations'.toUpperCase()) && text.includes('None.'), 'the comments section prints even when empty')
  assert.equal(await imageCount(bytes), 0, 'an unreadable signature is left blank, not an error')
})

test('PDF: the company logo is drawn at the top; an unreadable logo is left out', async () => {
  const input = {
    organizationName: 'Acme Mill',
    incidentNumber: 'INC-2026-000012',
    summary: 'Knee bumped on a pallet',
    occurred: '12/15/2026, 9:00:00 AM',
    location: 'Mill',
    refusal: refusal({ employeeDecision: 'other', employeeDecisionOther: 'Will see my own doctor' }),
    generatedOn: 'December 15, 2026'
  }
  const withLogo = await renderMedicalRefusalPdf({ ...input, logo: { bytes: new Uint8Array(Buffer.from(PNG, 'base64')), type: 'image/png' } })

  assert.equal(await imageCount(withLogo), 3, 'the logo and both signatures')
  assert.ok((await pdfText(withLogo)).includes('Other: Will see my own doctor'))

  const broken = await renderMedicalRefusalPdf({ ...input, logo: { bytes: new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3, 4]), type: 'image/png' } })

  assert.equal(await imageCount(broken), 2)
})
