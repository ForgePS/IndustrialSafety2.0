/**
 * Import Center (port slice 23c): a small, dependency-free reader for Excel workbooks (.xlsx), server side only.
 *
 * It reads the zip container with Node's zlib, refusing what an import never needs and what makes a workbook unsafe
 * to unpack: encrypted or ZIP64 entries, unsafe paths, too many entries, entries or totals over the size limits and
 * compression ratios typical of zip bombs. Then it reads one worksheet into rows of text the way the CSV path does:
 * shared and inline strings, numbers (without float noise), booleans, cached formula results (formulas are never
 * evaluated) and dates (date-formatted numbers, 1900 and 1904 date systems) as YYYY-MM-DD.
 *
 * The parts that matter to the malware scan (macros, embedded objects, ActiveX, external links) are reported in
 * `risks`; forgeImportScan.ts decides what to do with them.
 */

import { inflateRawSync } from 'node:zlib'

export const XLSX_LIMITS = {
  maxEntries: 2000,
  maxEntryBytes: 60 * 1024 * 1024,
  maxTotalBytes: 120 * 1024 * 1024,
  /** Uncompressed / compressed, for entries over 1 MB uncompressed. */
  maxRatio: 150
}

export class XlsxError extends Error {
  /** 'format': not a readable workbook; 'unsafe': the container itself is dangerous (counts as suspicious). */
  readonly kind: 'format' | 'unsafe'

  constructor(message: string, kind: 'format' | 'unsafe' = 'format') {
    super(message)
    this.kind = kind
  }
}

type ZipEntry = { name: string; method: number; compressedSize: number; size: number; offset: number; flags: number }

const u16 = (b: Uint8Array, at: number) => b[at] | (b[at + 1] << 8)
const u32 = (b: Uint8Array, at: number) => (b[at] | (b[at + 1] << 8) | (b[at + 2] << 16)) + b[at + 3] * 0x1000000

export const isZip = (bytes: Uint8Array) => bytes.length >= 4 && bytes[0] === 0x50 && bytes[1] === 0x4b && bytes[2] === 0x03 && bytes[3] === 0x04

export const unsafeZipPath = (name: string) =>
  !name || name.includes('\\') || name.startsWith('/') || /^[a-z]:/i.test(name) || name.split('/').some(part => part === '..') || name.includes('\0')

/** The zip's central directory, checked against the limits. */
export const readZipEntries = (bytes: Uint8Array): ZipEntry[] => {
  if (!isZip(bytes)) throw new XlsxError("This isn't an Excel workbook (.xlsx).")
  let eocd = -1

  for (let at = bytes.length - 22; at >= Math.max(0, bytes.length - 22 - 65535); at -= 1) {
    if (u32(bytes, at) === 0x06054b50) {
      eocd = at
      break
    }
  }
  if (eocd < 0) throw new XlsxError('The workbook is damaged (no zip directory). Open it in Excel and save it again.')
  const count = u16(bytes, eocd + 10)
  const dirOffset = u32(bytes, eocd + 16)

  if (count === 0xffff || dirOffset === 0xffffffff) throw new XlsxError('The workbook is too large to read (ZIP64). Save a smaller copy.', 'unsafe')
  if (count > XLSX_LIMITS.maxEntries) throw new XlsxError(`The workbook has ${count} parts; the most an import reads is ${XLSX_LIMITS.maxEntries}.`, 'unsafe')

  const entries: ZipEntry[] = []
  let at = dirOffset
  let total = 0

  for (let index = 0; index < count; index += 1) {
    if (at + 46 > bytes.length || u32(bytes, at) !== 0x02014b50) throw new XlsxError('The workbook is damaged (bad zip directory). Open it in Excel and save it again.')
    const flags = u16(bytes, at + 8)
    const method = u16(bytes, at + 10)
    const compressedSize = u32(bytes, at + 20)
    const size = u32(bytes, at + 24)
    const nameLength = u16(bytes, at + 28)
    const extraLength = u16(bytes, at + 30)
    const commentLength = u16(bytes, at + 32)
    const offset = u32(bytes, at + 42)
    const name = new TextDecoder('utf-8').decode(bytes.subarray(at + 46, at + 46 + nameLength))

    at += 46 + nameLength + extraLength + commentLength
    if (unsafeZipPath(name)) throw new XlsxError(`The workbook contains an unsafe file path (${name.slice(0, 80)}).`, 'unsafe')
    if (flags & 1) throw new XlsxError('The workbook is password protected. Remove the password and upload it again.')
    if (compressedSize === 0xffffffff || size === 0xffffffff || offset === 0xffffffff) throw new XlsxError('The workbook is too large to read (ZIP64). Save a smaller copy.', 'unsafe')
    if (method !== 0 && method !== 8) throw new XlsxError('The workbook uses a compression Excel doesn\'t write. Open it in Excel and save it again.')
    if (size > XLSX_LIMITS.maxEntryBytes) throw new XlsxError('A part of the workbook is too large to read.', 'unsafe')
    if (size > 1024 * 1024 && size / Math.max(compressedSize, 1) > XLSX_LIMITS.maxRatio) throw new XlsxError('The workbook is compressed far more than a spreadsheet can be (a zip bomb).', 'unsafe')
    total += size
    if (total > XLSX_LIMITS.maxTotalBytes) throw new XlsxError('The workbook is too large to read once unpacked.', 'unsafe')
    entries.push({ name, method, compressedSize, size, offset, flags })
  }

  return entries
}

