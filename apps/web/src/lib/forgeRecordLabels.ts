import type { LabelLayout } from './forgeLabelRender.ts'
import { scaleOf } from './forgeLabelRender.ts'

/**
 * Port slice 32c: labels printed from a module's records (pure). 1.0's ForgePrintButton passed a record's display
 * fields and QR link to the print dialog (industrial-web lib/module-print-fields.ts), and the server laid them out
 * as a standard label (industrial-print.service.ts buildFieldLabelRenderOpts). The same rules hold here.
 */

/** Fields always on the label when they have a value; the rest are chosen in the dialog. */
export const RESERVED_KEYS = ['title', 'name', 'qr', 'qrPayload', 'subtitle', 'brand', 'caption'] as const

/** Fields that place text rather than add a "Key: value" line. */
const PLACED_KEYS = new Set<string>([...RESERVED_KEYS, 'Title', 'station', 'instructions', 'footer'])

const RESERVED = new Set<string>(RESERVED_KEYS)

export type RecordValues = Record<string, string>

export type PrintItem = {
  recordId: string | null
  title: string
  values: RecordValues

  /** Slice 32d: where the record is, for routing rules. */
  locationId?: string
  divisionId?: string
}

/** What a batch's labels share: a location or division only when every record has the same one. */
export const sharedPlace = (items: Pick<PrintItem, 'locationId' | 'divisionId'>[]) => {
  const shared = (key: 'locationId' | 'divisionId') => (items.length && items[0][key] && items.every(item => item[key] === items[0][key]) ? (items[0][key] as string) : null)

  return { locationId: shared('locationId'), divisionId: shared('divisionId') }
}

/** A record's values as strings, without empty ones and with sizes capped. */
export const cleanValues = (raw: unknown): RecordValues => {
  const out: RecordValues = {}

  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out

  for (const [key, value] of Object.entries(raw as Record<string, unknown>).slice(0, 60)) {
    if (!/^[A-Za-z][A-Za-z0-9_.-]{0,63}$/.test(key) || value == null) continue
    const text = String(value).trim().slice(0, 2000)

    if (text) out[key] = text
  }

  return out
}

/** Fields people can tick on or off: everything but the title, QR and other placed text. */
export const choosableKeys = (values: RecordValues) => Object.keys(values).filter(key => !RESERVED.has(key))

/** A field's name for people: "serialNumber" → "Serial number", "asset_tag" → "Asset tag". */
export const fieldName = (key: string) => {
  if (key === 'description') return 'Your own description'

  const words = key
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/[_.-]+/g, ' ')
    .trim()
    .toLowerCase()

  return words.charAt(0).toUpperCase() + words.slice(1)
}

/** The values that go on the label: placed ones always, the rest only when ticked; a title always. */
export const includedValues = (values: RecordValues, included: readonly string[], fallbackTitle: string): RecordValues => {
  const out: RecordValues = {}

  for (const [key, value] of Object.entries(values)) {
    if (!value) continue
    if (RESERVED.has(key) || included.includes(key)) out[key] = value
  }

  if (!out.title && !out.name && fallbackTitle) out.title = fallbackTitle

  return out
}

/** The standard label for a record (1.0's buildFieldLabelRenderOpts): title, "Key: value" lines, QR, caption, footer. */
export const recordLayout = (values: RecordValues, opts: { module?: string | null; qrScale?: number; textScale?: number } = {}): LabelLayout => {
  const title = values.title || values.Title || values.name || (opts.module ? opts.module + ' label' : 'Forge Label')

  const lines = Object.entries(values)
    .filter(([key]) => !PLACED_KEYS.has(key))
    .map(([key, value]) => fieldName(key) + ': ' + value)
    .slice(0, 12)

  const footerLines = [
    ...(values.instructions || '')
      .split(/\n+/)
      .map(line => line.trim())
      .filter(Boolean),
    ...(values.footer ? [values.footer] : [])
  ]

  // Values go in as written: a record's text never fills {{placeholders}}.
  const literal = (text: string) => text.replace(/\{\{/g, '{ {').replace(/\}\}/g, '} }')

  return {
    kind: 'FIELDS',
    title: literal(title),
    lines: lines.map(literal),
    ...(values.brand ? { brand: literal(values.brand) } : {}),
    ...(values.subtitle ? { subtitle: literal(values.subtitle) } : {}),
    ...(values.caption || values.station ? { caption: literal(values.caption || values.station) } : {}),
    ...(footerLines.length ? { footerLines: footerLines.map(literal) } : {}),
    ...(values.qr || values.qrPayload ? { qrPayload: literal(values.qr || values.qrPayload) } : {}),
    ...(opts.qrScale != null && scaleOf(opts.qrScale) !== 1 ? { qrScale: scaleOf(opts.qrScale) } : {}),
    ...(opts.textScale != null && scaleOf(opts.textScale) !== 1 ? { textScale: scaleOf(opts.textScale) } : {})
  }
}

/** 1.0's built-in label stock, used when a company has no media profile of that size. */
export const BUILTIN_STOCK = [
  { id: 'builtin:4x4', name: '4 × 4 in asset', widthIn: 4, heightIn: 4 },
  { id: 'builtin:4x2', name: '4 × 2 in asset', widthIn: 4, heightIn: 2 },
  { id: 'builtin:2x1', name: '2 × 1 in compact', widthIn: 2, heightIn: 1 },
  { id: 'builtin:4x6', name: '4 × 6 in poster', widthIn: 4, heightIn: 6 }
] as const

/** A label size from the dialog: between 0.5 and 12 inches a side. */
export const cleanSize = (width: unknown, height: unknown) => {
  const w = Number(width)
  const h = Number(height)

  if (!Number.isFinite(w) || !Number.isFinite(h) || w < 0.5 || h < 0.5 || w > 12 || h > 12) return null

  return { widthIn: Math.round(w * 1000) / 1000, heightIn: Math.round(h * 1000) / 1000 }
}

/** Modules that print labels, as 1.0 named them on jobs (source_module). */
export const PRINT_MODULES: Record<string, string> = {
  equipment: 'Equipment',
  loto: 'LOTO',
  personnel: 'Personnel',
  supplies: 'Safety Supplies',
  inspections: 'Inspections',
  sanitation: 'Sanitation',
  training: 'Training',
  dot: 'DOT',
  osha: 'OSHA',
  emergency: 'Emergency Response',
  fleet: 'Fleet'
}

export const MAX_BATCH = 200
