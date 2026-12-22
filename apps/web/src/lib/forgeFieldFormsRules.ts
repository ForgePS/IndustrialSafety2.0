/**
 * Field slice F5 (docs/PORT_F5_FIELD_FORMS_TRAINING.md): the rules of the Field app's forms and training screens.
 * Pure, so the tests can load them without a server.
 */

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export const isUuid = (value: unknown): value is string => typeof value === 'string' && UUID.test(value)

// ---------------------------------------------------------------------------------------------------------------------
// Paths
// ---------------------------------------------------------------------------------------------------------------------

export const FIELD_FORMS_PATH = '/field/forms'
export const FIELD_TRAINING_PATH = '/field/training'

/** Fill a form (its latest published version), optionally against one of the person's open assignments. */
export const fieldFormPath = (templateId: string, assignmentId?: string | null) =>
  `${FIELD_FORMS_PATH}/${templateId}${assignmentId ? `?assignment=${encodeURIComponent(assignmentId)}` : ''}`

/** A submission: its editor while it is the person's draft, otherwise what was sent. */
export const fieldSubmissionPath = (submissionId: string) => `${FIELD_FORMS_PATH}/submissions/${submissionId}`

export const fieldTrainingPath = (assignmentId: string) => `${FIELD_TRAINING_PATH}/${assignmentId}`

/**
 * The full-site form links the Field app opens in its own screens: `/forms/fill/<id>` (slice 10's scan menu and form
 * QR codes) and `/forms/submissions/<id>/edit` (a draft). Anything else is left alone.
 */
export const fieldFormHrefFor = (href: string) => {
  const [path, query = ''] = href.split('?')
  const assignment = new URLSearchParams(query).get('assignment')
  const fill = path.match(/^\/forms\/fill\/([0-9a-f-]{36})$/i)

  if (fill && isUuid(fill[1])) return fieldFormPath(fill[1], isUuid(assignment) ? assignment : null)

  const draft = path.match(/^\/forms\/submissions\/([0-9a-f-]{36})(\/edit)?$/i)

  if (draft && isUuid(draft[1])) return fieldSubmissionPath(draft[1])

  return href
}

// ---------------------------------------------------------------------------------------------------------------------
// Library
// ---------------------------------------------------------------------------------------------------------------------

export type FieldFormCard = { id: string; title: string; description: string | null; category: string | null; locationId: string | null; fieldCount: number }

/** With a Field location chosen, forms for that location and forms for anywhere (1.0's formMatchesLocation). */
export const formMatchesFieldLocation = (form: Pick<FieldFormCard, 'locationId'>, fieldLocationId: string | null) => !fieldLocationId || !form.locationId || form.locationId === fieldLocationId

/** Search on the form list: title, category or description, every word, any order, case ignored. */
export const matchesFormSearch = (form: Pick<FieldFormCard, 'title' | 'description' | 'category'>, query: string | null | undefined) => {
  const words = String(query || '')
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean)

  if (!words.length) return true

  const haystack = [form.title, form.category, form.description].filter(Boolean).join(' ').toLowerCase()

  return words.every(word => haystack.includes(word))
}

/** Forms by category (alphabetical, "Other" last), each category's forms by title. */
export const groupFormsByCategory = <T extends Pick<FieldFormCard, 'title' | 'category'>>(forms: T[]) => {
  const groups = new Map<string, T[]>()

  for (const form of forms) {
    const key = String(form.category || '').trim() || 'Other'

    groups.set(key, [...(groups.get(key) || []), form])
  }

  return [...groups.entries()]
    .sort(([a], [b]) => (a === 'Other' ? 1 : b === 'Other' ? -1 : a.localeCompare(b)))
    .map(([category, items]) => ({ category, forms: [...items].sort((a, b) => a.title.localeCompare(b.title)) }))
}

// ---------------------------------------------------------------------------------------------------------------------
// Filling: the save request and the draft kept on the phone
// ---------------------------------------------------------------------------------------------------------------------

/**
 * One save of a form from the Field app, in the shape `saveFormSubmission` takes. It holds only plain data and carries
 * its own submission id, chosen on the phone before the first save, so F7 can put it in a queue and send it later:
 * sending the same new submission twice saves it once.
 */
export type FieldFormSave = {
  templateId?: string
  templateVersionId?: string
  newSubmissionId?: string
  assignmentId?: string | null
  submissionId?: string
  expectedRowVersion?: number
  answers: Record<string, unknown>
  locationId: string | null
  divisionId: string | null
  mode: 'draft' | 'submit'
}

