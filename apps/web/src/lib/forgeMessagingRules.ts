/**
 * Port slice 26: Messaging rules (conversations, files, announcements, text messages and consent). Pure and
 * self-contained (no "@/" imports) so the unit tests can load it directly. The SQL functions in
 * 20261205100000_s26_messaging.sql enforce the same rules again.
 */

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

const isUuid = (value: unknown): value is string => typeof value === 'string' && UUID.test(value)
const uuids = (value: unknown) => [...new Set((Array.isArray(value) ? value : []).filter(isUuid))]
const text = (value: unknown) => (typeof value === 'string' ? value.replace(/\r\n/g, '\n').trim() : '')
const line = (value: unknown) => text(value).replace(/\s+/g, ' ')

// ---------------------------------------------------------------------------
// Conversations
// ---------------------------------------------------------------------------

export const MAX_BODY = 8000
export const MAX_GROUP = 200
export const MAX_LINKS = 5
export const MAX_FILES = 10
export const PAGE_SIZE = 100

/** The people in a conversation, for a title: a group's own name, or the other person's. */
export const threadTitle = (thread: { thread_type: string; title: string | null }, others: string[]) => {
  if (thread.title) return thread.title
  if (!others.length) return 'Conversation'
  if (thread.thread_type === 'direct' || others.length <= 3) return others.join(', ')

  return others.slice(0, 3).join(', ') + ` +${others.length - 3}`
}

/** A one-line preview of a message. A removed message never shows its text. */
export const messagePreview = (message: { body: string; removed_at?: string | null; links?: string[]; files?: number }, max = 160) => {
  if (message.removed_at) return 'Message removed'
  const body = line(message.body)

  if (body) return body.length > max ? body.slice(0, max - 1).trimEnd() + '…' : body
  if (message.files) return message.files === 1 ? 'Shared a file' : `Shared ${message.files} files`

  return message.links?.length ? 'Shared a link' : ''
}

export type MessageInput = { clientKey: string; body: string; links: string[]; replyToId: string | null; attachmentIds: string[] }

/** An http(s) address, or null. Anything else (javascript:, data:) must never become a link. */
export const safeLink = (value: unknown) => {
  const raw = text(value)

  if (!raw || raw.length > 2000 || /\s/.test(raw)) return null

  try {
    const url = new URL(raw)

    return url.protocol === 'http:' || url.protocol === 'https:' ? raw : null
  } catch {
    return null
  }
}

export const cleanMessage = (raw: Record<string, unknown>): MessageInput | { error: string } => {
  if (!isUuid(raw.clientKey)) return { error: 'Reload the page and try again.' }
  const body = text(raw.body)

  if (body.length > MAX_BODY) return { error: 'Keep the message to 8,000 characters.' }
  const given = (Array.isArray(raw.links) ? raw.links : []).map(text).filter(Boolean)
  const links = [...new Set(given)].map(safeLink)

  if (links.some(link => link === null)) return { error: 'Links must start with http:// or https://.' }
  if (links.length > MAX_LINKS) return { error: `Add at most ${MAX_LINKS} links.` }
  const attachmentIds = uuids(raw.attachmentIds)

  if (attachmentIds.length > MAX_FILES) return { error: `Add at most ${MAX_FILES} files.` }
  if (!body && !links.length && !attachmentIds.length) return { error: 'Write a message, or add a file or link.' }
  if (raw.replyToId && !isUuid(raw.replyToId)) return { error: 'The message you are replying to was not found.' }

  return { clientKey: raw.clientKey, body, links: links as string[], replyToId: (raw.replyToId as string) || null, attachmentIds }
}

/** Splits text into plain parts and http(s) links, so links can be shown without HTML. */
export const linkParts = (value: string) => {
  const parts: { text: string; href: string | null }[] = []
  let last = 0

  for (const match of value.matchAll(/https?:\/\/[^\s<>"']+/gi)) {
    // Punctuation at the end belongs to the sentence, not the link.
    const url = match[0].replace(/[.,;:!?)\]]+$/, '')
    const start = match.index as number

    if (!safeLink(url)) continue
    if (start > last) parts.push({ text: value.slice(last, start), href: null })
    parts.push({ text: url, href: url })
    last = start + url.length
  }

  if (last < value.length) parts.push({ text: value.slice(last), href: null })

  return parts
}

