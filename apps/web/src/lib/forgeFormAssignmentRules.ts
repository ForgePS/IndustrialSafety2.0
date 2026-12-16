/**
 * Forms assigned to individual people: the rules shared by the assign page, its server actions and the tests.
 * No server imports, so node can load it directly in unit tests.
 *
 * Employee numbers are matched on their key (employeeNumberKey in forgeFormRules.ts, the same as SQL
 * forge_employee_number_key and the generated forge_personnel.employee_number_key column): "EMP-0042", "emp 42"
 * and "42" are the same person.
 */

/** Every employee number the assigner may send at once; a large company has about 1,200 people. */
export const MAX_ASSIGNEES_PER_REQUEST = 2000

export const MAX_ASSIGNMENT_NOTE = 1000

export type FormAssignmentStatus = 'open' | 'completed' | 'cancelled'

export const FORM_ASSIGNMENT_STATUS_LABELS: Record<FormAssignmentStatus | 'overdue', string> = {
  open: 'Open',
  overdue: 'Overdue',
  completed: 'Completed',
  cancelled: 'Cancelled'
}

/** Same as employeeNumberKey in forgeFormRules.ts (kept here so this module has no imports). */
export const assignmentEmployeeKey = (raw: string | null | undefined) => {
  const value = String(raw ?? '')
    .trim()
    .replace(/^emp[-_\s]*/i, '')
    .toLowerCase()

  if (!value) return null
  if (/^[0-9]+$/.test(value)) return value.replace(/^0+/, '') || '0'

  return value
}

export type EmployeeNumberEntry = { raw: string; key: string }

/**
 * Employee numbers typed or pasted by the assigner: one per line, or separated by commas, semicolons, tabs or
 * spaces ("1001 1002, 1003"). An "EMP" prefix followed by a space stays with its number ("EMP 42").
 * Repeats of the same person (by key) are dropped and returned in `repeated`.
 */
export const parseEmployeeNumbers = (input: string | readonly string[]) => {
  const text = Array.isArray(input) ? input.join('\n') : String(input ?? '')

  const pieces = text
    .replace(/\b(emp)([-_]?)\s+(?=[0-9A-Za-z])/gi, (match, prefix: string, separator: string) => prefix + (separator || '-'))
    .split(/[\s,;]+/)
    .map(piece => piece.trim())
    .filter(Boolean)

  const entries: EmployeeNumberEntry[] = []
  const repeated: string[] = []
  const seen = new Set<string>()

  for (const raw of pieces) {
    const key = assignmentEmployeeKey(raw)

    if (!key) continue

    if (seen.has(key)) {
      repeated.push(raw)
      continue
    }

    seen.add(key)
    entries.push({ raw, key })
  }

  return { entries, repeated }
}

export type AssignablePerson = {
  id: string
  first_name: string | null
  last_name: string | null
  employee_number: string | null
  employee_number_key: string | null
  employment_status: string | null
  location_id: string | null
  division_id: string | null
  archived_at?: string | null
}

export type ResolvedAssignee = { raw: string; personnelId: string; name: string; employeeNumber: string; locationId: string | null; divisionId: string | null }

export type AssigneeResolution = {

  /** People who will be assigned. */
  assignable: ResolvedAssignee[]

  /** Numbers that match nobody (or only archived people). */
  unknown: string[]

  /** Numbers that match more than one person; nobody is assigned for them. */
  ambiguous: { raw: string; matches: { name: string; employeeNumber: string }[] }[]

  /** People who are no longer active (terminated, on leave and so on). */
  inactive: { raw: string; name: string; status: string }[]

  /** People outside the assigner's locations or divisions. */
  outOfScope: { raw: string; name: string }[]

  /** People who already owe this form (an open assignment). */
  alreadyAssigned: { raw: string; name: string }[]

  /** The same person entered more than once. */
  repeated: string[]
}

export const personName = (person: Pick<AssignablePerson, 'first_name' | 'last_name'>) => `${person.first_name || ''} ${person.last_name || ''}`.trim() || 'Unnamed person'

/**
 * Sorts each entered number into who gets assigned and what to report. `people` are the organization's
 * non-archived personnel whose employee_number_key is one of the entered keys.
 */
