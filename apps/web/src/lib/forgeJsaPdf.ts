import { PDFDocument, StandardFonts, rgb } from 'pdf-lib'
import type { PDFFont, PDFImage, PDFPage } from 'pdf-lib'

import type { CompanyLogo } from './forgeCompanyLogoRules'

/**
 * JSA documents as letter-size PDFs: one JSA, or several (facility manual, department export). Every page of a
 * revision that is not authorized for field use carries its banner (e.g. "DRAFT - NOT APPROVED FOR OPERATIONAL
 * USE"). The renderer takes plain, already-worded data so it can be tested without a database.
 */

export type JsaPdfHazard = {
  description: string
  consequence?: string | null
  initial?: string | null
  residual?: string | null
  validated?: string | null
  controls: { type: string; text: string; mandatory?: boolean; status?: string | null }[]
}

export type JsaPdfDocument = {
  number: string
  title: string
  revision: string
  status: string
  banner: string | null
  facts: [string, string][]
  sections: { heading: string; body: string | null }[]
  steps: { number: number; title: string; description?: string | null; hazards: JsaPdfHazard[] }[]
  ppe: string[]
  permits: string[]
  references: string[]
  approvals: string[]

  /** Who has acknowledged this revision, plus blank lines to sign on paper (0 for a revision not in effect). */
  acknowledgments: { statement: string; signed: { name: string; detail: string }[]; blankLines: number }
}

const PAGE_WIDTH = 612
const PAGE_HEIGHT = 792
const MARGIN = 44
const CONTENT_WIDTH = PAGE_WIDTH - MARGIN * 2
const SIZE = 9
const LINE = 11.5
const INK = rgb(0.07, 0.09, 0.15)
const MUTED = rgb(0.42, 0.45, 0.5)
const RED = rgb(0.72, 0.08, 0.08)

export const pdfText = (value: unknown) =>
  String(value ?? '')
    .replace(/[‘’]/g, "'")
    .replace(/[“”]/g, '"')
    .replace(/[–—]/g, '-')
    .replace(/[·•]/g, '-')
    .replace(/[^\x20-\x7E\xA0-\xFF\n]/g, '?')

