import { companyTimeZone } from '@/lib/forgeMachineAccess'
import type { InspectionAnswer, SafeguardAnswer } from '@/lib/forgeMachineRules'
import { isUuid, todayIn } from '@/lib/forgeMachineRules'

/** Port slice 21: input cleaning shared by the machine actions, the assessment actions and the QR scan action. */

export const text = (value: unknown, max: number) => (typeof value === 'string' && value.trim() ? value.trim().slice(0, max) : null)

const DATE = /^\d{4}-\d{2}-\d{2}$/

export const dateOrNull = (value: unknown) => (typeof value === 'string' && DATE.test(value) ? value : null)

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

/** Clean answers from the browser: only ids, the answer and a note. */
export const cleanAnswers = (input: { answers?: InspectionAnswer[]; safeguardAnswers?: SafeguardAnswer[] }) => ({
  answers: (Array.isArray(input?.answers) ? input.answers : []).map(answer => ({
    item_id: String(answer?.item_id || ''),
    answer: answer?.answer || null,
    note: text(answer?.note, 1001)
  })),
  safeguardAnswers: (Array.isArray(input?.safeguardAnswers) ? input.safeguardAnswers : []).map(answer => ({
    safeguard_id: String(answer?.safeguard_id || ''),
    answer: answer?.answer || null,
    note: text(answer?.note, 1001)
  }))
})
