import { FORGE_QR_MAX_BYTES, forgeQrModules } from './forgeQrSvg.ts'

/**
 * Port slice 32a: label rendering, pure (no I/O). 1.0 rendered labels in its API (industrial-label-renderer.service.ts,
 * industrial-label-elements.ts, barcode-code128.ts); this draws the same layouts as SVG at the label's DPI, with QR codes
 * and barcodes as shapes, sized in inches so the browser prints the label at its real size. 32b rasterises the same SVG
 * to PNG for the printer bridge.
 */

export const LABEL_ELEMENT_TYPES = ['text', 'dynamicText', 'qr', 'barcode', 'rectangle', 'line'] as const
export type LabelElementType = (typeof LABEL_ELEMENT_TYPES)[number]

export const LABEL_LAYOUT_KINDS = ['ELEMENTS', 'FIELDS', 'TEST_PRINT', 'HTML'] as const
export type LabelLayoutKind = (typeof LABEL_LAYOUT_KINDS)[number]

export type LabelElement = {
  id: string
  type: LabelElementType

  /** Position and size in inches from the label's top left. */
  x: number
  y: number
  width: number
  height: number

  /** Text, or a template with {{field}} placeholders (text, QR and barcode). */
  content?: string

  /** Field for field text (dynamicText). */
  fieldKey?: string
  fontSizePt?: number
  fontWeight: 'normal' | 'bold'
  align: 'left' | 'center' | 'right'
  barcodeFormat: 'CODE128' | 'CODE39'
  showHumanReadable: boolean
  strokeWidthPt: number
  fill: boolean
}

export type LabelLayout = {
  kind: LabelLayoutKind
  elements?: LabelElement[]
  html?: string
  brand?: string
  title?: string
  subtitle?: string
  lines?: string[]
  caption?: string
  footerLines?: string[]
  qrPayload?: string

  /** Standard layout: QR and text size, 0.5 to 1.5 (1.0's sliders). */
  qrScale?: number
  textScale?: number
  [key: string]: unknown
}

export type LabelField = {
  key: string
  type: string
  label: string | null
  required: boolean
  defaultValue: string | null
}

export type LabelSize = { widthIn: number; heightIn: number; dpi: number }

export type LabelRender = {
  svg: string

  /** Things on the label that couldn't be drawn as asked (too-long QR content, unsupported characters). */
  warnings: string[]

  /** Whether the label can print. */
  printable: boolean
}

const FONT = 'DejaVu Sans, Arial, Helvetica, sans-serif'
const INK = '#111111'
const MAX_ELEMENTS = 80
const MAX_IN = 24

// ---------------------------------------------------------------------------
// Values and placeholders
// ---------------------------------------------------------------------------

const VAR_RE = /\{\{\s*([a-zA-Z0-9_.-]+)\s*\}\}/g

/** The {{field}} placeholders in a text, in order, without repeats. */
export const placeholderKeys = (source: string) => [
  ...new Set([...String(source ?? '').matchAll(VAR_RE)].map(match => match[1].trim()))
]

const lookup = (key: string, values: Record<string, string>) => {
  if (Object.prototype.hasOwnProperty.call(values, key)) return values[key] ?? ''
  const flat = key.replace(/\./g, '_')

  return Object.prototype.hasOwnProperty.call(values, flat) ? (values[flat] ?? '') : ''
}

/** Fills {{field}} placeholders; an unknown field becomes empty, as in 1.0. */
export const fillPlaceholders = (source: string, values: Record<string, string>) =>
  String(source ?? '').replace(VAR_RE, (_whole, key: string) => lookup(key.trim(), values))

/** The values every label can use, for a date in the company's time zone (YYYY-MM-DD) and a time (HH:MM). */
export const builtInValues = (today: string, time: string): Record<string, string> => ({
  'date.current': today,
  'time.current': time,
  'datetime.current': today + ' ' + time
})

/**
 * The values a label prints with: built-ins, then each field's default, then what was entered. Returns the fields that
 * are required and still empty.
 */
export const labelValues = (fields: LabelField[], entered: Record<string, string>, builtIns: Record<string, string>) => {
  const values: Record<string, string> = { ...builtIns }

  for (const field of fields) if (field.defaultValue != null && field.defaultValue !== '') values[field.key] = field.defaultValue
  for (const [key, value] of Object.entries(entered)) if (value != null && String(value).trim() !== '') values[key] = String(value)

  const missing = fields.filter(field => field.required && !String(values[field.key] ?? '').trim()).map(field => field.label || field.key)

  return { values, missing }
}