export const buildFieldFormSave = ({
  isNew,
  templateId,
  templateVersionId,
  submissionId,
  assignmentId,
  rowVersion,
  answers,
  locationId,
  divisionId,
  mode
}: {
  isNew: boolean
  templateId: string | null
  templateVersionId?: string | null
  submissionId: string
  assignmentId: string | null
  rowVersion: number | null
  answers: Record<string, unknown>
  locationId: string | null | undefined
  divisionId: string | null | undefined
  mode: 'draft' | 'submit'
}): FieldFormSave => ({
  ...(isNew
    ? { templateId: templateId || undefined, ...(templateVersionId ? { templateVersionId } : {}), newSubmissionId: submissionId, assignmentId: assignmentId || null }
    : { submissionId, ...(rowVersion == null ? {} : { expectedRowVersion: rowVersion }) }),
  answers,
  locationId: locationId || null,
  divisionId: divisionId || null,
  mode: mode === 'submit' ? 'submit' : 'draft'
})

/** A form being filled is kept on the phone this long after the last change. */
export const LOCAL_DRAFT_DAYS = 14

export type LocalFormDraft = {
  v: 1
  submissionId: string
  answers: Record<string, unknown>
  locationId: string | null
  divisionId: string | null

  /** ISO time of the last change. */
  savedAt: string
}

/**
 * Where the phone keeps a form being filled: per company, person and form (a new fill) or submission (a saved draft),
 * so two people on one phone never see each other's answers.
 */
export const localDraftKey = ({ organizationId, userId, templateId, submissionId }: { organizationId: string; userId: string; templateId?: string | null; submissionId?: string | null }) =>
  submissionId ? `forge-field-form:v1:${organizationId}:${userId}:submission:${submissionId}` : `forge-field-form:v1:${organizationId}:${userId}:new:${templateId}`

/**
 * Reads a kept draft, or null when it is missing, damaged, older than LOCAL_DRAFT_DAYS, or not newer than
 * `notBefore` (the saved draft on the server, which then wins).
 */
export const readLocalDraft = (raw: string | null | undefined, now: Date, notBefore?: string | null): LocalFormDraft | null => {
  if (!raw) return null

  let value: any

  try {
    value = JSON.parse(raw)
  } catch {
    return null
  }

  if (!value || value.v !== 1 || !isUuid(value.submissionId)) return null
  if (!value.answers || typeof value.answers !== 'object' || Array.isArray(value.answers)) return null

  const savedAt = Date.parse(value.savedAt)

  if (!Number.isFinite(savedAt)) return null
  if (now.getTime() - savedAt > LOCAL_DRAFT_DAYS * 86_400_000) return null
  if (notBefore && Number.isFinite(Date.parse(notBefore)) && savedAt <= Date.parse(notBefore)) return null

  return {
    v: 1,
    submissionId: value.submissionId,
    answers: value.answers,
    locationId: isUuid(value.locationId) ? value.locationId : null,
    divisionId: isUuid(value.divisionId) ? value.divisionId : null,
    savedAt: new Date(savedAt).toISOString()
  }
}

/** Whether anything has been answered (an empty form isn't worth keeping). */
export const hasAnswers = (answers: Record<string, unknown>) =>
  Object.values(answers).some(value => {
    if (value == null) return false
    if (typeof value === 'string') return value.trim() !== ''
    if (Array.isArray(value)) return value.length > 0
    if (typeof value === 'object') return Object.keys(value as object).length > 0

    return true
  })

/** The location a new form starts with: the one chosen in the Field app, when the form may be placed there. */
export const defaultFormLocation = (fieldLocationId: string | null, options: Array<{ id: string }>) =>
  fieldLocationId && options.some(option => option.id === fieldLocationId) ? fieldLocationId : null

// ---------------------------------------------------------------------------------------------------------------------
// Training
// ---------------------------------------------------------------------------------------------------------------------

export type FieldTrainingRow = {
  id: string
  status: string
  due_date: string | null
  updated_at?: string | null
  forge_training_courses?: { title?: string | null; course_code?: string | null; duration_minutes?: number | null } | null
}

/** Training still to do (exempt and cancelled assignments are neither to do nor done). */
const OPEN_STATUSES = ['assigned', 'in_progress', 'overdue']

/** Open training (overdue first, then by due date, undated last), and the 20 most recently completed. */
export const groupTraining = <T extends FieldTrainingRow>(rows: T[], todayIso: string) => {
  const open = rows.filter(row => OPEN_STATUSES.includes(row.status))
  const byDue = (a: T, b: T) => (a.due_date || '9999-99-99').localeCompare(b.due_date || '9999-99-99') || String(a.forge_training_courses?.title || '').localeCompare(String(b.forge_training_courses?.title || ''))

  return {
    overdue: open.filter(row => row.due_date && row.due_date < todayIso).sort(byDue),
    due: open.filter(row => !row.due_date || row.due_date >= todayIso).sort(byDue),
    done: rows
      .filter(row => row.status === 'completed')
      .sort((a, b) => String(b.updated_at || '').localeCompare(String(a.updated_at || '')))
      .slice(0, 20)
  }
}

export const TRAINING_STATUS_LABELS: Record<string, string> = {
  assigned: 'Not started',
  in_progress: 'In progress',
  overdue: 'Overdue',
  exempt: 'Exempt',
  completed: 'Completed'
}
