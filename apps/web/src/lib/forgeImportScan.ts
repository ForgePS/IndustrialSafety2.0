/**
 * Import Center (port slice 23c): the malware scan gate every uploaded file passes before it can be mapped.
 * Port of 1.0 packages/imports/src/security (malware.ts, gate.ts; the reference scanner only knew the EICAR test file).
 *
 * Built-in checks (always):
 *   - the EICAR anti-virus test signature anywhere in the file or, for a workbook, in any unpacked part -> infected;
 *   - executables (Windows PE, ELF, Mach-O) or other binary content uploaded as CSV -> suspicious;
 *   - a workbook with macros, embedded objects, ActiveX controls or external links -> suspicious (an import never
 *     needs them, and they are how spreadsheets carry malware);
 *   - an unsafe workbook container (zip bomb, unsafe paths, ZIP64) -> suspicious.
 * ClamAV (when FORGE_CLAMAV_HOST is set; FORGE_CLAMAV_PORT defaults to 3310): the file is streamed to clamd
 * (INSTREAM). A FOUND reply is infected; a timeout, refused connection or unexpected reply is 'failed', which keeps
 * the job closed until a manager reviews it (fail closed).
 *
 * Old Excel (.xls), and anything that is neither CSV text nor an .xlsx workbook, is a format problem, not a verdict.
 */

import { connect } from 'node:net'

import { isZip, readXlsx, XlsxError } from './forgeXlsx.ts'

export type ScanVerdict = 'clean' | 'infected' | 'suspicious' | 'failed'

export type ScanResult = { verdict: ScanVerdict; engine: string; detail: string | null }

export type ImportFileFormat = 'csv' | 'xlsx'

export const BUILTIN_ENGINE = 'forge-builtin-1'

// Assembled at run time so this source file doesn't itself carry the test signature (desktop anti-virus quarantines it).
const EICAR = ['X5O!P%@AP[4\\PZX54(P^)7CC)7}', '$EICAR-STANDARD-ANTIVIRUS', '-TEST-FILE!$H+H*'].join('')
const EICAR_BYTES = new TextEncoder().encode(EICAR)

const indexOfBytes = (haystack: Uint8Array, needle: Uint8Array) => {
  if (needle.length === 0 || haystack.length < needle.length) return -1
  const first = needle[0]
  const last = haystack.length - needle.length

  for (let at = haystack.indexOf(first); at !== -1 && at <= last; at = haystack.indexOf(first, at + 1)) {
    let match = true

    for (let k = 1; k < needle.length; k += 1) {
      if (haystack[at + k] !== needle[k]) {
        match = false
        break
      }
    }
    if (match) return at
  }

  return -1
}

export const hasEicar = (bytes: Uint8Array) => indexOfBytes(bytes, EICAR_BYTES) !== -1

const extensionOf = (fileName: string) => {
  const base = fileName.replace(/\\/g, '/').split('/').pop() ?? fileName
  const dot = base.lastIndexOf('.')

  return dot >= 0 ? base.slice(dot + 1).toLowerCase() : ''
}

const executableKind = (bytes: Uint8Array) => {
  if (bytes[0] === 0x4d && bytes[1] === 0x5a) return 'a Windows program'
  if (bytes[0] === 0x7f && bytes[1] === 0x45 && bytes[2] === 0x4c && bytes[3] === 0x46) return 'a Linux program'
  const magic = ((bytes[0] << 24) | (bytes[1] << 16) | (bytes[2] << 8) | bytes[3]) >>> 0

  if ([0xfeedface, 0xfeedfacf, 0xcefaedfe, 0xcffaedfe, 0xcafebabe].includes(magic)) return 'a macOS program'

  return null
}

/** What the file is, or why it can't be imported. */
export const detectImportFormat = (bytes: Uint8Array, fileName: string): { format: ImportFileFormat } | { problem: string } => {
  const ext = extensionOf(fileName)

  if (bytes.length === 0) return { problem: 'The file is empty.' }
  if (bytes[0] === 0xd0 && bytes[1] === 0xcf && bytes[2] === 0x11 && bytes[3] === 0xe0) {
    return { problem: 'Old Excel files (.xls) can\'t be imported. Save the sheet as .xlsx or CSV and upload that.' }
  }
  if (isZip(bytes)) {
    if (ext === 'xlsm' || ext === 'xltm' || ext === 'xlsb') return { problem: 'Macro-enabled and binary workbooks can\'t be imported. Save the sheet as .xlsx or CSV.' }

    return { format: 'xlsx' }
  }
  if (ext === 'xlsx') return { problem: "The file is named .xlsx but isn't an Excel workbook." }

  return { format: 'csv' }
}

