type Emails = { email?: string | null; work_email?: string | null }

const clean = (value: string | null | undefined) => String(value || '').trim()

/** Where a person is emailed: their work email, else their own. An entry without an @ is skipped. */
export const personnelSendEmail = (person: Emails): string | null =>
  [clean(person.work_email), clean(person.email)].find(value => value.includes('@')) || null

/**
 * An HR file often lists the work address as the person's only email. It is already on file as their work email, so it
 * doesn't replace their own.
 */
export const isTheirWorkEmail = (person: Emails, value: unknown) =>
  Boolean(clean(person.work_email)) && clean(person.work_email).toLowerCase() === clean(value as string).toLowerCase()
