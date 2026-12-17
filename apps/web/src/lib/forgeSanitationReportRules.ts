import { zonedTimeToUtc } from './forgeReportRules.ts'

/**
 * Port slice 30d: the rules behind Sanitation's CSV exports, audit package and emailed inspection PDFs, kept free of
 * server code so they can be unit tested.
 */

/**
 * What can be exported, in the order the Reports page lists them. `dated` names the column a date range filters on;
 * kinds without one (lists, not events) ignore the range. `companyWide` kinds have no location.
 */
export const EXPORT_KINDS = {
  inspections: { label: 'Inspections', dated: 'started_at' },
  findings: { label: 'Findings', dated: 'created_at' },
  dust: { label: 'Dust measurements', dated: 'measured_at' },
  tasks: { label: 'Cleaning tasks', dated: 'due_at' },
  schedule: { label: 'Master sanitation schedule', dated: null },
  spills: { label: 'Spills', dated: 'reported_at' },
  concerns: { label: 'Concern reports', dated: 'reported_at' },
  pest_checks: { label: 'Pest checks', dated: 'observed_at' },
  pest_devices: { label: 'Pest devices', dated: null },
  samples: { label: 'Environmental samples', dated: 'collected_at' },
  air: { label: 'Compressed-air requests', dated: 'planned_at' },
  chemicals: { label: 'Sanitation chemicals', dated: null, companyWide: true }
} as const satisfies Record<string, { label: string; dated: string | null; companyWide?: boolean }>

export type ExportKind = keyof typeof EXPORT_KINDS

export const isExportKind = (value: unknown): value is ExportKind => typeof value === 'string' && Object.hasOwn(EXPORT_KINDS, value)

/** The most rows one CSV holds, and one audit package section. */
export const MAX_EXPORT_ROWS = 5000
export const MAX_AUDIT_ROWS = 500

/** The longest date range a report covers. */
export const MAX_RANGE_DAYS = 366

/** The audit package's sections: 1.0's eight (inspections, findings, dust, spills, pests, cleaning, schedule, chemicals) and 2.0's concerns, samples and compressed air. */
export const AUDIT_SECTIONS: ExportKind[] = ['inspections', 'findings', 'dust', 'tasks', 'schedule', 'spills', 'concerns', 'pest_checks', 'samples', 'air', 'chemicals']

/** The sections asked for, in package order; nothing asked for means all of them. */
export const auditSections = (asked: readonly string[] | null | undefined): ExportKind[] => {
  const wanted = new Set((asked || []).map(item => String(item).trim()).filter(Boolean))

  return wanted.size ? AUDIT_SECTIONS.filter(kind => wanted.has(kind)) : [...AUDIT_SECTIONS]
}

const DAY = /^(\d{4})-(\d{2})-(\d{2})$/

const dayParts = (value: string) => {
  const match = DAY.exec(value)

  if (!match) return null
  const [year, month, day] = [Number(match[1]), Number(match[2]), Number(match[3])]
  const check = new Date(Date.UTC(year, month - 1, day))

  return check.getUTCFullYear() === year && check.getUTCMonth() === month - 1 && check.getUTCDate() === day ? { year, month, day } : null
}

export type ReportRange = { from: string; to: string; start: string; end: string }

/**
 * A from/to date range (YYYY-MM-DD, both days included) read in the company's time zone, as instants: `start` is
 * midnight at the start of `from`, `end` midnight after `to` (exclusive). Blank on both sides is no range; when
 * `required`, both are needed.
 */
export const parseReportRange = (
  fromValue: string | null | undefined,
  toValue: string | null | undefined,
  timeZone: string,
  required = false
): { range: ReportRange | null; error: string | null } => {
  const from = String(fromValue || '').trim()
  const to = String(toValue || '').trim()

  if (!from && !to) return required ? { range: null, error: 'Choose the dates the report covers.' } : { range: null, error: null }
  if (!from || !to) return { range: null, error: 'Choose both a start and an end date.' }
  const a = dayParts(from)
  const b = dayParts(to)

  if (!a || !b) return { range: null, error: 'Enter the dates as YYYY-MM-DD.' }
  const days = (Date.UTC(b.year, b.month - 1, b.day) - Date.UTC(a.year, a.month - 1, a.day)) / 86_400_000

  if (days < 0) return { range: null, error: 'The end date is before the start date.' }
  if (days + 1 > MAX_RANGE_DAYS) return { range: null, error: `Choose ${MAX_RANGE_DAYS} days or fewer.` }
  const after = new Date(Date.UTC(b.year, b.month - 1, b.day + 1))

  return {
    range: {
      from,
      to,
      start: zonedTimeToUtc(a.year, a.month, a.day, 0, timeZone).toISOString(),
      end: zonedTimeToUtc(after.getUTCFullYear(), after.getUTCMonth() + 1, after.getUTCDate(), 0, timeZone).toISOString()
    },
    error: null
  }
}

/** An instant as YYYY-MM-DD HH:mm in the company's time zone, for exports and the audit package; blank when unset. */
export const reportDateTime = (value: string | null | undefined, timeZone: string) => {
  if (!value) return ''
  const instant = new Date(value)

  if (Number.isNaN(instant.getTime())) return ''

  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-US', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
      .formatToParts(instant)
      .map(part => [part.type, part.value])
  )

  return `${parts.year}-${parts.month}-${parts.day} ${parts.hour}:${parts.minute}`
}

