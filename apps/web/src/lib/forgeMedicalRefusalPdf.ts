import { PDFDocument, StandardFonts, rgb } from 'pdf-lib'
import type { PDFFont, PDFImage, PDFPage } from 'pdf-lib'

import {
  MEDICAL_REFUSAL_CONFIRMATION_OPTIONS,
  MEDICAL_REFUSAL_DECISION_OPTIONS,
  MEDICAL_REFUSAL_EMERGENCY_NOTICE,
  MEDICAL_REFUSAL_EMPLOYEE_STATEMENT,
  MEDICAL_REFUSAL_INTRO,
  MEDICAL_REFUSAL_PATIENT_STATEMENT_PROMPT,
  MEDICAL_REFUSAL_TITLE,
  MEDICAL_REFUSAL_WITNESS_STATEMENT,
  MEDICAL_SERVICES_OFFERED_OPTIONS,
  formatMedicalRefusalDateTime,
  isMedicalRefusalSignature
} from './forgeMedicalRefusalRules.ts'
import type { MedicalRefusal } from './forgeMedicalRefusalRules.ts'
import type { CompanyLogo } from './forgeCompanyLogoRules.ts'

/**
 * The completed Medical Evaluation / Treatment Refusal Acknowledgment as a letter-size PDF: the same sections, wording
 * and signatures as the print page (incidents/[id]/medical-refusal/print), for emailing as an attachment.
 */

const PAGE_WIDTH = 612
const PAGE_HEIGHT = 792
const MARGIN = 50
const CONTENT_WIDTH = PAGE_WIDTH - MARGIN * 2
const SIZE = 9.5
const LINE = 12.5
const INK = rgb(0.07, 0.09, 0.15)
const MUTED = rgb(0.42, 0.45, 0.5)

// The standard PDF fonts only cover WinAnsi; anything else would throw, so it is replaced.
const printable = (value: string) =>
  value.replace(/[‘’]/g, "'").replace(/[“”]/g, '"').replace(/[–—]/g, '-').replace(/[^\x20-\x7E\xA0-\xFF\n]/g, '?')

const wrap = (text: string, font: PDFFont, size: number, width: number) => {
  const lines: string[] = []

  for (const paragraph of printable(text).split('\n')) {
    let line = ''

    for (const word of paragraph.split(/\s+/).filter(Boolean)) {
      const next = line ? `${line} ${word}` : word

      if (font.widthOfTextAtSize(next, size) <= width) {
        line = next
        continue
      }

      if (line) lines.push(line)
      line = word

      // A single word wider than the line (a long address) is broken by character.
      while (font.widthOfTextAtSize(line, size) > width) {
        let cut = line.length - 1

        while (cut > 1 && font.widthOfTextAtSize(line.slice(0, cut), size) > width) cut -= 1
        lines.push(line.slice(0, cut))
        line = line.slice(cut)
      }
    }

    lines.push(line)
  }

  return lines
}

const decodeSignature = (value: string) => {
  if (!isMedicalRefusalSignature(value)) return null
  const [header, data] = value.split(',')

  // A copy, not a pooled Buffer: pdf-lib's JPEG reader ignores a view's byteOffset.
  return { bytes: new Uint8Array(Buffer.from(data, 'base64')), jpeg: header.includes('image/jpeg') }
}

export type MedicalRefusalPdfInput = {
  organizationName: string
  incidentNumber: string
  summary: string
  occurred: string
  location: string
  refusal: MedicalRefusal
  generatedOn: string

  /** The company logo (Company Settings), printed at the top left. */
  logo?: CompanyLogo | null
}