// ---------------------------------------------------------------------------
// Reading stored layouts and fields
// ---------------------------------------------------------------------------

const num = (value: unknown, fallback: number, min: number, max: number) => {
  const n = typeof value === 'number' ? value : Number(value)

  return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : fallback
}

const str = (value: unknown, max: number) => (typeof value === 'string' ? value.slice(0, max) : undefined)

/** An element as stored, made whole: unknown types become text, sizes stay on a 24 inch label. */
export const normalizeElement = (raw: unknown, index: number): LabelElement => {
  const row = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>
  const type = (LABEL_ELEMENT_TYPES as readonly string[]).includes(String(row.type)) ? (row.type as LabelElementType) : 'text'

  const element: LabelElement = {
    id: str(row.id, 64) || 'el-' + String(index + 1),
    type,
    x: num(row.x, 0, 0, MAX_IN),
    y: num(row.y, 0, 0, MAX_IN),
    width: num(row.width, 1, 0.01, MAX_IN),
    height: num(row.height, 0.25, 0.01, MAX_IN),
    fontWeight: row.fontWeight === 'bold' ? 'bold' : 'normal',
    align: row.align === 'center' || row.align === 'right' ? row.align : 'left',
    barcodeFormat: row.barcodeFormat === 'CODE39' ? 'CODE39' : 'CODE128',
    showHumanReadable: row.showHumanReadable !== false,
    strokeWidthPt: num(row.strokeWidthPt, 1, 0, 12),
    fill: row.fill === true
  }

  const content = str(row.content, 4000)
  const fieldKey = str(row.fieldKey, 120)

  if (content !== undefined) element.content = content
  if (fieldKey) element.fieldKey = fieldKey.trim()
  if (row.fontSizePt !== undefined && row.fontSizePt !== null) element.fontSizePt = num(row.fontSizePt, 12, 4, 72)

  return element
}

export const normalizeLayout = (raw: unknown): LabelLayout => {
  const row = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>
  const kind = (LABEL_LAYOUT_KINDS as readonly string[]).includes(String(row.kind)) ? (row.kind as LabelLayoutKind) : 'ELEMENTS'

  const lines = (value: unknown, max: number) =>
    Array.isArray(value) ? value.filter(line => typeof line === 'string').slice(0, max).map(line => (line as string).slice(0, 500)) : undefined

  return {
    ...row,
    kind,
    elements: Array.isArray(row.elements) ? row.elements.slice(0, MAX_ELEMENTS).map(normalizeElement) : kind === 'ELEMENTS' ? [] : undefined,
    brand: str(row.brand, 300),
    title: str(row.title, 300),
    subtitle: str(row.subtitle, 500),
    lines: lines(row.lines, 40),
    caption: str(row.caption, 300),
    footerLines: lines(row.footerLines, 20),
    qrPayload: str(row.qrPayload, 2000),
    html: str(row.html, 200_000),
    qrScale: row.qrScale == null ? undefined : scaleOf(row.qrScale),
    textScale: row.textScale == null ? undefined : scaleOf(row.textScale)
  }
}

export const normalizeFields = (raw: unknown): LabelField[] =>
  (Array.isArray(raw) ? raw : []).slice(0, 100).flatMap(item => {
    const row = (item && typeof item === 'object' ? item : {}) as Record<string, unknown>
    const key = String(row.key ?? row.fieldKey ?? '').trim()

    if (!/^[a-zA-Z0-9_.-]{1,120}$/.test(key)) return []

    return [
      {
        key,
        type: str(row.type ?? row.fieldType, 64) || 'string',
        label: str(row.label, 300) || null,
        required: row.required === true,
        defaultValue: str(row.defaultValue, 4000) ?? null
      }
    ]
  })

/** Problems that stop a layout being saved: duplicate field keys and elements off the label. */
export const layoutProblems = (layout: LabelLayout, fields: LabelField[], size: Pick<LabelSize, 'widthIn' | 'heightIn'>) => {
  const problems: string[] = []
  const seen = new Set<string>()

  for (const field of fields) {
    if (seen.has(field.key)) problems.push('Field "' + field.key + '" is listed twice.')
    seen.add(field.key)
  }

  for (const element of layout.elements || []) {
    if (element.x >= size.widthIn || element.y >= size.heightIn) problems.push('An element (' + element.id + ') starts off the label.')
    if (element.type === 'dynamicText' && !element.fieldKey) problems.push('Field text (' + element.id + ') needs a field.')
  }

  return problems
}

