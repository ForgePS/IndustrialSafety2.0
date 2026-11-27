import { companyTimeZone } from '@/lib/forgeChemicalAccess'
import { isUuid, todayIn } from '@/lib/forgeChemicalRules'

/** Port slice 22: input cleaning shared by the chemical actions and the SDS upload route. */

export const text = (value: unknown, max: number) => (typeof value === 'string' && value.trim() ? value.trim().slice(0, max) : null)

const DATE = /^\d{4}-\d{2}-\d{2}$/

export const dateOrNull = (value: unknown) => (typeof value === 'string' && DATE.test(value) ? value : null)

export const list = (value: unknown, allowed?: Record<string, unknown>) =>
  (Array.isArray(value) ? [...new Set(value.filter(item => typeof item === 'string' && item && (!allowed || item in allowed)))] : []) as string[]

export const uuidList = (value: unknown) => list(value).filter(isUuid)

export type CapaValues = { title?: string; description?: string; dueOn?: string; ownerPersonnelId?: string; severity?: string }

const SEVERITIES = ['low', 'moderate', 'high', 'critical']

/** The title, description, due date, owner and severity of a new corrective action, or the first problem. */
export const cleanCapaValues = async (organizationId: string, values: CapaValues) => {
  const title = text(values?.title, 200)

  if (!title) return { error: 'Give the corrective action a title.' }
  const dueOn = dateOrNull(values.dueOn)

  if (!dueOn) return { error: 'Choose when the corrective action is due.' }
  const today = todayIn(await companyTimeZone(organizationId))

  if (dueOn < today) return { error: "The due date can't be in the past." }
  const severity = SEVERITIES.includes(String(values.severity)) ? String(values.severity) : 'moderate'
  const owner = values.ownerPersonnelId && isUuid(values.ownerPersonnelId) ? values.ownerPersonnelId : null

  return { title, description: text(values.description, 4000), dueOn, severity, owner }
}

/** SDS file types: PDF or an image of the sheet. */
export const SDS_MAX_BYTES = 25 * 1024 * 1024
