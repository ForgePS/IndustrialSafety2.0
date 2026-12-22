import type { LabelField, LabelLayout } from './forgeLabelRender.ts'
import { layoutProblems, normalizeFields, normalizeLayout } from './forgeLabelRender.ts'

/** Port slice 32a: checks on what people enter for label templates and media profiles (pure, mirrored by the database). */

export const TEMPLATE_CATEGORIES = [
  'Asset Labels',
  'LOTO Labels',
  'Supply Labels',
  'Inspection Labels',
  'Training Labels',
  'DOT Labels',
  'Sanitation Labels',
  'Emergency Labels',
  'Custom Labels'
] as const

export const DPI_CHOICES = [203, 300, 600] as const

export const isUuid = (value: unknown): value is string =>
  typeof value === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value)

const text = (value: unknown, max: number) => (typeof value === 'string' ? value.trim().slice(0, max) : '')

const inches = (value: unknown) => {
  const n = typeof value === 'number' ? value : Number(String(value ?? '').trim())

  return Number.isFinite(n) ? Math.round(n * 1000) / 1000 : NaN
}

type Checked<T> = { value: T; error: null } | { value: null; error: string }

const fail = (error: string) => ({ value: null, error }) as const

/** A template's name, code (letters, digits, dot, dash, underscore), category and description. */
export const checkTemplateMeta = (input: Record<string, unknown>): Checked<{ code: string; name: string; category: string; description: string | null }> => {
  const name = text(input.name, 300)
  const code = text(input.code, 120)
  const category = text(input.category, 120) || 'Custom Labels'
  const description = text(input.description, 2000)

  if (!name) return fail('Give the template a name.')
  if (!code) return fail('Give the template a code.')
  if (!/^[A-Za-z0-9._-]+$/.test(code)) return fail('A template code uses letters, numbers, dots, dashes and underscores only.')

  return { value: { code, name, category, description: description || null }, error: null }
}

/** A code from a name, for new templates: "Asset tag 4x2" → "ASSET-TAG-4X2". */
export const codeFromName = (name: string) =>
  String(name || '')
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60)

/** A label size: inches over 0 and up to 24, DPI one the printers take. */
export const checkSize = (input: Record<string, unknown>): Checked<{ widthIn: number; heightIn: number; dpi: number }> => {
  const widthIn = inches(input.widthIn)
  const heightIn = inches(input.heightIn)
  const dpi = Number(input.dpi)

  if (!(widthIn > 0 && widthIn <= 24) || !(heightIn > 0 && heightIn <= 24)) return fail('Label width and height are between 0 and 24 inches.')
  if (!(DPI_CHOICES as readonly number[]).includes(dpi)) return fail('Choose 203, 300 or 600 DPI.')

  return { value: { widthIn, heightIn, dpi }, error: null }
}

/** A draft's size, layout and fields, cleaned; problems that stop it saving come back as one message. */
export const checkDraft = (input: Record<string, unknown>): Checked<{ widthIn: number; heightIn: number; dpi: number; layout: LabelLayout; fields: LabelField[] }> => {
  const size = checkSize(input)

  if (size.error !== null) return fail(size.error)
  const layout = normalizeLayout(input.layout)
  const fields = normalizeFields(input.fields)

  if (layout.kind === 'TEST_PRINT') return fail('Choose the elements or the standard layout.')
  if (Array.isArray((input.layout as any)?.elements) && (input.layout as any).elements.length > 80) return fail('A label holds up to 80 elements.')
  const problems = layoutProblems(layout, fields, size.value)

  if (problems.length) return fail(problems[0])

  return { value: { ...size.value, layout, fields }, error: null }
}

/** A media profile. */
export const checkMedia = (
  input: Record<string, unknown>
): Checked<{
  name: string
  manufacturer: string
  printer_model: string
  part_number: string | null
  width_in: number
  height_in: number
  continuous: boolean
  die_cut: boolean
  printable_width_in: number | null
  printable_height_in: number | null
  orientation: string | null
}> => {
  const name = text(input.name, 300)
  const manufacturer = text(input.manufacturer, 120) || 'Brady'
  const printerModel = text(input.printerModel, 120) || 'i4311'
  const width = inches(input.widthIn)
  const height = inches(input.heightIn)
  const optional = (value: unknown) => (String(value ?? '').trim() === '' ? null : inches(value))
  const printableWidth = optional(input.printableWidthIn)
  const printableHeight = optional(input.printableHeightIn)
  const orientation = input.orientation === 'portrait' || input.orientation === 'landscape' ? input.orientation : null

  if (!name) return fail('Give the media a name.')
  if (!(width > 0 && width <= 24) || !(height > 0 && height <= 24)) return fail('Media width and height are between 0 and 24 inches.')
  if (printableWidth !== null && !(printableWidth > 0 && printableWidth <= width)) return fail('The printable width fits inside the media width.')
  if (printableHeight !== null && !(printableHeight > 0 && printableHeight <= height)) return fail('The printable height fits inside the media height.')

  return {
    value: {
      name,
      manufacturer,
      printer_model: printerModel,
      part_number: text(input.partNumber, 120) || null,
      width_in: width,
      height_in: height,
      continuous: input.continuous === true || input.continuous === 'on' || input.continuous === 'true',
      die_cut: !(input.dieCut === false || input.dieCut === 'false'),
      printable_width_in: printableWidth,
      printable_height_in: printableHeight,
      orientation
    },
    error: null
  }
}

/** "4 × 2 in" for a size. */
export const sizeLabel = (widthIn: number, heightIn: number) => `${Number(widthIn)} × ${Number(heightIn)} in`

export const VERSION_STATUS_LABELS = { draft: 'Draft', published: 'Published', archived: 'Archived' } as const

export const LAYOUT_KIND_LABELS: Record<string, string> = {
  ELEMENTS: 'Elements',
  FIELDS: 'Standard',
  TEST_PRINT: 'Test print',
  HTML: 'HTML (prints its text)'
}

/** An empty media form (Brady i4311 stock, die-cut). */
export const BLANK_MEDIA = {
  name: '',
  manufacturer: 'Brady',
  printerModel: 'i4311',
  partNumber: '',
  widthIn: '',
  heightIn: '',
  printableWidthIn: '',
  printableHeightIn: '',
  orientation: '',
  continuous: false,
  dieCut: true
}
