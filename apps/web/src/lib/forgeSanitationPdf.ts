import { PDFDocument, StandardFonts, rgb } from 'pdf-lib'
import type { PDFFont, PDFImage, PDFPage } from 'pdf-lib'

import type { CompanyLogo } from './forgeCompanyLogoRules.ts'
import type { Section } from './forgeSanitationRules.ts'

/**
 * Port slice 30d: a completed sanitation inspection as a letter-size PDF, for emailing (1.0's
 * buildSanitationInspectionPdf): the company logo and name, the inspection's facts, every checklist answer with its
 * notes and photos, the signature, the findings and the dust measurements. Text is passed in already worded and
 * dated (in the company's time zone).
 */

const PAGE_WIDTH = 612
const PAGE_HEIGHT = 792
const MARGIN = 48
const CONTENT_WIDTH = PAGE_WIDTH - MARGIN * 2
const SIZE = 9.5
const LINE = 12.5
const INK = rgb(0.07, 0.09, 0.15)
const MUTED = rgb(0.42, 0.45, 0.5)
const RED = rgb(0.75, 0.1, 0.1)
const PHOTO_WIDTH = 160
const PHOTO_HEIGHT = 120

// The standard PDF fonts only cover WinAnsi; anything else would throw, so it is replaced.
export const printable = (value: string) =>
  String(value ?? '')
    .replace(/[‘’]/g, "'")
    .replace(/[“”]/g, '"')
    .replace(/[–—]/g, '-')
    .replace(/[·•]/g, '-')
    .replace(/[^\x20-\x7E\xA0-\xFF\n]/g, '?')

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

      // A single word wider than the line is broken by character.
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

export type PdfPhoto = { bytes: Uint8Array; type: 'image/png' | 'image/jpeg' }

export type SanitationInspectionPdfInput = {
  organizationName: string
  logo?: CompanyLogo | null
  inspectionNumber: string
  title: string

  /** Label/value pairs under the title (location, checklist, inspector, dates, result, score...). */
  facts: [string, string][]
  sections: Section[]
  responses: Record<string, { answer?: string; notes?: string; photos?: string[] }>

  /** Severity wording for a failed question, by question id. */
  failNotes: Record<string, string>

  /** Photos that could be read, by storage path; others are listed as not included. */
  photos: Map<string, PdfPhoto>
  signature: { name: string; typed: boolean; signedAt: string; image: string | null } | null
  notes: string | null
  findings: { number: string; title: string; severity: string; status: string }[]
  dust: { number: string; depth: string; where: string; result: string }[]
  generatedAt: string
}

const ANSWER_LABELS: Record<string, string> = { pass: 'Pass', fail: 'Fail', na: 'N/A' }

const decodeDataUrl = (value: string | null) => {
  const match = /^data:(image\/(?:png|jpeg));base64,([A-Za-z0-9+/=]+)$/.exec(value || '')

  // A copy, not a pooled Buffer: pdf-lib's JPEG reader ignores a view's byteOffset.
  return match ? { bytes: new Uint8Array(Buffer.from(match[2], 'base64')), jpeg: match[1] === 'image/jpeg' } : null
}