// ---------------------------------------------------------------------------
// Files
// ---------------------------------------------------------------------------

export const MAX_FILE_BYTES = 26_214_400

/**
 * Allowed files by extension. The type always comes from here, never from the browser. Only raster images and PDFs
 * open in the browser; the rest download. SVG and HTML are left out because they can run script.
 */
const FILE_TYPES: Record<string, { mime: string; inline: boolean }> = {
  jpg: { mime: 'image/jpeg', inline: true },
  jpeg: { mime: 'image/jpeg', inline: true },
  png: { mime: 'image/png', inline: true },
  gif: { mime: 'image/gif', inline: true },
  webp: { mime: 'image/webp', inline: true },
  pdf: { mime: 'application/pdf', inline: true },
  doc: { mime: 'application/msword', inline: false },
  docx: { mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', inline: false },
  xls: { mime: 'application/vnd.ms-excel', inline: false },
  xlsx: { mime: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', inline: false },
  ppt: { mime: 'application/vnd.ms-powerpoint', inline: false },
  pptx: { mime: 'application/vnd.openxmlformats-officedocument.presentationml.presentation', inline: false },
  txt: { mime: 'text/plain', inline: false },
  csv: { mime: 'text/csv', inline: false },
  zip: { mime: 'application/zip', inline: false }
}

export const FILE_ACCEPT = Object.keys(FILE_TYPES).map(ext => '.' + ext).join(',')

const startsWith = (bytes: Uint8Array, signature: number[], at = 0) => signature.every((byte, index) => bytes[at + index] === byte)
const ascii = (value: string) => [...value].map(char => char.charCodeAt(0))

/** Whether a file's first bytes match its type. */
const matchesType = (mime: string, bytes: Uint8Array) => {
  switch (mime) {
    case 'image/jpeg':
      return startsWith(bytes, [0xff, 0xd8, 0xff])
    case 'image/png':
      return startsWith(bytes, [0x89, 0x50, 0x4e, 0x47])
    case 'image/gif':
      return startsWith(bytes, ascii('GIF8'))
    case 'image/webp':
      return startsWith(bytes, ascii('RIFF')) && startsWith(bytes, ascii('WEBP'), 8)
    case 'application/pdf':
      return startsWith(bytes, ascii('%PDF-'))
    case 'application/msword':
    case 'application/vnd.ms-excel':
    case 'application/vnd.ms-powerpoint':
      return startsWith(bytes, [0xd0, 0xcf, 0x11, 0xe0])
    case 'text/plain':
    case 'text/csv':
      return !bytes.slice(0, 1024).includes(0)
    default:
      return startsWith(bytes, [0x50, 0x4b])
  }
}

/** Checks an uploaded file by name, size and first bytes. */
export const checkFile = (rawName: string, bytes: Uint8Array): { name: string; mime: string } | { error: string } => {
  const name =
    [...rawName]
      .filter(char => char.charCodeAt(0) >= 32 && char.charCodeAt(0) !== 127)
      .join('')
      .replace(/[\\/]/g, '_')
      .trim()
      .slice(-200) || 'file'

  const type = FILE_TYPES[name.includes('.') ? name.split('.').pop()!.toLowerCase() : '']

  if (!type) return { error: "That type of file can't be shared." }
  if (bytes.byteLength < 1) return { error: 'The file is empty.' }
  if (bytes.byteLength > MAX_FILE_BYTES) return { error: 'Each file must be 25 MB or less.' }
  if (!matchesType(type.mime, bytes)) return { error: "The file's contents don't match its name." }

  return { name, mime: type.mime }
}

/** Whether a stored file may open in the browser. Everything else downloads. */
export const opensInline = (mime: string) => Object.values(FILE_TYPES).some(type => type.mime === mime && type.inline)

// ---------------------------------------------------------------------------
// Audiences: saved groups, and who can send where
// ---------------------------------------------------------------------------

/** Same shape as Audience in forgeEmergencyRules.ts, which resolves it to people. */
export type MsgAudience = { scope: 'company' | 'targeted'; locationIds: string[]; departmentIds: string[]; personnelIds: string[] }
export type SavedGroup = { location_ids: string[]; department_ids: string[]; personnel_ids: string[] }

const union = (a: string[], b: string[]) => [...new Set([...a, ...b])]

/** Adds saved groups to an audience. A company-wide audience already includes everyone in them. */
export const withGroups = (audience: MsgAudience, groups: SavedGroup[]): MsgAudience => {
  if (audience.scope === 'company') return audience

  return groups.reduce<MsgAudience>(
    (all, group) => ({
      scope: 'targeted',
      locationIds: union(all.locationIds, group.location_ids),
      departmentIds: union(all.departmentIds, group.department_ids),
      personnelIds: union(all.personnelIds, group.personnel_ids)
    }),
    audience
  )
}

/**
 * A location-scoped sender (a list) reaches only their own locations. Departments and people can be at other sites,
 * so only someone with the whole company (null) can send to them. Check the audience after its groups are added.
 */
export const announceScopeProblem = (audience: MsgAudience, locations: string[] | null) => {
  if (locations === null) return null
  if (audience.scope === 'company') return 'You can only send announcements to your own locations, not the whole company.'
  if (audience.departmentIds.length || audience.personnelIds.length) return 'Departments and people can only be added by someone who can send to the whole company.'
  if (!audience.locationIds.length) return 'Pick one or more of your locations.'

  return audience.locationIds.every(id => locations.includes(id)) ? null : 'You can only send announcements to your own locations.'
}

export type GroupInput = { name: string; description: string | null; locationIds: string[]; departmentIds: string[]; personnelIds: string[] }

export const cleanGroup = (raw: Record<string, unknown>): GroupInput | { error: string } => {
  const name = line(raw.name)
  const description = text(raw.description)
  const group = { name, description: description || null, locationIds: uuids(raw.locationIds), departmentIds: uuids(raw.departmentIds), personnelIds: uuids(raw.personnelIds) }

  if (!name) return { error: 'Name the group.' }
  if (name.length > 120) return { error: 'Keep the name to 120 characters.' }
  if (description.length > 500) return { error: 'Keep the description to 500 characters.' }
  if (!group.locationIds.length && !group.departmentIds.length && !group.personnelIds.length) return { error: 'Pick at least one location, department or person.' }

  return group
}

// ---------------------------------------------------------------------------
// Announcements
// ---------------------------------------------------------------------------

export const ANNOUNCEMENT_STATUS_LABELS: Record<string, string> = { draft: 'Draft', scheduled: 'Scheduled', sent: 'Sent', canceled: 'Canceled' }

export type TemplateInput = { name: string; title: string; body: string; requireAck: boolean }

const titleAndBody = (raw: Record<string, unknown>) => {
  const title = line(raw.title)
  const body = text(raw.body)

  if (!title) return { error: 'Write a title.' }
  if (title.length > 150) return { error: 'Keep the title to 150 characters.' }
  if (!body) return { error: 'Write the message.' }
  if (body.length > MAX_BODY) return { error: 'Keep the message to 8,000 characters.' }

  return { title, body }
}

export const cleanTemplate = (raw: Record<string, unknown>): TemplateInput | { error: string } => {
  const name = line(raw.name)

  if (!name) return { error: 'Name the template.' }
  if (name.length > 120) return { error: 'Keep the name to 120 characters.' }
  const message = titleAndBody(raw)

  return 'error' in message ? { error: message.error as string } : { name, ...message, requireAck: raw.requireAck === true }
}

export type AnnouncementInput = {
  title: string
  body: string
  priority: 'normal' | 'important'
  groupIds: string[]
  sendEmail: boolean
  sendSms: boolean
  smsText: string | null
  requireAck: boolean
  ackDueAt: string | null
  expiresAt: string | null
}

const when = (value: unknown) => {
  if (value === undefined || value === null || value === '') return null
  const parsed = new Date(String(value))

  return Number.isNaN(parsed.getTime()) ? undefined : parsed.toISOString()
}

/** Checks everything but the audience (cleanAudience in forgeEmergencyRules.ts does that). Times arrive as instants. */
export const cleanAnnouncement = (raw: Record<string, unknown>, now = new Date()): AnnouncementInput | { error: string } => {
  const message = titleAndBody(raw)

  if ('error' in message) return { error: message.error as string }
  const sendSms = raw.sendSms === true
  const smsText = line(raw.smsText)

  if (sendSms && !smsText) return { error: 'Write the text message.' }
  if (smsText.length > 320) return { error: 'Keep the text message to 320 characters.' }
  const requireAck = raw.requireAck === true
  const ackDueAt = requireAck ? when(raw.ackDueAt) : null
  const expiresAt = when(raw.expiresAt)

  if (ackDueAt === undefined || expiresAt === undefined) return { error: 'Enter a valid date and time.' }
  if (ackDueAt && Date.parse(ackDueAt) <= now.getTime()) return { error: 'The acknowledgment must be due in the future.' }
  if (expiresAt && Date.parse(expiresAt) <= now.getTime()) return { error: 'It must expire in the future.' }
  if (ackDueAt && expiresAt && Date.parse(ackDueAt) > Date.parse(expiresAt)) return { error: 'The acknowledgment must be due before the announcement expires.' }

  return {
    ...message,
    priority: raw.priority === 'important' ? 'important' : 'normal',
    groupIds: uuids(raw.groupIds),
    sendEmail: raw.sendEmail !== false,
    sendSms,
    smsText: sendSms ? smsText : null,
    requireAck,
    ackDueAt,
    expiresAt
  }
}

export type PublishRecipient = { user_id: string | null; personnel_id: string | null; name: string; location_id: string | null }

/**
 * The list forge_msg_announcement_publish takes: everyone with an account, plus (when it is texted) active employees without
 * a working one. The database keeps the second kind only if their consent covers it.
 */
export const publishRecipients = (
  recipients: { userId: string; personnelId: string | null; name: string; locationId: string | null }[],
  exclusions: { personnelId: string; name: string; reason: string }[],
  sendSms: boolean
): PublishRecipient[] => [
  ...recipients.map(person => ({ user_id: person.userId, personnel_id: person.personnelId, name: person.name, location_id: person.locationId })),
  ...(sendSms ? exclusions.filter(person => person.reason === 'no_account' || person.reason === 'not_member').map(person => ({ user_id: null, personnel_id: person.personnelId, name: person.name, location_id: null })) : [])
]

/** Read and acknowledgment totals. People reached only by text can't open it, so they aren't counted as unread. */
export const readSummary = (recipients: { user_id: string | null; read_at: string | null; acknowledged_at: string | null }[]) => {
  const online = recipients.filter(person => person.user_id)
  const read = online.filter(person => person.read_at).length
  const acknowledged = online.filter(person => person.acknowledged_at).length

  return { total: recipients.length, online: online.length, textOnly: recipients.length - online.length, read, acknowledged, ackPercent: online.length ? Math.round((acknowledged / online.length) * 100) : 0 }
}

// ---------------------------------------------------------------------------
// Text messages and consent
// ---------------------------------------------------------------------------

export type SmsPurpose = 'emergency' | 'announcements'

/**
 * What a person signs, by purpose. The emergency wording is 1.0's, unchanged. Each consent row keeps the wording and
 * version that were signed, so change the version whenever the wording changes.
 */
export const SMS_CONSENTS: Record<SmsPurpose, { label: string; version: string; text: string }> = {
  emergency: {
    label: 'Emergency and safety alerts',
    version: '2026-09-v1',
    text: [
      'I authorize transactional emergency and safety SMS alerts (evacuation, shelter-in-place, severe weather, all-clear, and drills) to the SMS Notification number shown below.',
      'Message frequency varies with emergencies. Message and data rates may apply. Reply STOP to cancel or HELP for help at any time.',
      'Terms: https://forgepublicsafety.com/terms — Privacy: https://forgepublicsafety.com/privacy'
    ].join('\n\n')
  },
  announcements: {
    label: 'Company announcements',
    version: '2026-12-announcements-v1',
    text: [
      'I authorize my company to send company announcements by SMS to the mobile number shown below. Consent is optional and is not a condition of employment.',
      'Message frequency varies. Message and data rates may apply. Reply STOP to cancel or HELP for help at any time.',
      'Terms: https://forgepublicsafety.com/terms — Privacy: https://forgepublicsafety.com/privacy'
    ].join('\n\n')
  }
}

export const isSmsPurpose = (value: unknown): value is SmsPurpose => value === 'emergency' || value === 'announcements'

export const SMS_REASON_LABELS: Record<string, string> = {
  not_active: 'Not an active employee',
  no_phone: 'No valid mobile number',
  no_consent: "Hasn't consented",
  revoked: 'Opted out',
  phone_changed: 'Number changed since consent'
}

/** Same as forge_sms_e164: 10-digit numbers are US numbers. Null when it isn't a phone number. */
export const toE164 = (value: unknown) => {
  const raw = text(value)
  const digits = raw.replace(/\D/g, '')
  const phone = raw.startsWith('+') ? '+' + digits : digits.length === 10 ? '+1' + digits : digits.length === 11 && digits.startsWith('1') ? '+' + digits : ''

  return /^\+[1-9][0-9]{9,14}$/.test(phone) ? phone : null
}

/** A number with all but its last four digits hidden, for lists. */
export const maskPhone = (phone: string | null) => (phone ? '•••-•••-' + phone.slice(-4) : '')

const GSM_BASIC = new Set(
  '@£$¥èéùìòÇ\nØø\rÅåΔ_ΦΓΛΩΠΨΣΘΞÆæßÉ !"#¤%&\'()*+,-./0123456789:;<=>?¡ABCDEFGHIJKLMNOPQRSTUVWXYZÄÖÑÜ§¿abcdefghijklmnopqrstuvwxyzäöñüà'
)

const GSM_DOUBLE = new Set('^{}\\[~]|€\f')

/** How many parts a text is billed as. Characters outside the GSM alphabet (like emoji or curly quotes) shrink the parts. */
export const smsParts = (value: string) => {
  const chars = [...value]
  const gsm = chars.every(char => GSM_BASIC.has(char) || GSM_DOUBLE.has(char))
  const length = gsm ? chars.reduce((sum, char) => sum + (GSM_DOUBLE.has(char) ? 2 : 1), 0) : value.length
  const [single, multi] = gsm ? [160, 153] : [70, 67]

  return { length, parts: length === 0 ? 0 : length <= single ? 1 : Math.ceil(length / multi), gsm }
}

/** Emergency texts stop being useful quickly. An all-clear stays useful longer. */
export const EMERGENCY_SMS_MINUTES = { issued: 120, update: 120, all_clear: 720 }

export const emergencySmsExpiry = (kind: keyof typeof EMERGENCY_SMS_MINUTES, now = new Date()) => new Date(now.getTime() + EMERGENCY_SMS_MINUTES[kind] * 60_000).toISOString()

/** The text for an emergency step. The notice title already says [DRILL], UPDATE or ALL CLEAR, so it comes first. */
export const emergencySmsText = (company: string, notice: { title: string; body: string }) => {
  const name = line(company).slice(0, 60)
  const start = notice.title.startsWith('[DRILL]') ? `[DRILL] ${name}: ${notice.title.slice(7).trim()}` : `${name}: ${notice.title}`

  // This line asks people to open the alert, which someone without an account can't do.
  const body = notice.body.replace(/\n*Open the alert and tell us if you're safe\.$/, '')
  const full = `${start}\n${body}`

  return full.length > 600 ? full.slice(0, 597).trimEnd() + '...' : full
}

export type ConsentInput = { purpose: SmsPurpose; action: 'authorized' | 'revoked'; signatureName: string | null; evidenceNote: string | null }

/** Checks a consent form. The server adds the wording and version itself; they never come from the browser. */
export const cleanConsent = (raw: Record<string, unknown>, method: 'self' | 'admin'): ConsentInput | { error: string } => {
  if (!isSmsPurpose(raw.purpose)) return { error: 'Choose what the texts are for.' }
  if (raw.action === 'revoked') return { purpose: raw.purpose, action: 'revoked', signatureName: null, evidenceNote: text(raw.evidenceNote).slice(0, 1000) || null }
  if (raw.action !== 'authorized') return { error: 'Choose whether to turn texts on or off.' }
  if (raw.agreed !== true) return { error: method === 'self' ? 'Check the box to agree.' : 'Confirm that the person signed this wording.' }
  const signatureName = line(raw.signatureName)
  const evidenceNote = text(raw.evidenceNote)

  if (signatureName.length < 2) return { error: method === 'self' ? 'Type your full name to sign.' : 'Enter the name on the signed form.' }
  if (signatureName.length > 200) return { error: 'Keep the name to 200 characters.' }
  if (method === 'admin' && !evidenceNote) return { error: 'Say where the signed form is kept.' }
  if (evidenceNote.length > 1000) return { error: 'Keep the note to 1,000 characters.' }

  return { purpose: raw.purpose, action: 'authorized', signatureName, evidenceNote: evidenceNote || null }
}