/** The built-in checks. */
export const builtinScan = (bytes: Uint8Array, format: ImportFileFormat): ScanResult => {
  const result = (verdict: ScanVerdict, detail: string | null): ScanResult => ({ verdict, engine: BUILTIN_ENGINE, detail })

  if (hasEicar(bytes)) return result('infected', 'EICAR test signature')
  const program = executableKind(bytes)

  if (program) return result('suspicious', `The file is ${program}, not a spreadsheet`)
  if (format === 'csv') {
    if (bytes.subarray(0, 1024 * 1024).includes(0)) return result('suspicious', 'Binary content in a CSV file')

    return result('clean', null)
  }
  try {
    const workbook = readXlsx(bytes, { maxRows: 1 })

    for (const part of workbook.parts) {
      if (hasEicar(part.bytes)) return result('infected', `EICAR test signature in ${part.name}`)
      const inner = executableKind(part.bytes)

      if (inner) return result('suspicious', `The workbook contains ${inner} (${part.name})`)
    }
    const found = [
      workbook.risks.macros && 'macros',
      workbook.risks.embeddedObjects && 'embedded objects',
      workbook.risks.activeX && 'ActiveX controls',
      workbook.risks.externalLinks && 'links to other workbooks'
    ].filter(Boolean)

    if (found.length) return result('suspicious', `The workbook contains ${found.join(', ')}`)

    return result('clean', null)
  } catch (error) {
    if (error instanceof XlsxError && error.kind === 'unsafe') return result('suspicious', error.message)
    // A damaged workbook isn't malware; reading it for the import reports the problem.
    return result('clean', null)
  }
}

export type ClamdConfig = { host: string; port: number; timeoutMs: number }

export const clamdConfig = (env: Record<string, string | undefined> = process.env): ClamdConfig | null => {
  const host = env.FORGE_CLAMAV_HOST?.trim()

  if (!host) return null
  const port = Number(env.FORGE_CLAMAV_PORT || 3310)
  const timeoutMs = Number(env.FORGE_CLAMAV_TIMEOUT_MS || 30000)

  return { host, port: Number.isInteger(port) && port > 0 ? port : 3310, timeoutMs: Number.isFinite(timeoutMs) && timeoutMs > 0 ? timeoutMs : 30000 }
}

/** Parse a clamd INSTREAM reply ("stream: OK", "stream: Eicar-Signature FOUND", "... ERROR"). */
export const parseClamdReply = (reply: string): ScanResult => {
  const text = reply.replace(/\0/g, '').trim()
  const found = text.match(/^(?:stream|[^:]*):\s*(.+?)\s+FOUND$/)

  if (found) return { verdict: 'infected', engine: 'clamav', detail: found[1].slice(0, 200) }
  if (/:\s*OK$/.test(text)) return { verdict: 'clean', engine: 'clamav', detail: null }

  return { verdict: 'failed', engine: 'clamav', detail: `ClamAV: ${text.slice(0, 200) || 'no reply'}` }
}

/** Stream the file to clamd. Never throws: an unreachable scanner is a 'failed' verdict. */
export const clamdScan = (bytes: Uint8Array, config: ClamdConfig): Promise<ScanResult> =>
  new Promise(resolve => {
    let reply = ''
    let settled = false
    const finish = (result: ScanResult) => {
      if (settled) return
      settled = true
      socket.destroy()
      resolve(result)
    }
    const socket = connect({ host: config.host, port: config.port }, () => {
      socket.write('zINSTREAM\0')
      const chunk = 64 * 1024

      for (let at = 0; at < bytes.length; at += chunk) {
        const part = bytes.subarray(at, Math.min(at + chunk, bytes.length))
        const size = Buffer.alloc(4)

        size.writeUInt32BE(part.length)
        socket.write(size)
        socket.write(part)
      }
      socket.write(Buffer.alloc(4))
    })

    socket.setTimeout(config.timeoutMs, () => finish({ verdict: 'failed', engine: 'clamav', detail: 'ClamAV didn\'t answer in time' }))
    socket.on('data', data => {
      reply += data.toString('utf8')
      if (reply.includes('\0') || reply.includes('\n')) finish(parseClamdReply(reply))
    })
    socket.on('end', () => finish(parseClamdReply(reply)))
    socket.on('error', error => finish({ verdict: 'failed', engine: 'clamav', detail: `ClamAV unavailable (${(error as NodeJS.ErrnoException).code || 'error'})` }))
  })

const SEVERITY: Record<ScanVerdict, number> = { clean: 0, failed: 1, suspicious: 2, infected: 3 }

/** Built-in checks, then ClamAV when configured; the worse verdict wins. */
export const scanImportFile = async (bytes: Uint8Array, format: ImportFileFormat, config: ClamdConfig | null = clamdConfig()): Promise<ScanResult> => {
  const builtin = builtinScan(bytes, format)

  if (!config || builtin.verdict === 'infected') return builtin
  const clam = await clamdScan(bytes, config)
  const worse = SEVERITY[clam.verdict] > SEVERITY[builtin.verdict] ? clam : builtin

  return { verdict: worse.verdict, engine: `${BUILTIN_ENGINE}+clamav`, detail: worse.detail }
}