/** One entry's bytes, never more than its declared size. */
export const readZipEntry = (bytes: Uint8Array, entry: ZipEntry): Uint8Array => {
  const at = entry.offset

  if (at + 30 > bytes.length || u32(bytes, at) !== 0x04034b50) throw new XlsxError('The workbook is damaged (bad zip entry). Open it in Excel and save it again.')
  const start = at + 30 + u16(bytes, at + 26) + u16(bytes, at + 28)
  const data = bytes.subarray(start, start + entry.compressedSize)

  if (data.length < entry.compressedSize) throw new XlsxError('The workbook is cut short. Upload the whole file.')
  if (entry.method === 0) return data
  try {
    const out = inflateRawSync(data, { maxOutputLength: Math.max(entry.size, 1) })

    if (out.length !== entry.size) throw new XlsxError('The workbook is damaged (a part has the wrong size).')

    return new Uint8Array(out.buffer, out.byteOffset, out.length)
  } catch (error) {
    if (error instanceof XlsxError) throw error
    throw new XlsxError('The workbook is damaged or unpacks larger than it says.', 'unsafe')
  }
}

const decodeXml = (text: string) =>
  text.replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos);/gi, (whole, code: string) => {
    const lower = code.toLowerCase()

    if (lower === 'amp') return '&'
    if (lower === 'lt') return '<'
    if (lower === 'gt') return '>'
    if (lower === 'quot') return '"'
    if (lower === 'apos') return "'"
    const point = lower.startsWith('#x') ? parseInt(lower.slice(2), 16) : parseInt(lower.slice(1), 10)

    return Number.isFinite(point) && point > 0 && point <= 0x10ffff ? String.fromCodePoint(point) : whole
  })

const attr = (tag: string, name: string) => {
  const match = tag.match(new RegExp(`(?:^|\\s)${name}\\s*=\\s*("([^"]*)"|'([^']*)')`))

  return match ? decodeXml(match[2] ?? match[3] ?? '') : null
}

/** The text of an <si> or <is>: every <t>, skipping phonetic runs (<rPh>). */
const richText = (xml: string) =>
  [...xml.replace(/<rPh\b[\s\S]*?<\/rPh>/g, '').matchAll(/<t\b[^>]*>([\s\S]*?)<\/t>|<t\b[^>]*\/>/g)].map(match => decodeXml(match[1] ?? '')).join('')

const BUILTIN_DATE_FORMATS = new Set([14, 15, 16, 17, 18, 19, 20, 21, 22, 27, 30, 36, 45, 46, 47, 50, 57])