// ---------------------------------------------------------------------------
// Text
// ---------------------------------------------------------------------------

export const escapeXml = (value: string) =>
  String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;')

/** Approximate width of a DejaVu/Arial-like sans line, in the font's units (px). */
export const textWidth = (text: string, fontSize: number, bold = false) => Math.ceil([...String(text)].length * fontSize * (bold ? 0.62 : 0.55))

/** Wraps on spaces and hard-breaks words longer than the line (codes and URLs never run off the label). */
export const wrapText = (text: string, maxWidth: number, fontSize: number, bold = false): string[] => {
  const lines: string[] = []

  for (const paragraph of String(text ?? '').split(/\r?\n/)) {
    const words = paragraph.trim().split(/\s+/).filter(Boolean)
    let current = ''

    const push = (chunk: string) => {
      let rest = chunk

      while (rest && textWidth(rest, fontSize, bold) > maxWidth) {
        let take = rest.length

        while (take > 1 && textWidth(rest.slice(0, take), fontSize, bold) > maxWidth) take -= 1
        lines.push(rest.slice(0, take))
        rest = rest.slice(take)
      }

      return rest
    }

    for (const word of words) {
      const next = current ? current + ' ' + word : word

      if (textWidth(next, fontSize, bold) <= maxWidth) {
        current = next
        continue
      }

      if (current) lines.push(current)
      current = push(word)
    }

    if (current) lines.push(current)
  }

  return lines
}

const ellipsize = (text: string, maxWidth: number, fontSize: number, bold = false) => {
  if (textWidth(text, fontSize, bold) <= maxWidth) return text
  let take = text.length

  while (take > 0 && textWidth(text.slice(0, take).trimEnd() + '…', fontSize, bold) > maxWidth) take -= 1

  return take > 0 ? text.slice(0, take).trimEnd() + '…' : '…'
}

const textEl = (x: number, y: number, size: number, weight: string, anchor: string, fill: string, value: string) =>
  `<text x="${round(x)}" y="${round(y)}" text-anchor="${anchor}" font-family="${FONT}" font-size="${size}" font-weight="${weight}" fill="${fill}">${escapeXml(value)}</text>`

const round = (n: number) => Math.round(n * 100) / 100

// ---------------------------------------------------------------------------
// QR codes and Code 128
// ---------------------------------------------------------------------------

const QR_QUIET = 4

/** A QR code as dark squares in a size×size box (quiet zone included), or null when the text is too long. */
export const qrShapes = (text: string, x: number, y: number, size: number): string | null => {
  let modules: boolean[][]

  try {
    modules = forgeQrModules(text)
  } catch {
    return null
  }

  const count = modules.length + QR_QUIET * 2
  const cell = size / count
  const runs: string[] = []

  // One path for the whole code: each row's dark runs as rectangles.
  modules.forEach((row, r) => {
    let c = 0

    while (c < row.length) {
      if (!row[c]) {
        c += 1
        continue
      }

      let end = c

      while (end < row.length && row[end]) end += 1
      const px = x + (c + QR_QUIET) * cell
      const py = y + (r + QR_QUIET) * cell

      runs.push(`M${round(px)} ${round(py)}h${round((end - c) * cell)}v${round(cell)}h${round(-(end - c) * cell)}z`)
      c = end
    }
  })

  return `<rect x="${round(x)}" y="${round(y)}" width="${round(size)}" height="${round(size)}" fill="#ffffff"/><path d="${runs.join('')}" fill="${INK}"/>`
}

