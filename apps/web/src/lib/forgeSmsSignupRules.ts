/**
 * Emergency text alert sign-up from a QR sticker (Forge 1.0's Emergency SMS Alerts signup,
 * apps/platform-api/src/modules/industrial/sms-signup.ts). Pure: shared by the scan page, its server action and the
 * tests. The consent wording is SMS_CONSENTS.emergency (forgeMessagingRules.ts), which is 1.0's, unchanged.
 */

/** A US or Canadian mobile number as 10 digits, or null when it isn't one. As 1.0's normalizeSmsPhone. */
export const usMobileDigits = (raw: unknown): string | null => {
  const digits = String(raw ?? '').replace(/\D/g, '')
  const ten = digits.length === 11 && digits.startsWith('1') ? digits.slice(1) : digits

  if (ten.length !== 10 || ten[0] === '0' || ten[0] === '1') return null

  return ten
}

/** "(318) 555-0142", as 1.0 saved a number typed on the sign-up page. */
export const formatUsMobile = (ten: string) => `(${ten.slice(0, 3)}) ${ten.slice(3, 6)}-${ten.slice(6)}`

/** Only the last four digits, for the page that confirms the sign-up. */
export const maskUsMobile = (ten: string) => `(***) ***-${ten.slice(6)}`

const foldName = (value: string) =>
  value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z]/g, '')

const NAME_SUFFIXES = new Set(['jr', 'sr', 'ii', 'iii', 'iv', 'v'])

/** The surnames a personnel record answers to: its last name, else the last word of its display name ("Last, First" too). */
const surnames = (person: { last_name?: string | null; display_name?: string | null }) => {
  const out: string[] = []

  const add = (value: string) => {
    const folded = foldName(value)

    if (folded.length >= 2 && !out.includes(folded)) out.push(folded)
  }

  const addWithParts = (value: string) => {
    add(value)
    const parts = value.split(/[\s-]+/).filter(part => !NAME_SUFFIXES.has(foldName(part)))

    if (parts.length > 1) for (const part of parts) add(part)
  }

  const lastName = String(person.last_name ?? '').trim()

  if (lastName) {
    addWithParts(lastName)

    return out
  }

  const displayName = String(person.display_name ?? '').trim()

  if (!displayName) return out

  if (displayName.includes(',')) {
    addWithParts(displayName.split(',')[0])

    return out
  }

  const words = displayName.split(/\s+/).filter(word => !NAME_SUFFIXES.has(foldName(word)))

  if (words.length > 1) addWithParts(words[words.length - 1])

  return out
}

/**
 * Whether a typed last name is this person's, ignoring case, accents, spaces and punctuation. A surname of several
 * parts matches on any one of them ("Smith" for "Smith-Jones"). As 1.0's lastNameMatchesPersonnel.
 */
export const lastNameMatches = (input: unknown, person: { last_name?: string | null; display_name?: string | null }) => {
  const folded = foldName(String(input ?? ''))

  return folded.length >= 2 && surnames(person).includes(folded)
}

export type SmsSignupInput = { employeeNumber: string; lastName: string; phone: string; signatureName: string }

/** What the sign-up page sends, checked in 1.0's order and with its messages. phone is 10 digits. */
export const cleanSmsSignup = (raw: Record<string, unknown>): SmsSignupInput | { error: string } => {
  const employeeNumber = String(raw.employeeNumber ?? '').trim()
  const lastName = String(raw.lastName ?? '').trim()

  const signatureName = String(raw.signatureName ?? '')
    .trim()
    .slice(0, 200)

  if (!employeeNumber || !lastName || employeeNumber.length > 120 || lastName.length > 120) return { error: 'Employee number and last name are required.' }

  const phone = usMobileDigits(raw.phone)

  if (!phone) return { error: 'Enter a valid 10-digit US mobile number.' }
  if (raw.consent !== true) return { error: 'Check the consent box to sign up for SMS alerts.' }
  if (signatureName.length < 2) return { error: 'Type your full name to sign the form.' }

  return { employeeNumber, lastName, phone, signatureName }
}

/** 1.0's answer when the number and name don't match one active employee. */
export const SMS_SIGNUP_NO_MATCH = "We couldn't match that employee number and last name. Check both and try again, or ask your supervisor."