const isDateFormatCode = (code: string) => {
  const bare = code
    .replace(/"[^"]*"/g, '')
    .replace(/\\./g, '')
    .replace(/\[[^\]]*\]/g, '')
    .toLowerCase()

  return /[dy]/.test(bare) || (/m/.test(bare) && /[hs]/.test(bare))
}

/** Excel serial date → ISO date. */
export const excelSerialToIso = (serial: number, date1904 = false) => {
  if (!Number.isFinite(serial) || serial < 0) return null
  // 1900 system: day 1 is 1900-01-01 and Excel counts the non-existent 1900-02-29 (serial 60).
  const days = Math.floor(serial)
  const epoch = date1904 ? Date.UTC(1904, 0, 1) : Date.UTC(1899, 11, 31)
  const offset = date1904 ? days : days >= 60 ? days - 1 : days

  if (!date1904 && days === 60) return '1900-02-28'
  const date = new Date(epoch + offset * 86400_000)

  return date.toISOString().slice(0, 10)
}

const numberText = (raw: string) => {
  const number = Number(raw)

  if (!Number.isFinite(number)) return raw

  return String(Number(number.toPrecision(15)))
}

export const columnIndex = (ref: string) => {
  const letters = ref.match(/^[A-Z]+/i)?.[0].toUpperCase() ?? ''
  let index = 0

  for (const letter of letters) index = index * 26 + (letter.charCodeAt(0) - 64)

  return index - 1
}

export type XlsxRisks = { macros: boolean; embeddedObjects: boolean; activeX: boolean; externalLinks: boolean }

export type XlsxWorkbook = {
  sheets: { name: string; hidden: boolean }[]
  sheetName: string
  rows: string[][]
  risks: XlsxRisks
  /** The decompressed parts' bytes, for the signature scan. */
  parts: { name: string; bytes: Uint8Array }[]
}

/**
 * Read a workbook. `sheet` picks a sheet by name; otherwise the first visible one. `maxRows` stops reading early
 * (the import's largest file plus the header).
 */