/** The 107 Code 128 symbols (values 0-102, start A/B/C 103-105, stop 106) as 11-module patterns (stop: 13). */
export const CODE128_PATTERNS = [
  '11011001100', '11001101100', '11001100110', '10010011000', '10010001100', '10001001100', '10011001000', '10011000100',
  '10001100100', '11001001000', '11001000100', '11000100100', '10110011100', '10011011100', '10011001110', '10111001100',
  '10011101100', '10011100110', '11001110010', '11001011100', '11001001110', '11011100100', '11001110100', '11101101110',
  '11101001100', '11100101100', '11100100110', '11101100100', '11100110100', '11100110010', '11011011000', '11011000110',
  '11000110110', '10100011000', '10001011000', '10001000110', '10110001000', '10001101000', '10001100010', '11010001000',
  '11000101000', '11000100010', '10110111000', '10110001110', '10001101110', '10111011000', '10111000110', '10001110110',
  '11101110110', '11010001110', '11000101110', '11011101000', '11011100010', '11011101110', '11101011000', '11101000110',
  '11100010110', '11101101000', '11101100010', '11100011010', '11101111010', '11001000010', '11110001010', '10100110000',
  '10100001100', '10010110000', '10010000110', '10000101100', '10000100110', '10110010000', '10110000100', '10011010000',
  '10011000010', '10000110100', '10000110010', '11000010010', '11001010000', '11110111010', '11000010100', '10001111010',
  '10100111100', '10010111100', '10010011110', '10111100100', '10011110100', '10011110010', '11110100100', '11110010100',
  '11110010010', '11011011110', '11011110110', '11110110110', '10101111000', '10100011110', '10001011110', '10111101000',
  '10111100010', '11110101000', '11110100010', '10111011110', '10111101110', '11101011110', '11110101110', '11010000100',
  '11010010000', '11010011100', '1100011101011'
] as const

const START_B = 104
const START_C = 105
const STOP = 106

/**
 * Code 128 symbol values for a text, start and check symbol included, stop excluded. All digits (an even count, 4 or
 * more) use code set C, two digits a symbol; anything else code set B (printable ASCII). Null for characters Code 128B
 * can't hold.
 */
export const code128Values = (text: string): number[] | null => {
  const digitsOnly = /^\d+$/.test(text) && text.length >= 4 && text.length % 2 === 0
  const values: number[] = [digitsOnly ? START_C : START_B]

  if (digitsOnly) {
    for (let i = 0; i < text.length; i += 2) values.push(Number(text.slice(i, i + 2)))
  } else {
    for (const ch of text) {
      const code = ch.charCodeAt(0)

      if (ch.length !== 1 || code < 32 || code > 127) return null
      values.push(code - 32)
    }
  }

  const check = values.reduce((sum, value, index) => sum + value * Math.max(1, index), 0) % 103

  return [...values, check]
}

/** The bars and spaces of a Code 128 barcode (1 = bar), quiet zones excluded. */
export const code128Modules = (text: string): string | null => {
  const values = code128Values(text)

  return values ? [...values, STOP].map(value => CODE128_PATTERNS[value]).join('') : null
}

const barcodeShapes = (text: string, x: number, y: number, w: number, h: number, showText: boolean, dpi: number) => {
  const modules = code128Modules(text)

  if (!modules) return null
  const quiet = 10
  const moduleW = w / (modules.length + quiet * 2)
  const textSize = showText ? Math.max(6, Math.min(Math.round(h * 0.22), Math.round((11 * dpi) / 72))) : 0
  const barH = Math.max(1, h - (showText ? textSize * 1.25 : 0))
  const runs: string[] = []
  let i = 0

  while (i < modules.length) {
    if (modules[i] !== '1') {
      i += 1
      continue
    }

    let end = i

    while (end < modules.length && modules[end] === '1') end += 1
    runs.push(`M${round(x + (i + quiet) * moduleW)} ${round(y)}h${round((end - i) * moduleW)}v${round(barH)}h${round(-(end - i) * moduleW)}z`)
    i = end
  }

  const label = showText ? textEl(x + w / 2, y + barH + textSize, textSize, '400', 'middle', INK, text) : ''

  return `<path d="${runs.join('')}" fill="${INK}"/>${label}`
}

// ---------------------------------------------------------------------------
// Layouts
// ---------------------------------------------------------------------------

const px = (inches: number, dpi: number) => Math.round(inches * dpi)