export const renderMedicalRefusalPdf = async (input: MedicalRefusalPdfInput): Promise<Uint8Array> => {
  const document = await PDFDocument.create()
  const regular = await document.embedFont(StandardFonts.Helvetica)
  const bold = await document.embedFont(StandardFonts.HelveticaBold)
  const { refusal } = input

  document.setTitle(`${input.incidentNumber} ${MEDICAL_REFUSAL_TITLE}`)
  document.setProducer('Forge')
  document.setCreator('Forge')

  let page: PDFPage = document.addPage([PAGE_WIDTH, PAGE_HEIGHT])
  let y = PAGE_HEIGHT - MARGIN

  const footer = (target: PDFPage, number: number) => {
    target.drawText(printable(`${input.organizationName} · ${input.incidentNumber}`), { x: MARGIN, y: MARGIN - 24, size: 7.5, font: regular, color: MUTED })

    const right = printable(`Generated ${input.generatedOn} · Page ${number}`)

    target.drawText(right, { x: PAGE_WIDTH - MARGIN - regular.widthOfTextAtSize(right, 7.5), y: MARGIN - 24, size: 7.5, font: regular, color: MUTED })
  }

  const ensure = (height: number) => {
    if (y - height >= MARGIN) return
    page = document.addPage([PAGE_WIDTH, PAGE_HEIGHT])
    y = PAGE_HEIGHT - MARGIN
  }

  const paragraph = (text: string, { font = regular, size = SIZE, indent = 0, gap = 6 } = {}) => {
    const lines = wrap(text, font, size, CONTENT_WIDTH - indent)

    for (const line of lines) {
      ensure(LINE)
      page.drawText(line, { x: MARGIN + indent, y: y - size, size, font, color: INK })
      y -= LINE
    }

    y -= gap
  }

  /** `keep`: room the whole section needs, so a statement and its signature start on the same page. */
  const heading = (text: string, keep = LINE * 3) => {
    ensure(keep)
    y -= 4
    page.drawText(printable(text.toUpperCase()), { x: MARGIN, y: y - 10, size: 10, font: bold, color: INK })
    y -= 14
    page.drawLine({ start: { x: MARGIN, y }, end: { x: PAGE_WIDTH - MARGIN, y }, thickness: 0.6, color: MUTED })
    y -= 8
  }

  const checkbox = (checked: boolean, label: string) => {
    const lines = wrap(label, regular, SIZE, CONTENT_WIDTH - 18)

    ensure(lines.length * LINE)
    page.drawRectangle({ x: MARGIN, y: y - 10, width: 9, height: 9, borderColor: INK, borderWidth: 0.8 })

    if (checked) {
      page.drawLine({ start: { x: MARGIN + 1.8, y: y - 5.5 }, end: { x: MARGIN + 3.8, y: y - 8.2 }, thickness: 1.2, color: INK })
      page.drawLine({ start: { x: MARGIN + 3.8, y: y - 8.2 }, end: { x: MARGIN + 7.6, y: y - 2.4 }, thickness: 1.2, color: INK })
    }

    for (const line of lines) {
      page.drawText(line, { x: MARGIN + 18, y: y - SIZE, size: SIZE, font: regular, color: INK })
      y -= LINE
    }

    y -= 2
  }

  const signature = async (label: string, value: string, signedAt: string) => {
    const height = 60

    ensure(height + LINE * 2)
    const decoded = decodeSignature(value)
    let image: PDFImage | null = null

    try {
      image = decoded ? (decoded.jpeg ? await document.embedJpg(decoded.bytes) : await document.embedPng(decoded.bytes)) : null
    } catch {
      image = null
    }

    if (image) {
      const scale = Math.min(240 / image.width, height / image.height, 1)

      page.drawImage(image, { x: MARGIN, y: y - height, width: image.width * scale, height: image.height * scale })
    }

    y -= height + 2
    page.drawLine({ start: { x: MARGIN, y }, end: { x: PAGE_WIDTH - MARGIN, y }, thickness: 0.6, color: INK })
    y -= 11
    page.drawText(printable(label), { x: MARGIN, y, size: 8, font: regular, color: INK })

    const date = printable(`Date / time: ${signedAt ? formatMedicalRefusalDateTime(signedAt) : '__________'}`)

    page.drawText(date, { x: PAGE_WIDTH - MARGIN - regular.widthOfTextAtSize(date, 8), y, size: 8, font: regular, color: INK })
    y -= LINE
  }

  // Header: the logo (when the company has one and it can be read), then the company name and the title.
  let logo: PDFImage | null = null

  try {
    logo = input.logo ? (input.logo.type === 'image/jpeg' ? await document.embedJpg(input.logo.bytes) : await document.embedPng(input.logo.bytes)) : null
  } catch {
    logo = null
  }

  if (logo) {
    const scale = Math.min(160 / logo.width, 48 / logo.height, 1)
    const height = logo.height * scale

    page.drawImage(logo, { x: MARGIN, y: y - height, width: logo.width * scale, height })
    y -= height + 8
  }

  page.drawText(printable(input.organizationName), { x: MARGIN, y: y - 11, size: 11, font: bold, color: INK })
  y -= 18

  for (const line of wrap(MEDICAL_REFUSAL_TITLE, bold, 14, CONTENT_WIDTH)) {
    page.drawText(line, { x: MARGIN, y: y - 14, size: 14, font: bold, color: INK })
    y -= 18
  }

  page.drawLine({ start: { x: MARGIN, y }, end: { x: PAGE_WIDTH - MARGIN, y }, thickness: 1.4, color: INK })
  y -= 12

  for (const [label, value] of [
    ['Incident', `${input.incidentNumber} · ${input.summary}`],
    ['Occurred', input.occurred],
    ['Location', input.location || '-']
  ]) {
    const lines = wrap(value, regular, SIZE, CONTENT_WIDTH - 80)

    page.drawText(label, { x: MARGIN, y: y - SIZE, size: SIZE, font: bold, color: INK })

    for (const line of lines) {
      page.drawText(line, { x: MARGIN + 80, y: y - SIZE, size: SIZE, font: regular, color: INK })
      y -= LINE
    }
  }

  y -= 8

  for (const text of MEDICAL_REFUSAL_INTRO) paragraph(text)

  heading('By signing below, I confirm that')
  for (const option of MEDICAL_REFUSAL_CONFIRMATION_OPTIONS) checkbox(refusal.confirmations[option.id], option.label)

  heading('Medical services offered')

  for (const option of MEDICAL_SERVICES_OFFERED_OPTIONS) {
    checkbox(
      refusal.servicesOffered.includes(option.id),
      option.id === 'other' && refusal.servicesOther ? `${option.label}: ${refusal.servicesOther}` : option.label
    )
  }

  heading('Employee decision')

  for (const option of MEDICAL_REFUSAL_DECISION_OPTIONS) {
    checkbox(
      refusal.employeeDecision === option.id,
      option.id === 'other' && refusal.employeeDecisionOther ? `${option.label}: ${refusal.employeeDecisionOther}` : option.label
    )
  }

  heading('Patient statement')
  paragraph(MEDICAL_REFUSAL_PATIENT_STATEMENT_PROMPT, { gap: 4 })
  paragraph(refusal.patientStatement || 'The employee did not write a statement.')

  heading('Employee statement', 190)
  paragraph(MEDICAL_REFUSAL_EMPLOYEE_STATEMENT)
  checkbox(refusal.employeeStatementAck, 'Employee acknowledges and agrees with the statement above.')
  y -= 4
  await signature('Employee signature', refusal.employeeSignature, refusal.employeeSignedAt)

  heading('Company representative / witness', 190)
  paragraph(MEDICAL_REFUSAL_WITNESS_STATEMENT)
  paragraph(`Name: ${refusal.witnessName || '-'}`, { gap: 0 })
  if (refusal.witnessTitle) paragraph(`Title: ${refusal.witnessTitle}`, { gap: 0 })
  y -= 6
  await signature('Representative / witness signature', refusal.witnessSignature, refusal.witnessSignedAt)

  heading('Additional comments / observations')
  paragraph(refusal.additionalComments || 'None.')

  const notice = wrap(MEDICAL_REFUSAL_EMERGENCY_NOTICE, bold, SIZE, CONTENT_WIDTH - 16)

  ensure(notice.length * LINE + 16)
  y -= 4
  page.drawRectangle({ x: MARGIN, y: y - notice.length * LINE - 10, width: CONTENT_WIDTH, height: notice.length * LINE + 10, borderColor: MUTED, borderWidth: 0.8 })
  y -= 5

  for (const line of notice) {
    page.drawText(line, { x: MARGIN + 8, y: y - SIZE, size: SIZE, font: bold, color: INK })
    y -= LINE
  }

  document.getPages().forEach((item, index) => footer(item, index + 1))

  return document.save()
}
