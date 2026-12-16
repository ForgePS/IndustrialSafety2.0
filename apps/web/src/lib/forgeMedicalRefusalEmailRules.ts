/**
 * Emailing a completed Medical Evaluation / Treatment Refusal Acknowledgment from its incident. Pure, with no
 * imports, so it can be unit tested with `node --experimental-strip-types`.
 *
 * The form goes as a PDF attachment (forgeMedicalRefusalPdf.ts) through 2.0's email adapter (forgeNotifications.ts),
 * the way workers' comp case forms are emailed. The message body carries no medical details, only the incident number.
 */

export const MEDICAL_REFUSAL_EMAIL_MAX_RECIPIENTS = 5
export const MEDICAL_REFUSAL_EMAIL_NOTE_MAX = 1000

const EMAIL_PATTERN = /^[^\s@<>(),;:"]+@[^\s@<>(),;:"]+\.[A-Za-z]{2,}$/

/** Addresses typed into one box, separated by commas, semicolons or spaces: lower-cased, once each. */
export const parseMedicalRefusalRecipients = (raw: string) => {
  const valid: string[] = []
  const invalid: string[] = []

  for (const part of String(raw || '').split(/[\s,;]+/)) {
    const email = part.trim().toLowerCase()

    if (!email) continue
    if (!EMAIL_PATTERN.test(email) || email.length > 254) invalid.push(email)
    else if (!valid.includes(email)) valid.push(email)
  }

  return { valid, invalid }
}

/** The first problem with the typed addresses, or null. */
export const medicalRefusalRecipientsError = (parsed: { valid: string[]; invalid: string[] }) => {
  if (parsed.invalid.length) return `Not a valid email address: ${parsed.invalid.slice(0, 3).join(', ')}`
  if (!parsed.valid.length) return 'Enter an email address.'
  if (parsed.valid.length > MEDICAL_REFUSAL_EMAIL_MAX_RECIPIENTS) return `Send to ${MEDICAL_REFUSAL_EMAIL_MAX_RECIPIENTS} addresses or fewer.`

  return null
}

/** Attachment name, e.g. "INC-2026-000012 Medical Refusal Acknowledgment.pdf". */
export const medicalRefusalFileName = (incidentNumber: string) =>
  `${String(incidentNumber || 'Incident').replace(/[^A-Za-z0-9-]+/g, '-').replace(/^-+|-+$/g, '') || 'Incident'} Medical Refusal Acknowledgment.pdf`

export const MEDICAL_REFUSAL_EMAIL_NOTICE =
  'This attachment is a confidential employee medical record. If you received it in error, delete it and tell the sender.'

/** Subject and plain-text body. The sender's note comes first, as they wrote it. */
export const medicalRefusalEmailContent = ({
  organizationName,
  incidentNumber,
  senderName,
  note
}: {
  organizationName: string
  incidentNumber: string
  senderName: string
  note: string
}) => {
  const cleanNote = String(note || '').trim().slice(0, MEDICAL_REFUSAL_EMAIL_NOTE_MAX)
  const subject = `${organizationName}: Medical refusal acknowledgment for incident ${incidentNumber}`.slice(0, 200)

  const text = [
    cleanNote,
    `${senderName || 'A Forge user'} sent you the signed Medical Evaluation / Treatment Refusal Acknowledgment for incident ${incidentNumber}. It is attached as a PDF.`,
    MEDICAL_REFUSAL_EMAIL_NOTICE
  ]
    .filter(Boolean)
    .join('\n\n')

  return { subject, text, note: cleanNote }
}