const svgDocument = (size: LabelSize, body: string[], frame = false) => {
  const w = px(size.widthIn, size.dpi)
  const h = px(size.heightIn, size.dpi)
  const border = frame ? `<rect x="0.5" y="0.5" width="${w - 1}" height="${h - 1}" fill="none" stroke="#dddddd" stroke-width="1"/>` : ''

  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="${size.widthIn}in" height="${size.heightIn}in" viewBox="0 0 ${w} ${h}">` +
    `<rect width="${w}" height="${h}" fill="#ffffff"/>${border}${body.join('')}</svg>`
  )
}

/** Text that fills an element's box: content (or the field's value), wrapped, lines that fall below the box dropped. */
export const elementText = (element: LabelElement, values: Record<string, string>) => {
  if (element.type === 'dynamicText' && element.fieldKey) {
    if (element.content?.includes('{{')) return fillPlaceholders(element.content, values)

    return lookup(element.fieldKey, values) || fillPlaceholders(element.content ?? '', values)
  }

  return fillPlaceholders(element.content ?? '', values)
}

const renderElements = (layout: LabelLayout, size: LabelSize, values: Record<string, string>, warnings: string[]) => {
  const { dpi } = size
  const out: string[] = []

  for (const element of layout.elements || []) {
    const x = px(element.x, dpi)
    const y = px(element.y, dpi)
    const w = px(element.width, dpi)
    const h = px(element.height, dpi)
    const stroke = Math.max(1, Math.round((element.strokeWidthPt * dpi) / 72))

    if (element.type === 'rectangle') {
      out.push(
        element.fill
          ? `<rect x="${x}" y="${y}" width="${w}" height="${h}" fill="${INK}"/>`
          : `<rect x="${x}" y="${y}" width="${w}" height="${h}" fill="none" stroke="${INK}" stroke-width="${stroke}"/>`
      )
      continue
    }

    if (element.type === 'line') {
      out.push(`<line x1="${x}" y1="${y}" x2="${x + w}" y2="${y}" stroke="${INK}" stroke-width="${stroke}"/>`)
      continue
    }

    const content = elementText(element, values)

    if (element.type === 'qr') {
      if (!content.trim()) continue
      const side = Math.min(w, h)
      const shapes = qrShapes(content.trim(), x, y, side)

      if (shapes) out.push(shapes)
      else {
        warnings.push(`The QR code (${element.id}) holds more than ${FORGE_QR_MAX_BYTES} characters, so it isn't drawn.`)
        out.push(`<rect x="${x}" y="${y}" width="${side}" height="${side}" fill="none" stroke="#999999" stroke-dasharray="8 4"/>`)
      }

      continue
    }

    if (element.type === 'barcode') {
      if (!content.trim()) continue
      if (element.barcodeFormat === 'CODE39') warnings.push(`The barcode (${element.id}) asks for Code 39; it's drawn as Code 128, as in 1.0.`)
      const shapes = barcodeShapes(content.trim(), x, y, w, h, element.showHumanReadable, dpi)

      if (shapes) out.push(shapes)
      else {
        warnings.push(`The barcode (${element.id}) has characters Code 128 can't hold, so it isn't drawn.`)
        out.push(`<rect x="${x}" y="${y}" width="${w}" height="${h}" fill="none" stroke="#999999" stroke-dasharray="8 4"/>`)
      }

      continue
    }

    const fontPx = Math.max(8, Math.round(((element.fontSizePt ?? 12) * dpi) / 72))
    const bold = element.fontWeight === 'bold'
    const anchor = element.align === 'center' ? 'middle' : element.align === 'right' ? 'end' : 'start'
    const tx = element.align === 'center' ? x + w / 2 : element.align === 'right' ? x + w : x
    const lead = Math.round(fontPx * 1.25)
    let baseline = y + fontPx

    for (const [index, line] of wrapText(content, w, fontPx, bold).entries()) {
      // The first line always shows; later ones only while they fit in the box (descenders may touch its edge).
      if (index > 0 && baseline > y + h + Math.round(fontPx * 0.25)) break
      out.push(textEl(tx, baseline, fontPx, bold ? '700' : '400', anchor, INK, line))
      baseline += lead
    }
  }

  return out
}

/** A size slider's value as a factor: 0.5 to 1.5, 1 when unset. */
export const scaleOf = (value: unknown) => {
  const n = Number(value)

  return Number.isFinite(n) && n > 0 ? Math.max(0.5, Math.min(1.5, n)) : 1
}

/**
 * The standard layout (1.0's field-rendered label): brand, title, subtitle, lines, a QR code, its caption and footer
 * lines, centred. Text shrinks, then detail and footer lines drop, until it fits.
 */