export const yesNo = (value: unknown) => (value ? 'Yes' : 'No')

/** A file name for an export:sanitation-<kind>[-<from>-to-<to>]-<today>.csv. */
export const exportFileName = (kind: ExportKind, today: string, range: ReportRange | null) =>
  `sanitation-${kind.replace(/_/g, '-')}${range ? `-${range.from}-to-${range.to}` : ''}-${today}.csv`

// ---------------------------------------------------------------------------
// Emailed inspection PDFs
// ---------------------------------------------------------------------------

/** The most people one inspection PDF is emailed to, as in 1.0. */
export const MAX_PDF_RECIPIENTS = 25

/** The largest PDF that is emailed (most providers refuse more). */
export const MAX_PDF_BYTES = 20 * 1024 * 1024

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/** The chosen people: unique ids, at least one and at most MAX_PDF_RECIPIENTS. */
export const pickRecipients = (values: readonly unknown[] | null | undefined): { ids: string[]; error: string | null } => {
  const ids = [...new Set((values || []).map(value => String(value ?? '').trim().toLowerCase()).filter(value => UUID.test(value)))]

  if (!ids.length) return { ids, error: 'Choose at least one person to send it to.' }
  if (ids.length > MAX_PDF_RECIPIENTS) return { ids, error: `Choose no more than ${MAX_PDF_RECIPIENTS} people.` }

  return { ids, error: null }
}

const EMAIL = /^[^\s@<>()[\],;:"]+@[^\s@<>()[\],;:"]+\.[^\s@<>()[\],;:"]+$/

/**
 * Who gets the PDF: each chosen person with a usable email address once (the same address twice is sent once), and
 * the people skipped with why.
 */
export const resolveRecipients = (ids: readonly string[], people: readonly { id: string; name: string; email: string | null }[]) => {
  const byId = new Map(people.map(person => [person.id.toLowerCase(), person]))
  const send: { id: string; name: string; email: string }[] = []
  const skipped: { id: string; name: string | null; reason: string }[] = []
  const seen = new Set<string>()

  for (const id of ids) {
    const person = byId.get(id.toLowerCase())

    if (!person) {
      skipped.push({ id, name: null, reason: 'Not found' })
      continue
    }

    const email = String(person.email || '').trim()

    if (!EMAIL.test(email)) {
      skipped.push({ id, name: person.name, reason: 'No email address on file' })
      continue
    }

    if (seen.has(email.toLowerCase())) continue
    seen.add(email.toLowerCase())
    send.push({ id: person.id, name: person.name, email })
  }

  return { send, skipped }
}

/** The PDF's file name: the inspection number, made safe. */
export const inspectionPdfFileName = (inspectionNumber: string) =>
  `${(inspectionNumber || 'sanitation-inspection').replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^[-.]+|[-.]+$/g, '') || 'sanitation-inspection'}.pdf`

export const escapeHtml = (value: string) =>
  value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;')

/** The email that carries the PDF: subject, plain text and HTML, with the sender's note (up to 2000 characters). */
export const inspectionEmailContent = ({
  companyName,
  senderName,
  inspectionNumber,
  title,
  place,
  compliance,
  score,
  fileName,
  note
}: {
  companyName: string
  senderName: string
  inspectionNumber: string
  title: string
  place: string
  compliance: string
  score: number | null
  fileName: string
  note: string | null | undefined
}) => {
  const cleanNote = String(note || '').trim().slice(0, 2000)

  const facts: [string, string][] = (
    [
      ['Inspection', inspectionNumber],
      ['Location', place],
      ['Result', compliance],
      ['Score', score === null || !Number.isFinite(score) ? '' : `${Math.round(score)}%`]
    ] as [string, string][]
  ).filter(([, value]) => value)

  const intro = `A completed sanitation inspection report from ${companyName || 'Forge'} is attached as a PDF${senderName ? `, sent by ${senderName}` : ''}.`
  const subject = `Sanitation inspection report: ${inspectionNumber || title}`

  const text = [intro, title, ...facts.map(([key, value]) => `${key}: ${value}`), cleanNote ? `\n${cleanNote}` : '', `Attachment: ${fileName}`]
    .filter(Boolean)
    .join('\n')

  const html = [
    `<p>${escapeHtml(intro)}</p>`,
    `<p><strong>${escapeHtml(title)}</strong></p>`,
    facts.length ? `<ul>${facts.map(([key, value]) => `<li><strong>${escapeHtml(key)}:</strong> ${escapeHtml(value)}</li>`).join('')}</ul>` : '',
    cleanNote ? `<p style="white-space:pre-wrap;border-left:3px solid #d1d5db;padding-left:10px">${escapeHtml(cleanNote)}</p>` : '',
    `<p style="color:#6b7280;font-size:12px">Attachment: ${escapeHtml(fileName)}</p>`
  ].join('')

  return { subject, text, html, note: cleanNote }
}

/** What the inspection's activity says after sending: who got it and who it could not reach. */
export const emailedMessage = (sent: readonly string[], failed: readonly string[]) =>
  [sent.length ? `PDF emailed to ${sent.join(', ')}.` : '', failed.length ? `Could not be sent to ${failed.join(', ')}.` : ''].filter(Boolean).join(' ') ||
  'PDF not emailed.'
