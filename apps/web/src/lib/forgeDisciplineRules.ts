/**
 * Port slice 29: disciplinary action rules shared by the server, the pages and the tests (1.0:
 * personnel-discipline-helpers.ts). The database sets points and counts_until the same way.
 */

export const DISCIPLINE_TYPES = [
  { key: 'coaching', label: 'Documented coaching', points: 2 },
  { key: 'verbal_warning', label: 'Verbal warning', points: 5 },
  { key: 'written_warning', label: 'Written warning', points: 10 },
  { key: 'final_warning', label: 'Final written warning', points: 15 },
  { key: 'suspension', label: 'Suspension', points: 20 },
  { key: 'termination', label: 'Termination', points: 25 }
] as const

export type DisciplineType = (typeof DISCIPLINE_TYPES)[number]['key']

export const DISCIPLINE_CATEGORIES = [
  { key: 'safety', label: 'Safety' },
  { key: 'ppe', label: 'PPE' },
  { key: 'attendance', label: 'Attendance' },
  { key: 'conduct', label: 'Conduct' },
  { key: 'policy', label: 'Policy' },
  { key: 'other', label: 'Other' }
] as const

export type DisciplineCategory = (typeof DISCIPLINE_CATEGORIES)[number]['key']

/** Every action lowers the safety score for this long after the action date. */
export const DISCIPLINE_ACTIVE_MONTHS = 12

export const disciplineType = (key: unknown) =>
  DISCIPLINE_TYPES.find(
    type =>
      type.key ===
      String(key ?? '')
        .trim()
        .toLowerCase()
  ) || null

export const disciplineCategory = (key: unknown) =>
  DISCIPLINE_CATEGORIES.find(
    category =>
      category.key ===
      String(key ?? '')
        .trim()
        .toLowerCase()
  ) || null

export const disciplineTypeLabel = (key: string) => disciplineType(key)?.label || key

export const disciplineCategoryLabel = (key: string) => disciplineCategory(key)?.label || key

export const disciplinePoints = (key: string) => disciplineType(key)?.points ?? 0

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/

export const isIsoDate = (value: string) => ISO_DATE.test(value) && !Number.isNaN(Date.parse(`${value}T00:00:00Z`))

/** The last day an action counts: 12 months after its date (Feb 29 becomes Feb 28, as in Postgres). */
export const disciplineCountsUntil = (actionDate: string) => {
  const date = new Date(`${actionDate}T00:00:00Z`)
  const day = date.getUTCDate()

  date.setUTCDate(1)
  date.setUTCMonth(date.getUTCMonth() + DISCIPLINE_ACTIVE_MONTHS)
  const lastDay = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 0)).getUTCDate()

  date.setUTCDate(Math.min(day, lastDay))

  return date.toISOString().slice(0, 10)
}

export type DisciplineScoreRow = {
  action_type: string
  status: string
  action_date: string
  archived_at?: string | null
}

/** Counting = active, not archived, already issued, and within 12 months of the action date (today included). */
export const isDisciplineCounting = (row: DisciplineScoreRow, today: string) =>
  row.status === 'active' &&
  !row.archived_at &&
  disciplinePoints(row.action_type) > 0 &&
  row.action_date <= today &&
  disciplineCountsUntil(row.action_date) >= today

export const disciplineImpact = (rows: DisciplineScoreRow[], today: string) => {
  let deduction = 0
  let activeCount = 0

  for (const row of rows) {
    if (!isDisciplineCounting(row, today)) continue
    deduction += disciplinePoints(row.action_type)
    activeCount += 1
  }

  return { deduction, activeCount, totalCount: rows.filter(row => !row.archived_at).length }
}

export type DisciplineInput = {
  action_type: DisciplineType
  category: DisciplineCategory
  action_date: string
  reason: string
  details: string | null
  issued_by_name: string | null
}

/** Checks a form's values; returns the clean values or the first problem. */
export const readDisciplineInput = (
  values: Record<string, unknown>
): { ok: true; value: DisciplineInput } | { ok: false; error: string } => {
  const type = disciplineType(values.action_type)

  if (!type) return { ok: false, error: 'Choose the kind of action.' }
  const category = disciplineCategory(values.category || 'safety')

  if (!category) return { ok: false, error: 'Choose a category.' }

  const actionDate = String(values.action_date ?? '')
    .trim()
    .slice(0, 10)

  if (!isIsoDate(actionDate)) return { ok: false, error: 'Enter the date of the action.' }
  const reason = String(values.reason ?? '').trim()

  if (!reason) return { ok: false, error: 'Enter a reason.' }
  if (reason.length > 4000) return { ok: false, error: 'Keep the reason under 4,000 characters.' }
  const details = String(values.details ?? '').trim()

  if (details.length > 8000) return { ok: false, error: 'Keep the details under 8,000 characters.' }
  const issuedBy = String(values.issued_by_name ?? '').trim()

  if (issuedBy.length > 200) return { ok: false, error: 'Keep "issued by" under 200 characters.' }

  return {
    ok: true,
    value: {
      action_type: type.key,
      category: category.key,
      action_date: actionDate,
      reason,
      details: details || null,
      issued_by_name: issuedBy || null
    }
  }
}