const renderFields = (layout: LabelLayout, size: LabelSize, values: Record<string, string>, warnings: string[]) => {
  const w = px(size.widthIn, size.dpi)
  const h = px(size.heightIn, size.dpi)
  const fill = (text: string | undefined) => fillPlaceholders(text ?? '', values).trim()
  const pad = Math.max(Math.round(size.dpi * 0.12), Math.round(Math.min(w, h) * 0.07))
  const textMaxW = Math.max(24, w - pad * 2)
  const brand = fill(layout.brand).toUpperCase()
  const title = fill(layout.title) || 'Forge Label'
  const subtitle = fill(layout.subtitle)
  const caption = fill(layout.caption)
  const qrText = fill(layout.qrPayload)
  const details = (layout.lines || []).map(fill).filter(Boolean).slice(0, 4)
  const footer = (layout.footerLines || []).flatMap(line => fill(line).split(/\n+/)).map(line => line.trim()).filter(Boolean).slice(0, 6)
  let qrOk = Boolean(qrText)

  if (qrText && forgeQrSafe(qrText) === false) {
    warnings.push(`The QR code holds more than ${FORGE_QR_MAX_BYTES} characters, so it isn't drawn.`)
    qrOk = false
  }

  // 1.0's QR size and text size sliders (50% to 150%); shrinking to fit still applies after.
  const textScale = scaleOf(layout.textScale)
  const qrScale = scaleOf(layout.qrScale)
  let brandSize = Math.max(8, Math.round(h * 0.028 * textScale))
  let titleSize = Math.max(14, Math.round(h * 0.075 * textScale))
  let lineSize = Math.max(10, Math.round(h * 0.042 * textScale))
  let footerSize = Math.max(9, Math.round(h * 0.036 * textScale))
  let captionSize = Math.max(10, Math.round(h * 0.04 * textScale))
  let qr = qrOk ? Math.max(64, Math.min(Math.round(Math.min(w, h) * 0.48 * qrScale), textMaxW, Math.round(h * 0.75))) : 0
  const gapSm = Math.round(Math.min(w, h) * 0.02)
  const gapMd = Math.round(Math.min(w, h) * 0.035)

  const block = (text: string, size: number, bold: boolean) => wrapText(text, textMaxW, size, bold).map(row => ellipsize(row, textMaxW, size, bold))
  const stack = (rows: string[], size: number, gap: number) => (rows.length ? rows.length * size + (rows.length - 1) * gap : 0)

  const plan = () => {
    const rows = {
      brand: brand ? block(brand, brandSize, true).slice(0, 1) : [],
      title: block(title, titleSize, true),
      subtitle: subtitle ? block(subtitle, lineSize, false).slice(0, 2) : [],
      details: details.flatMap(line => block(line, lineSize, false)).slice(0, 4),
      caption: caption ? block(caption, captionSize, false).slice(0, 2) : [],
      footer: footer.flatMap(line => block(line, footerSize, false)).slice(0, 6)
    }

    const height =
      (rows.brand.length ? stack(rows.brand, brandSize, 2) + gapSm : 0) +
      stack(rows.title, titleSize, Math.round(titleSize * 0.12)) +
      (rows.subtitle.length ? gapSm + stack(rows.subtitle, lineSize, Math.round(lineSize * 0.25)) : 0) +
      (rows.details.length ? gapSm + stack(rows.details, lineSize, Math.round(lineSize * 0.25)) : 0) +
      (qr ? gapMd + qr : 0) +
      (rows.caption.length ? gapSm + stack(rows.caption, captionSize, Math.round(captionSize * 0.2)) : 0) +
      (rows.footer.length ? gapMd + stack(rows.footer, footerSize, Math.round(footerSize * 0.45)) : 0)

    return { rows, height }
  }

  let fit = plan()

  for (let attempt = 0; attempt < 16 && fit.height > h - pad * 2; attempt += 1) {
    if (qr > 72) qr = Math.max(72, Math.round(qr * 0.9))
    else if (titleSize > 12 || lineSize > 9 || footerSize > 8) {
      brandSize = Math.max(7, Math.round(brandSize * 0.92))
      titleSize = Math.max(12, Math.round(titleSize * 0.9))
      lineSize = Math.max(9, Math.round(lineSize * 0.9))
      captionSize = Math.max(9, Math.round(captionSize * 0.9))
      footerSize = Math.max(8, Math.round(footerSize * 0.9))
    } else if (details.length) details.pop()
    else if (footer.length > 3) footer.pop()
    else break
    fit = plan()
  }

  const cx = w / 2
  let cursor = Math.max(pad, Math.round((h - Math.min(fit.height, h - pad * 2)) / 2))
  const out: string[] = []

  const write = (rows: string[], fontSize: number, weight: '700' | '400', color: string, lead: number) => {
    rows.forEach((row, index) => {
      cursor += index === 0 ? fontSize : fontSize + lead
      out.push(textEl(cx, cursor, fontSize, weight, 'middle', color, row))
    })
  }

  if (fit.rows.brand.length) {
    write(fit.rows.brand, brandSize, '700', '#6b6358', 2)
    cursor += gapSm
  }

  write(fit.rows.title, titleSize, '700', INK, Math.round(titleSize * 0.12))

  if (fit.rows.subtitle.length) {
    cursor += gapSm
    write(fit.rows.subtitle, lineSize, '400', '#333333', Math.round(lineSize * 0.25))
  }

  if (fit.rows.details.length) {
    cursor += gapSm
    write(fit.rows.details, lineSize, '400', INK, Math.round(lineSize * 0.25))
  }

  if (qr) {
    cursor += gapMd
    out.push(qrShapes(qrText, cx - qr / 2, cursor, qr) || '')
    cursor += qr
  }

  if (fit.rows.caption.length) {
    cursor += gapSm
    write(fit.rows.caption, captionSize, '400', INK, Math.round(captionSize * 0.2))
  }

  if (fit.rows.footer.length) {
    cursor += gapMd
    write(fit.rows.footer, footerSize, '400', '#333333', Math.round(footerSize * 0.45))
  }

  return out
}