export const readXlsx = (bytes: Uint8Array, { sheet, maxRows = 50001 }: { sheet?: string | null; maxRows?: number } = {}): XlsxWorkbook => {
  const entries = readZipEntries(bytes)
  const byName = new Map(entries.map(entry => [entry.name, entry]))
  const text = (name: string) => {
    const entry = byName.get(name)

    return entry ? new TextDecoder('utf-8').decode(readZipEntry(bytes, entry)) : null
  }

  const contentTypes = text('[Content_Types].xml')

  if (!contentTypes || !/spreadsheetml|ms-excel/i.test(contentTypes)) throw new XlsxError("This isn't an Excel workbook (.xlsx). Save it from Excel as .xlsx or CSV.")

  const names = entries.map(entry => entry.name.toLowerCase())
  const risks: XlsxRisks = {
    macros: names.some(name => name.endsWith('vbaproject.bin') || name.endsWith('vbadata.xml')) || /macroEnabled|vbaProject/i.test(contentTypes),
    embeddedObjects: names.some(name => name.startsWith('xl/embeddings/')),
    activeX: names.some(name => name.startsWith('xl/activex/')),
    externalLinks: names.some(name => name.startsWith('xl/externallinks/'))
  }

  const workbook = text('xl/workbook.xml')

  if (!workbook) throw new XlsxError('The workbook has no sheets. Open it in Excel and save it again.')
  const date1904 = /<workbookPr\b[^>]*date1904\s*=\s*["'](1|true)["']/i.test(workbook)
  const rels = text('xl/_rels/workbook.xml.rels') ?? ''
  const targets = new Map<string, string>()

  for (const match of rels.matchAll(/<Relationship\b[^>]*>/g)) {
    const id = attr(match[0], 'Id')
    const target = attr(match[0], 'Target')

    if (id && target) targets.set(id, target.startsWith('/') ? target.slice(1) : `xl/${target.replace(/^\.\//, '')}`)
  }

  const sheets = [...workbook.matchAll(/<sheet\b[^>]*>/g)].map(match => ({
    name: attr(match[0], 'name') ?? '',
    hidden: (attr(match[0], 'state') ?? 'visible') !== 'visible',
    path: targets.get(attr(match[0], 'r:id') ?? '') ?? ''
  }))

  if (sheets.length === 0) throw new XlsxError('The workbook has no sheets.')
  const chosen = sheet ? sheets.find(item => item.name === sheet) : (sheets.find(item => !item.hidden) ?? sheets[0])

  if (!chosen) throw new XlsxError(`The workbook has no sheet named "${sheet}".`)
  const sheetXml = text(chosen.path)

  if (sheetXml === null) throw new XlsxError(`The sheet "${chosen.name}" couldn't be read.`)

  const shared = [...(text('xl/sharedStrings.xml') ?? '').matchAll(/<si\b[^>]*>([\s\S]*?)<\/si>|<si\b[^>]*\/>/g)].map(match => richText(match[1] ?? ''))

  const styles = text('xl/styles.xml') ?? ''
  const customFormats = new Map<number, string>()

  for (const match of styles.matchAll(/<numFmt\b[^>]*>/g)) {
    const id = Number(attr(match[0], 'numFmtId'))
    const code = attr(match[0], 'formatCode')

    if (Number.isFinite(id) && code !== null) customFormats.set(id, code)
  }
  const cellXfs = styles.match(/<cellXfs\b[^>]*>([\s\S]*?)<\/cellXfs>/)?.[1] ?? ''
  const dateStyles = [...cellXfs.matchAll(/<xf\b[^>]*?(?:\/>|>)/g)].map(match => {
    const id = Number(attr(match[0], 'numFmtId') ?? 0)

    return BUILTIN_DATE_FORMATS.has(id) || (customFormats.has(id) && isDateFormatCode(customFormats.get(id) as string))
  })

  const rows: string[][] = []
  let nextRow = 1

  for (const rowMatch of sheetXml.matchAll(/<row\b([^>]*?)(?:\/>|>([\s\S]*?)<\/row>)/g)) {
    const rowNumber = Number(attr(rowMatch[1], 'r') ?? nextRow)

    nextRow = rowNumber + 1
    if (rowNumber > maxRows) break
    const cells: string[] = []
    let nextColumn = 0

    for (const cellMatch of (rowMatch[2] ?? '').matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
      const ref = attr(cellMatch[1], 'r')
      const column = ref ? columnIndex(ref) : nextColumn

      nextColumn = column + 1
      const type = attr(cellMatch[1], 't') ?? 'n'
      const style = Number(attr(cellMatch[1], 's') ?? 0)
      const inner = cellMatch[2] ?? ''
      const value = inner.match(/<v\b[^>]*>([\s\S]*?)<\/v>/)?.[1]
      let out = ''

      if (type === 's') out = shared[Number(value)] ?? ''
      else if (type === 'inlineStr') out = richText(inner.match(/<is\b[^>]*>([\s\S]*?)<\/is>/)?.[1] ?? '')
      else if (type === 'str') out = decodeXml(value ?? '')
      else if (type === 'b') out = value === '1' ? 'TRUE' : value === '0' ? 'FALSE' : ''
      else if (type === 'e') out = ''
      else if (value !== undefined && value !== '') {
        const number = Number(value)

        out = dateStyles[style] && Number.isFinite(number) ? (excelSerialToIso(number, date1904) ?? numberText(value)) : numberText(value)
      }

      if (column >= 0 && column < 16384) cells[column] = out
    }
    while (rows.length < rowNumber - 1) rows.push([])
    rows[rowNumber - 1] = Array.from(cells, cell => cell ?? '')
  }

  while (rows.length && rows[rows.length - 1].every(cell => !cell.trim())) rows.pop()

  const parts = entries.filter(entry => entry.size > 0 && entry.size <= 20 * 1024 * 1024).map(entry => ({ name: entry.name, bytes: readZipEntry(bytes, entry) }))

  return { sheets: sheets.map(({ name, hidden }) => ({ name, hidden })), sheetName: chosen.name, rows, risks, parts }
}