export const resolveAssignees = ({
  entries,
  repeated = [],
  people,
  withinScope,
  openPersonnelIds
}: {
  entries: readonly EmployeeNumberEntry[]
  repeated?: readonly string[]
  people: readonly AssignablePerson[]
  withinScope: (person: AssignablePerson) => boolean
  openPersonnelIds: ReadonlySet<string>
}): AssigneeResolution => {
  const byKey = new Map<string, AssignablePerson[]>()

  for (const person of people) {
    if (person.archived_at || !person.employee_number_key) continue
    const list = byKey.get(person.employee_number_key) || []

    list.push(person)
    byKey.set(person.employee_number_key, list)
  }

  const result: AssigneeResolution = { assignable: [], unknown: [], ambiguous: [], inactive: [], outOfScope: [], alreadyAssigned: [], repeated: [...repeated] }

  for (const entry of entries) {
    const matches = byKey.get(entry.key) || []

    if (!matches.length) {
      result.unknown.push(entry.raw)
      continue
    }

    if (matches.length > 1) {
      result.ambiguous.push({ raw: entry.raw, matches: matches.map(person => ({ name: personName(person), employeeNumber: person.employee_number || '' })) })
      continue
    }

    const person = matches[0]!
    const name = personName(person)

    if ((person.employment_status || 'active') !== 'active') {
      result.inactive.push({ raw: entry.raw, name, status: person.employment_status || 'inactive' })
      continue
    }

    if (!withinScope(person)) {
      result.outOfScope.push({ raw: entry.raw, name })
      continue
    }

    if (openPersonnelIds.has(person.id)) {
      result.alreadyAssigned.push({ raw: entry.raw, name })
      continue
    }

    result.assignable.push({
      raw: entry.raw,
      personnelId: person.id,
      name,
      employeeNumber: person.employee_number || entry.raw,
      locationId: person.location_id,
      divisionId: person.division_id
    })
  }

  return result
}

/** The number of entered numbers that will not be assigned, for the summary line. */
export const unassignedCount = (resolution: AssigneeResolution) =>
  resolution.unknown.length + resolution.ambiguous.length + resolution.inactive.length + resolution.outOfScope.length + resolution.alreadyAssigned.length

/**
 * Whether a person is within an assigner's forms.assign scope: organization covers everyone; location and
 * division cover people at the assigner's locations or divisions. Own / assigned scopes cover nobody (an
 * employee does not assign forms to others).
 */
export const personWithinAssignScope = (
  scope: string | null | undefined,
  assignments: { locationIds: readonly string[]; divisionIds: readonly string[] },
  person: Pick<AssignablePerson, 'location_id' | 'division_id'>
) => {
  if (scope === 'organization') return true
  if (scope === 'location') return Boolean(person.location_id && assignments.locationIds.includes(person.location_id))
  if (scope === 'division') return Boolean(person.division_id && assignments.divisionIds.includes(person.division_id))

  return false
}

/**
 * The PostgREST `or=()` filter that limits a forge_form_assignments query to an assigner's scope, or null for
 * organization scope. Assignments you made yourself are always included. Location / division id lists come from
 * the assigner's own scope assignments (a handful), not from company size.
 */
export const assignmentScopeFilter = (
  scope: string | null | undefined,
  userId: string,
  assignments: { locationIds: readonly string[]; divisionIds: readonly string[] }
): string | null => {
  if (scope === 'organization') return null

  const filters = [`assigned_by.eq.${userId}`]

  if (scope === 'location' && assignments.locationIds.length) filters.push(`location_id.in.(${assignments.locationIds.join(',')})`)
  if (scope === 'division' && assignments.divisionIds.length) filters.push(`division_id.in.(${assignments.divisionIds.join(',')})`)

  return filters.join(',')
}

const DATE = /^\d{4}-\d{2}-\d{2}$/

/** A due date from the form: '' → null, a real calendar date → itself, anything else → undefined (invalid). */
export const parseDueDate = (raw: unknown): string | null | undefined => {
  const value = typeof raw === 'string' ? raw.trim() : ''

  if (!value) return null
  if (!DATE.test(value)) return undefined

  const date = new Date(`${value}T00:00:00Z`)

  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value ? value : undefined
}

/** What to show for an assignment: open ones past their due date are overdue. `today` is YYYY-MM-DD. */
export const assignmentDisplayStatus = (row: { status: string; due_date?: string | null }, today: string): FormAssignmentStatus | 'overdue' => {
  if (row.status === 'open' && row.due_date && row.due_date < today) return 'overdue'
  if (row.status === 'completed' || row.status === 'cancelled') return row.status

  return 'open'
}

/** A submission completes its assignment once the person's part is done: submitted, or waiting only on signatures. */
export const submissionCompletesAssignment = (status: string | null | undefined) => status === 'submitted' || status === 'pending_signature'

/** Open assignments first (overdue, then soonest due, then newest), then the rest newest first. */
export const compareAssignments = (today: string) => (a: { status: string; due_date?: string | null; assigned_at: string }, b: { status: string; due_date?: string | null; assigned_at: string }) => {
  const rank = (row: typeof a) => {
    const status = assignmentDisplayStatus(row, today)

    return status === 'overdue' ? 0 : status === 'open' ? 1 : 2
  }

  const byRank = rank(a) - rank(b)

  if (byRank) return byRank

  if (rank(a) < 2) {
    const due = (a.due_date || '9999-12-31').localeCompare(b.due_date || '9999-12-31')

    if (due) return due
  }

  return String(b.assigned_at).localeCompare(String(a.assigned_at))
}