const forgeQrSafe = (text: string) => {
  try {
    forgeQrModules(text)

    return true
  } catch {
    return false
  }
}

/** An HTML template's text, a line for each block, with its {{field}} placeholders still in place. */
export const htmlLines = (html: string | undefined) =>
  String(html ?? '')
    .replace(/<(script|style)\b[\s\S]*?<\/\1\s*>/gi, ' ')
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/\s+/g, ' ')
    .replace(/<br\s*\/?>|<\/(p|div|h[1-6]|li|tr)\s*>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&amp;/gi, '&')
    .split('\n')
    .map(line => line.replace(/\s+/g, ' ').trim())
    .filter(Boolean)

/**
 * An HTML template as a standard label. 1.0 drew these with a browser when its server had one, and otherwise put the
 * text on the standard label: the first line as the title, up to 12 more below. Its production image never had a
 * browser, so that is what people's HTML labels have always looked like. Values are filled after the tags are gone, so a
 * value with "<" in it prints as written.
 */
export const htmlAsFields = (html: string | undefined, values: Record<string, string>): LabelLayout => {
  const literal = (text: string) => text.replace(/\{\{/g, '{ {').replace(/\}\}/g, '} }')

  const rows = htmlLines(html)
    .map(line => literal(fillPlaceholders(line, values).trim()))
    .filter(Boolean)

  return { kind: 'FIELDS', title: rows[0] || 'Forge Label', lines: rows.slice(1, 13) }
}

/** A label as SVG. `frame` draws the label's edge, for previews on screen. */
export const renderLabel = (
  layout: LabelLayout,
  size: LabelSize,
  values: Record<string, string>,
  options: { frame?: boolean } = {}
): LabelRender => {
  const warnings: string[] = []

  if (layout.kind === 'HTML') {
    warnings.push('An HTML label prints its text on the standard label, without its styling (as in 1.0).')
  }

  const body = layout.kind === 'ELEMENTS' ? renderElements(layout, size, values, warnings) : renderFields(layout.kind === 'HTML' ? htmlAsFields(layout.html, values) : layout, size, values, warnings)

  return { svg: svgDocument(size, body, options.frame), warnings, printable: true }
}

// ---------------------------------------------------------------------------
// ZPL (Zebra printers and download)
// ---------------------------------------------------------------------------

const zplEscape = (value: string) =>
  String(value ?? '')
    // eslint-disable-next-line no-control-regex -- ZPL field data can't hold control characters
    .replace(/[\x00-\x1f]/g, ' ')
    .replace(/\^/g, ' ')
    .replace(/~/g, ' ')