export const renderSanitationInspectionPdf = async (input: SanitationInspectionPdfInput): Promise<Uint8Array> => {
  const document = await PDFDocument.create()
  const regular = await document.embedFont(StandardFonts.Helvetica)
  const bold = await document.embedFont(StandardFonts.HelveticaBold)

  document.setTitle(printable(`${input.inspectionNumber} ${input.title}`))
  document.setAuthor(printable(input.organizationName || 'Forge'))
  document.setProducer('Forge')
  document.setCreator('Forge')

  let page: PDFPage = document.addPage([PAGE_WIDTH, PAGE_HEIGHT])
  let y = PAGE_HEIGHT - MARGIN

  const ensure = (height: number) => {
    if (y - height >= MARGIN) return
    page = document.addPage([PAGE_WIDTH, PAGE_HEIGHT])
    y = PAGE_HEIGHT - MARGIN
  }

  const text = (value: string, { font = regular, size = SIZE, indent = 0, color = INK, gap = 0 } = {}) => {
    for (const line of wrap(value, font, size, CONTENT_WIDTH - indent)) {
      ensure(LINE)
      page.drawText(line, { x: MARGIN + indent, y: y - size, size, font, color })
      y -= LINE
    }

    y -= gap
  }

  const heading = (value: string) => {
    ensure(LINE * 4)
    y -= 6
    page.drawText(printable(value.toUpperCase()), { x: MARGIN, y: y - 10, size: 10, font: bold, color: INK })
    y -= 14
    page.drawLine({ start: { x: MARGIN, y }, end: { x: PAGE_WIDTH - MARGIN, y }, thickness: 0.6, color: MUTED })
    y -= 8
  }

  const embed = async (bytes: Uint8Array, jpeg: boolean): Promise<PDFImage | null> => {
    try {
      return jpeg ? await document.embedJpg(bytes) : await document.embedPng(bytes)
    } catch {
      return null
    }
  }

  // Header: the logo, the company name, the title and the facts.
  const logo = input.logo ? await embed(input.logo.bytes, input.logo.type === 'image/jpeg') : null

  if (logo) {
    const scale = Math.min(160 / logo.width, 48 / logo.height, 1)
    const height = logo.height * scale

    page.drawImage(logo, { x: MARGIN, y: y - height, width: logo.width * scale, height })
    y -= height + 8
  }

  page.drawText(printable(input.organizationName || 'Forge'), { x: MARGIN, y: y - 11, size: 11, font: bold, color: INK })
  y -= 18
  text('Sanitation inspection report', { font: bold, size: 14 })
  y -= 4
  text(`${input.inspectionNumber}: ${input.title}`, { font: bold, size: 11, gap: 2 })
  page.drawLine({ start: { x: MARGIN, y }, end: { x: PAGE_WIDTH - MARGIN, y }, thickness: 1.4, color: INK })
  y -= 10

  for (const [label, value] of input.facts.filter(([, value]) => value)) {
    const lines = wrap(value, regular, SIZE, CONTENT_WIDTH - 100)

    ensure(lines.length * LINE)
    page.drawText(printable(label), { x: MARGIN, y: y - SIZE, size: SIZE, font: bold, color: INK })

    for (const line of lines) {
      page.drawText(line, { x: MARGIN + 100, y: y - SIZE, size: SIZE, font: regular, color: INK })
      y -= LINE
    }
  }

  // The checklist, section by section.
  const missing: string[] = []

  for (const section of input.sections) {
    heading(section.title)

    for (const question of section.questions) {
      const response = input.responses[question.id] || {}
      const answer = ANSWER_LABELS[response.answer || ''] || 'Not answered'
      const failed = response.answer === 'fail'
      const labelLines = wrap(question.label, regular, SIZE, CONTENT_WIDTH - 90)

      ensure(labelLines.length * LINE + 4)
      page.drawText(printable(answer), {
        x: PAGE_WIDTH - MARGIN - bold.widthOfTextAtSize(printable(answer), SIZE),
        y: y - SIZE,
        size: SIZE,
        font: bold,
        color: failed ? RED : INK
      })

      for (const line of labelLines) {
        page.drawText(line, { x: MARGIN, y: y - SIZE, size: SIZE, font: regular, color: INK })
        y -= LINE
      }

      if (failed && input.failNotes[question.id]) text(input.failNotes[question.id], { indent: 12, color: MUTED, size: 8.5 })
      if (response.notes) text(response.notes, { indent: 12, size: 8.5 })

      // Photos, three to a row.
      const photos = (response.photos || []).map(path => ({ path, photo: input.photos.get(path) }))
      let column = 0

      for (const { path, photo } of photos) {
        const image = photo ? await embed(photo.bytes, photo.type === 'image/jpeg') : null

        if (!image) {
          missing.push(path)
          continue
        }

        if (column === 0) ensure(PHOTO_HEIGHT + 6)
        const scale = Math.min(PHOTO_WIDTH / image.width, PHOTO_HEIGHT / image.height, 1)

        page.drawImage(image, {
          x: MARGIN + 12 + column * (PHOTO_WIDTH + 8),
          y: y - image.height * scale,
          width: image.width * scale,
          height: image.height * scale
        })
        column += 1

        if (column === 3) {
          y -= PHOTO_HEIGHT + 6
          column = 0
        }
      }

      if (column) y -= PHOTO_HEIGHT + 6
      y -= 3
      page.drawLine({ start: { x: MARGIN, y: y + 1 }, end: { x: PAGE_WIDTH - MARGIN, y: y + 1 }, thickness: 0.2, color: MUTED })
      y -= 3
    }
  }

  if (missing.length) text(`${missing.length} photo${missing.length === 1 ? '' : 's'} could not be included; they can be seen in Forge.`, { color: MUTED, size: 8.5, gap: 4 })

  // Signature and notes.
  if (input.signature) {
    heading('Signed')
    const drawn = decodeDataUrl(input.signature.image)
    const image = drawn ? await embed(drawn.bytes, drawn.jpeg) : null

    if (image) {
      const scale = Math.min(220 / image.width, 56 / image.height, 1)

      ensure(image.height * scale + LINE)
      page.drawImage(image, { x: MARGIN, y: y - image.height * scale, width: image.width * scale, height: image.height * scale })
      y -= image.height * scale + 4
    }

    text(`${input.signature.name}${input.signature.typed ? ' (typed)' : ''} - ${input.signature.signedAt}`, { gap: 2 })
  }

  if (input.notes) {
    heading('Notes')
    text(input.notes)
  }

  if (input.findings.length) {
    heading(`Findings (${input.findings.length})`)
    for (const finding of input.findings) text(`${finding.number} - ${finding.severity} - ${finding.status}: ${finding.title}`, { gap: 2 })
  }

  if (input.dust.length) {
    heading(`Dust measurements (${input.dust.length})`)
    for (const row of input.dust) text(`${row.number} - ${row.depth}${row.where ? ` - ${row.where}` : ''} - ${row.result}`, { gap: 2 })
  }

  const pages = document.getPages()

  pages.forEach((item, index) => {
    const left = printable(`${input.organizationName || 'Forge'} - ${input.inspectionNumber}`)
    const right = printable(`Generated ${input.generatedAt} - Page ${index + 1} of ${pages.length}`)

    item.drawText(left, { x: MARGIN, y: MARGIN - 24, size: 7.5, font: regular, color: MUTED })
    item.drawText(right, { x: PAGE_WIDTH - MARGIN - regular.widthOfTextAtSize(right, 7.5), y: MARGIN - 24, size: 7.5, font: regular, color: MUTED })
  })

  return document.save()
}