const wrap = (text: string, font: PDFFont, size: number, width: number) => {
  const lines: string[] = []

  for (const paragraph of pdfText(text).split('\n')) {
    let line = ''

    for (const word of paragraph.split(/\s+/).filter(Boolean)) {
      const next = line ? line + ' ' + word : word

      if (font.widthOfTextAtSize(next, size) <= width) {
        line = next
        continue
      }

      if (line) lines.push(line)
      line = word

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

export const renderJsaPdf = async (input: { company: string; documents: JsaPdfDocument[]; generatedAt: string; title?: string; logo?: CompanyLogo | null }) => {
  const pdf = await PDFDocument.create()

  pdf.setTitle(pdfText(input.title || input.documents.map(d => d.number).join(', ') || 'JSA'))
  pdf.setProducer('Forge Industrial Safety')
  const font = await pdf.embedFont(StandardFonts.Helvetica)
  const bold = await pdf.embedFont(StandardFonts.HelveticaBold)

  let logo: PDFImage | null = null

  // A logo that can't be embedded never stops the document.
  if (input.logo) {
    try {
      logo = await (input.logo.type === 'image/jpeg' ? pdf.embedJpg(input.logo.bytes) : pdf.embedPng(input.logo.bytes))
    } catch {
      logo = null
    }
  }

  let page: PDFPage = null as unknown as PDFPage
  let y = 0
  let current: JsaPdfDocument | null = null

  const newPage = () => {
    page = pdf.addPage([PAGE_WIDTH, PAGE_HEIGHT])
    y = PAGE_HEIGHT - MARGIN

    if (current?.banner) {
      page.drawRectangle({ x: MARGIN, y: y - 18, width: CONTENT_WIDTH, height: 20, color: rgb(1, 0.93, 0.93), borderColor: RED, borderWidth: 1 })
      const text = pdfText(current.banner)
      const w = bold.widthOfTextAtSize(text, 10)

      page.drawText(text, { x: MARGIN + (CONTENT_WIDTH - w) / 2, y: y - 12, size: 10, font: bold, color: RED })
      y -= 30
    }

    if (current) {
      page.drawText(pdfText(input.company + '  |  ' + current.number + ' Rev ' + current.revision + '  |  ' + current.status), { x: MARGIN, y, size: 8, font, color: MUTED })
      y -= 14
    }
  }

  const ensure = (height: number) => {
    if (y - height < MARGIN + 16) newPage()
  }

  const text = (value: string, opts: { size?: number; font?: PDFFont; color?: ReturnType<typeof rgb>; indent?: number } = {}) => {
    const size = opts.size ?? SIZE
    const f = opts.font ?? font
    const indent = opts.indent ?? 0

    for (const line of wrap(value, f, size, CONTENT_WIDTH - indent)) {
      ensure(LINE)
      page.drawText(line, { x: MARGIN + indent, y, size, font: f, color: opts.color ?? INK })
      y -= size > SIZE ? size + 3 : LINE
    }
  }

  const heading = (value: string) => {
    ensure(28)
    y -= 6
    text(value, { size: 11, font: bold })
    page.drawLine({ start: { x: MARGIN, y: y + 6 }, end: { x: MARGIN + CONTENT_WIDTH, y: y + 6 }, thickness: 0.5, color: MUTED })
    y -= 2
  }

  const list = (items: string[], empty: string) => {
    if (!items.length) return text(empty, { color: MUTED })
    for (const item of items) text('- ' + item, { indent: 6 })
  }

  for (const doc of input.documents) {
    current = doc
    newPage()

    if (logo) {
      const scale = Math.min(160 / logo.width, 42 / logo.height, 1)
      const height = logo.height * scale

      page.drawImage(logo, { x: MARGIN, y: y - height + 8, width: logo.width * scale, height })
      y -= height + 8
    }

    text(doc.number + '  ' + doc.title, { size: 15, font: bold })
    text('Revision ' + doc.revision + '  -  ' + doc.status, { color: MUTED })
    y -= 4
    for (const [label, value] of doc.facts) text(label + ': ' + (value || '-'))

    for (const section of doc.sections) {
      heading(section.heading)
      text(section.body || 'Not specified.', { color: section.body ? INK : MUTED })
    }

    heading('Job steps, hazards and controls')
    if (!doc.steps.length) text('No job steps recorded.', { color: MUTED })

    for (const step of doc.steps) {
      ensure(40)
      text(step.number + '. ' + step.title, { font: bold, size: 10 })
      if (step.description) text(step.description, { indent: 12, color: MUTED })
      if (!step.hazards.length) text('No hazards recorded for this step.', { indent: 12, color: RED })

      for (const hazard of step.hazards) {
        text('Hazard: ' + hazard.description, { indent: 12, font: bold })
        if (hazard.consequence) text('Consequence: ' + hazard.consequence, { indent: 24 })
        text(
          'Initial risk: ' + (hazard.initial || 'not assessed') + '   Residual: ' + (hazard.residual || 'not assessed') + '   Site-validated: ' + (hazard.validated || 'not validated'),
          { indent: 24, color: MUTED }
        )
        if (!hazard.controls.length) text('No controls recorded.', { indent: 24, color: RED })

        for (const c of hazard.controls) {
          text('[' + c.type + '] ' + c.text + (c.mandatory ? ' (mandatory)' : '') + (c.status && c.status !== 'proposed' ? ' - ' + c.status.replace(/_/g, ' ') : ''), { indent: 24 })
        }
      }

      y -= 3
    }

    heading('Personal protective equipment')
    list(doc.ppe, 'No PPE recorded.')
    heading('Permits')
    list(doc.permits, 'No permits recorded.')
    heading('Regulatory references')
    text('References identify requirements to review. They are not a determination of applicability or a certification of compliance.', { color: MUTED })
    list(doc.references, 'No references recorded.')
    heading('Reviews and approvals')
    list(doc.approvals, 'No review decisions recorded.')

    heading('Employee acknowledgment')
    text(doc.acknowledgments.statement)

    // A company can write its own statement; the caution is added only when that lacks it.
    if (!/does not replace/i.test(doc.acknowledgments.statement)) text('An acknowledgment does not replace required training, qualification or permits.', { color: MUTED })
    for (const person of doc.acknowledgments.signed) text('- ' + person.name + ' - ' + person.detail, { indent: 6 })

    if (!doc.acknowledgments.blankLines && !doc.acknowledgments.signed.length) {
      text('Employees acknowledge this revision once it is approved and in effect.', { color: MUTED })
    }

    const columns: [string, number, number][] = [
      ['Name (print)', 0, 200],
      ['Signature', 212, 200],
      ['Date', 424, CONTENT_WIDTH - 424]
    ]

    for (let i = 0; i < doc.acknowledgments.blankLines; i++) {
      ensure(32)
      y -= 20

      for (const [label, x, width] of columns) {
        page.drawLine({ start: { x: MARGIN + x, y }, end: { x: MARGIN + x + width, y }, thickness: 0.5, color: INK })
        page.drawText(label, { x: MARGIN + x, y: y - 8, size: 6.5, font, color: MUTED })
      }

      y -= 12
    }
  }

  // Page numbers.
  const pages = pdf.getPages()

  pages.forEach((p, i) => {
    p.drawText(pdfText('Generated ' + input.generatedAt + '  -  Page ' + (i + 1) + ' of ' + pages.length), { x: MARGIN, y: 24, size: 7.5, font, color: MUTED })
  })

  return pdf.save()
}