/** ZPL II for an elements layout, as 1.0 exported it. Standard layouts are exported as their text and QR code. */
export const labelZpl = (source: LabelLayout, size: LabelSize, values: Record<string, string>) => {
  const layout = source.kind === 'HTML' ? htmlAsFields(source.html, values) : source
  const { dpi } = size
  const dots = (inches: number) => Math.max(0, Math.round(inches * dpi))
  const out = ['^XA', '^PW' + dots(size.widthIn), '^LL' + dots(size.heightIn)]

  const elements: LabelElement[] =
    layout.kind === 'ELEMENTS'
      ? layout.elements || []
      : [layout.brand, layout.title, layout.subtitle, ...(layout.lines || []), layout.caption, ...(layout.footerLines || [])]
          .filter(text => text && String(text).trim())
          .map((text, index) => normalizeElement({ type: 'text', x: 0.1, y: 0.1 + index * 0.25, width: size.widthIn - 0.2, height: 0.25, content: text, fontSizePt: 10 }, index))
          .concat(layout.qrPayload ? [normalizeElement({ type: 'qr', x: Math.max(0, size.widthIn - 1.1), y: 0.1, width: 1, height: 1, content: layout.qrPayload }, 99)] : [])

  for (const element of elements) {
    const x = dots(element.x)
    const y = dots(element.y)
    const w = dots(element.width)
    const h = dots(element.height)
    const thickness = Math.max(1, Math.round(element.strokeWidthPt * (dpi / 72)))
    const content = elementText(element, values)

    if (element.type === 'rectangle') out.push(`^FO${x},${y}^GB${w},${h},${element.fill ? Math.max(w, h) : thickness}^FS`)
    else if (element.type === 'line') out.push(`^FO${x},${y}^GB${Math.max(w, 1)},${thickness},${thickness}^FS`)
    else if (element.type === 'qr') out.push(`^FO${x},${y}^BQN,2,${Math.max(1, Math.min(10, Math.round(Math.min(w, h) / 40)))}^FDQA,${zplEscape(content)}^FS`)
    else if (element.type === 'barcode') {
      const barH = Math.max(10, h - (element.showHumanReadable ? Math.round(h * 0.25) : 0))
      const moduleW = Math.max(1, Math.min(5, Math.round(w / Math.max(20, content.length * 11))))

      out.push(`^FO${x},${y}^BY${moduleW},2,${barH}^BCN,${barH},${element.showHumanReadable ? 'Y' : 'N'},N,N^FD${zplEscape(content)}^FS`)
    } else {
      const fontH = Math.max(10, Math.round((element.fontSizePt ?? 12) * (dpi / 72)))

      out.push(`^FO${x},${y}^A0N,${fontH},${Math.max(8, Math.round(fontH * 0.6))}^FD${zplEscape(content)}^FS`)
    }
  }

  out.push('^XZ')

  return out.join('\n')
}

/** 1.0's starting layout for a new template: a title, body text, a QR code and a barcode on a 4×2 inch label. */
export const starterElements = (): LabelElement[] =>
  [
    { id: 'title', type: 'dynamicText', x: 0.1, y: 0.1, width: 3.8, height: 0.35, fieldKey: 'title', content: '{{title}}', fontSizePt: 16, fontWeight: 'bold' },
    { id: 'body', type: 'dynamicText', x: 0.1, y: 0.5, width: 2.4, height: 0.8, fieldKey: 'body', content: '{{body}}', fontSizePt: 11 },
    { id: 'qr', type: 'qr', x: 2.85, y: 0.45, width: 0.95, height: 0.95, content: '{{qr}}' },
    { id: 'barcode', type: 'barcode', x: 0.1, y: 1.45, width: 3.8, height: 0.45, content: '{{asset}}', barcodeFormat: 'CODE128' }
  ].map(normalizeElement)

export const starterFields = (): LabelField[] => [
  { key: 'title', type: 'string', label: 'Title', required: true, defaultValue: null },
  { key: 'body', type: 'string', label: 'Body', required: false, defaultValue: null },
  { key: 'qr', type: 'string', label: 'QR code', required: false, defaultValue: null },
  { key: 'asset', type: 'string', label: 'Barcode', required: false, defaultValue: null }
]

/** Values for previews: each field's default, else its label in brackets; built-ins for the placeholders that use them. */
export const sampleValues = (fields: LabelField[], builtIns: Record<string, string> = builtInValues('2026-01-31', '08:00')) => {
  const values: Record<string, string> = { ...builtIns }

  for (const field of fields) values[field.key] = field.defaultValue || '[' + (field.label || field.key) + ']'

  return values
}
