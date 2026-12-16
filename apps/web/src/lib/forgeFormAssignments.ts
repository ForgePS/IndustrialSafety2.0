import { createServiceRoleClient } from '@repo/supabase/server'

import { ownPersonnelIds } from '@/lib/forgeFormAccess'
import type { AssignablePerson, AssigneeResolution, ResolvedAssignee } from '@/lib/forgeFormAssignmentRules'
import { assignmentScopeFilter, compareAssignments, parseEmployeeNumbers, personWithinAssignScope, resolveAssignees } from '@/lib/forgeFormAssignmentRules'
import { chunk, fetchInChunks, selectAll } from '@/lib/forgeInChunks'
import { getUserNames } from '@/lib/forgeLoto'
import { getTenantScopeAssignments } from '@/lib/forgeScope'

/**
 * Forms assigned to individual people (server only). Rules live in forgeFormAssignmentRules.ts.
 *
 * Every list of people, employee numbers or assignment ids goes through forgeInChunks: a company of ~1,200 people
 * assigned one form is ~1,200 ids, past the URL limit of a single `.in()` and the 1,000-row page cap.
 */

const db = () => createServiceRoleClient() as any

const PERSON_COLUMNS = 'id, first_name, last_name, employee_number, employee_number_key, employment_status, location_id, division_id, archived_at'

/** Rows per insert request. */
const INSERT_BATCH = 500

/** Completed and cancelled assignments are listed newest first, up to this many. Open ones are listed in full. */
export const CLOSED_ASSIGNMENT_LIST_LIMIT = 1000

const today = () => new Date().toISOString().slice(0, 10)

/** A form that can be assigned: in this organization, active and published. */
export const loadAssignableTemplate = async (organizationId: string, templateId: string) => {
  if (!/^[0-9a-f-]{36}$/i.test(templateId)) return null

  const { data } = await db()
    .from('forge_form_templates')
    .select('id, title, status, current_version')
    .eq('organization_id', organizationId)
    .eq('id', templateId)
    .maybeSingle()

  if (!data || data.status !== 'active' || !(Number(data.current_version) > 0)) return null

  return data as { id: string; title: string; status: string; current_version: number }
}

/** The organization's non-archived personnel with these employee number keys. */
export const findPeopleByEmployeeKeys = (organizationId: string, keys: readonly string[]): Promise<AssignablePerson[]> =>
  fetchInChunks<AssignablePerson>(
    keys,
    slice => db().from('forge_personnel').select(PERSON_COLUMNS).eq('organization_id', organizationId).in('employee_number_key', slice).is('archived_at', null).order('id'),
    'Unable to look up employee numbers'
  )

/** Which of these people already owe this form. */
export const openAssigneeIds = async (organizationId: string, templateId: string, personnelIds: readonly string[]) => {
  const rows = await fetchInChunks<{ personnel_id: string }>(
    personnelIds,
    slice =>
      db()
        .from('forge_form_assignments')
        .select('personnel_id, id')
        .eq('organization_id', organizationId)
        .eq('template_id', templateId)
        .eq('status', 'open')
        .in('personnel_id', slice)
        .order('id'),
    'Unable to read open assignments'
  )

  return new Set(rows.map(row => row.personnel_id))
}

/** Resolves the entered employee numbers for an assigner with this forms.assign scope. */
export const resolveFormAssignees = async ({
  organizationId,
  userId,
  scope,
  templateId,
  employeeNumbers
}: {
  organizationId: string
  userId: string
  scope: string | null
  templateId: string
  employeeNumbers: string | readonly string[]
}): Promise<AssigneeResolution> => {
  const { entries, repeated } = parseEmployeeNumbers(employeeNumbers)

  if (!entries.length) return resolveAssignees({ entries, repeated, people: [], withinScope: () => false, openPersonnelIds: new Set() })

  const [people, assignments] = await Promise.all([
    findPeopleByEmployeeKeys(
      organizationId,
      entries.map(entry => entry.key)
    ),
    scope === 'organization' ? Promise.resolve({ locationIds: [], divisionIds: [] }) : getTenantScopeAssignments({ organizationId, userId, strict: true })
  ])

  const openPersonnelIds = await openAssigneeIds(
    organizationId,
    templateId,
    people.map(person => person.id)
  )

  return resolveAssignees({ entries, repeated, people, withinScope: person => personWithinAssignScope(scope, assignments, person), openPersonnelIds })
}

const isUniqueViolation = (error: any) => error?.code === '23505' || /duplicate key/i.test(String(error?.message || ''))

/**
 * Creates one open assignment per person. Someone assigned the same form between resolving and saving (the open
 * assignment unique index) is skipped and returned in `raced`, not treated as a failure.
 */
export const createFormAssignments = async ({
  organizationId,
  userId,
  templateId,
  assignees,
  dueDate,
  note
}: {
  organizationId: string
  userId: string
  templateId: string
  assignees: readonly ResolvedAssignee[]
  dueDate: string | null
  note: string | null
}) => {
  const now = new Date().toISOString()

  const toRow = (person: ResolvedAssignee) => ({
    organization_id: organizationId,
    template_id: templateId,
    personnel_id: person.personnelId,
    status: 'open',
    due_date: dueDate,
    note,
    location_id: person.locationId,
    division_id: person.divisionId,
    assigned_by: userId,
    assigned_at: now,
    updated_at: now
  })

  const created: string[] = []
  const raced: ResolvedAssignee[] = []

  for (const batch of chunk(assignees, INSERT_BATCH)) {
    const { data, error } = await db().from('forge_form_assignments').insert(batch.map(toRow)).select('id')

    if (!error) {
      created.push(...((data || []) as { id: string }[]).map(row => row.id))
      continue
    }

    if (!isUniqueViolation(error)) throw new Error(`Unable to save the assignments: ${error.message}`)

    // One of the batch was assigned meanwhile; the batch rolled back, so save the rest one by one.
    for (const person of batch) {
      const single = await db().from('forge_form_assignments').insert(toRow(person)).select('id').single()

      if (single.error && isUniqueViolation(single.error)) raced.push(person)
      else if (single.error) throw new Error(`Unable to save the assignments: ${single.error.message}`)
      else created.push(single.data.id)
    }
  }

  return { created, raced }
}

export type FormAssignmentListItem = {
  id: string
  status: 'open' | 'completed' | 'cancelled'
  dueDate: string | null
  note: string | null
  templateId: string
  templateTitle: string
  personnelId: string
  personName: string
  employeeNumber: string | null
  assignedByName: string | null
  assignedAt: string
  completedAt: string | null
  completedSubmissionId: string | null
  cancelledAt: string | null
}

const LIST_COLUMNS =
  'id, status, due_date, note, template_id, personnel_id, assigned_by, assigned_at, completed_at, completed_submission_id, cancelled_at, ' +
  'forge_form_templates(title), forge_personnel(first_name, last_name, employee_number)'

const toListItem = (row: any, names: Record<string, string>): FormAssignmentListItem => ({
  id: row.id,
  status: row.status,
  dueDate: row.due_date || null,
  note: row.note || null,
  templateId: row.template_id,
  templateTitle: row.forge_form_templates?.title || 'Form',
  personnelId: row.personnel_id,
  personName: row.forge_personnel ? `${row.forge_personnel.first_name || ''} ${row.forge_personnel.last_name || ''}`.trim() : 'Unknown person',
  employeeNumber: row.forge_personnel?.employee_number || null,
  assignedByName: row.assigned_by ? names[row.assigned_by] || null : null,
  assignedAt: row.assigned_at,
  completedAt: row.completed_at || null,
  completedSubmissionId: row.completed_submission_id || null,
  cancelledAt: row.cancelled_at || null
})

export type FormAssignmentFilters = { status?: string; templateId?: string; q?: string }

/**
 * Assignments an assigner can see (forms.assign scope; their own always), with the filters applied. Open ones are
 * read in full, page by page; completed / cancelled ones newest first up to CLOSED_ASSIGNMENT_LIST_LIMIT.
 */
export const listFormAssignments = async ({
  organizationId,
  userId,
  scope,
  filters
}: {
  organizationId: string
  userId: string
  scope: string | null
  filters: FormAssignmentFilters
}): Promise<{ items: FormAssignmentListItem[]; truncated: boolean }> => {
  const status = ['open', 'completed', 'cancelled'].includes(filters.status || '') ? filters.status! : 'open'
  const assignments = scope === 'organization' ? { locationIds: [], divisionIds: [] } : await getTenantScopeAssignments({ organizationId, userId })
  const scopeFilter = assignmentScopeFilter(scope, userId, assignments)

  let query = db().from('forge_form_assignments').select(LIST_COLUMNS).eq('organization_id', organizationId).eq('status', status)

  if (filters.templateId && /^[0-9a-f-]{36}$/i.test(filters.templateId)) query = query.eq('template_id', filters.templateId)
  if (scopeFilter) query = query.or(scopeFilter)

  let rows: any[]
  let truncated = false

  if (status === 'open') {
    const { data, error } = await selectAll(query.order('assigned_at', { ascending: false }).order('id'))

    if (error) throw new Error(`Unable to read assignments: ${error.message}`)
    rows = data || []
  } else {
    const { data, error } = await query
      .order(status === 'completed' ? 'completed_at' : 'cancelled_at', { ascending: false })
      .order('id')
      .range(0, CLOSED_ASSIGNMENT_LIST_LIMIT - 1)

    if (error) throw new Error(`Unable to read assignments: ${error.message}`)
    rows = data || []
    truncated = rows.length >= CLOSED_ASSIGNMENT_LIST_LIMIT
  }

  const q = (filters.q || '').trim().toLowerCase().slice(0, 100)

  if (q) {
    rows = rows.filter(row => {
      const person = row.forge_personnel || {}

      return [`${person.first_name || ''} ${person.last_name || ''}`, person.employee_number, row.forge_form_templates?.title].some(value => String(value || '').toLowerCase().includes(q))
    })
  }

  if (status === 'open') rows.sort(compareAssignments(today()))

  const names = await getUserNames({ organizationId, userIds: rows.map(row => row.assigned_by) })

  return { items: rows.map(row => toListItem(row, names)), truncated }
}

export type MyFormAssignment = FormAssignmentListItem & {
  templateStatus: string
  templatePublished: boolean

  /** A draft already started against this assignment, to continue instead of starting again. */
  draftSubmissionId: string | null
}

/** The forms this app user owes (open) and the ones they completed recently, through their linked personnel. */
export const listMyFormAssignments = async ({ organizationId, userId }: { organizationId: string; userId: string }) => {
  const personnelIds = await ownPersonnelIds(organizationId, userId)

  if (!personnelIds.length) return { linked: false, open: [] as MyFormAssignment[], completed: [] as MyFormAssignment[] }

  const columns = LIST_COLUMNS.replace('forge_form_templates(title)', 'forge_form_templates(title, status, current_version)')

  const [open, completed] = await Promise.all([
    fetchInChunks<any>(
      personnelIds,
      slice => db().from('forge_form_assignments').select(columns).eq('organization_id', organizationId).eq('status', 'open').in('personnel_id', slice).order('id'),
      'Unable to read your assigned forms'
    ),
    fetchInChunks<any>(
      personnelIds,
      slice =>
        db()
          .from('forge_form_assignments')
          .select(columns)
          .eq('organization_id', organizationId)
          .eq('status', 'completed')
          .in('personnel_id', slice)
          .order('completed_at', { ascending: false })
          .order('id')
          .limit(50),
      'Unable to read your assigned forms'
    )
  ])

  const drafts = await fetchInChunks<{ id: string; assignment_id: string }>(
    open.map(row => row.id),
    slice =>
      db()
        .from('forge_form_submissions')
        .select('id, assignment_id, updated_at')
        .eq('organization_id', organizationId)
        .eq('status', 'draft')
        .in('assignment_id', slice)
        .order('updated_at', { ascending: false })
        .order('id'),
    'Unable to read your draft forms'
  )

  const draftByAssignment = new Map<string, string>()

  for (const draft of drafts) if (!draftByAssignment.has(draft.assignment_id)) draftByAssignment.set(draft.assignment_id, draft.id)

  const names = await getUserNames({ organizationId, userIds: [...open, ...completed].map(row => row.assigned_by) })

  const toMine = (row: any): MyFormAssignment => ({
    ...toListItem(row, names),
    templateStatus: row.forge_form_templates?.status || 'active',
    templatePublished: Number(row.forge_form_templates?.current_version) > 0,
    draftSubmissionId: draftByAssignment.get(row.id) || null
  })

  return {
    linked: true,
    open: open.sort(compareAssignments(today())).map(toMine),
    completed: completed
      .sort((a, b) => String(b.completed_at).localeCompare(String(a.completed_at)))
      .slice(0, 50)
      .map(toMine)
  }
}

/** An open assignment of this template owed by this app user, or null. */
export const loadOwnOpenAssignment = async ({
  organizationId,
  userId,
  assignmentId,
  templateId
}: {
  organizationId: string
  userId: string
  assignmentId: string
  templateId?: string
}) => {
  if (!/^[0-9a-f-]{36}$/i.test(assignmentId)) return null

  const { data } = await db()
    .from('forge_form_assignments')
    .select('id, template_id, personnel_id, status, due_date, note, assigned_by, assigned_at')
    .eq('organization_id', organizationId)
    .eq('id', assignmentId)
    .maybeSingle()

  if (!data || data.status !== 'open') return null
  if (templateId && data.template_id !== templateId) return null

  const personnelIds = await ownPersonnelIds(organizationId, userId)

  return personnelIds.includes(data.personnel_id) ? (data as { id: string; template_id: string; personnel_id: string; status: string; due_date: string | null; note: string | null; assigned_by: string | null; assigned_at: string }) : null
}

/** The open assignments one person owes (the employee kiosk). */
export const openAssignmentsForPersonnel = async (organizationId: string, personnelId: string) => {
  const { data } = await db()
    .from('forge_form_assignments')
    .select('id, template_id, due_date, note, assigned_at')
    .eq('organization_id', organizationId)
    .eq('personnel_id', personnelId)
    .eq('status', 'open')
    .order('assigned_at')

  return (data || []) as { id: string; template_id: string; due_date: string | null; note: string | null; assigned_at: string }[]
}

/**
 * Marks an open assignment completed by this submission. Only an open assignment changes, so a second submission
 * (or a race between the app and the kiosk) leaves the first completion in place. Returns whether it changed.
 */
export const completeFormAssignment = async ({ organizationId, assignmentId, submissionId }: { organizationId: string; assignmentId: string; submissionId: string }) => {
  const now = new Date().toISOString()

  const { data, error } = await db()
    .from('forge_form_assignments')
    .update({ status: 'completed', completed_at: now, completed_submission_id: submissionId, updated_at: now })
    .eq('organization_id', organizationId)
    .eq('id', assignmentId)
    .eq('status', 'open')
    .select('id')

  if (error) throw new Error(`Unable to complete the assignment: ${error.message}`)

  return Boolean(data?.length)
}

export type AssignablePersonOption = { id: string; name: string; employeeNumber: string; locationName: string | null }

/** Characters kept from a picker search, so it is safe inside a PostgREST or=() filter. */
const searchTerm = (raw: string) =>
  String(raw || '')
    .replace(/[^\p{L}\p{N}\s'.-]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 60)

/** People the assigner can pick: active, with an employee number, within their forms.assign scope, by name or number. */
export const searchAssignablePeople = async ({
  organizationId,
  userId,
  scope,
  query
}: {
  organizationId: string
  userId: string
  scope: string | null
  query: string
}): Promise<AssignablePersonOption[]> => {
  const term = searchTerm(query)

  if (term.length < 2) return []

  const assignments = scope === 'organization' ? null : await getTenantScopeAssignments({ organizationId, userId })

  if (assignments && scope !== 'location' && scope !== 'division') return []

  let request = db()
    .from('forge_personnel')
    .select('id, first_name, last_name, employee_number, location_id, division_id, locations(name)')
    .eq('organization_id', organizationId)
    .eq('employment_status', 'active')
    .is('archived_at', null)
    .not('employee_number_key', 'is', null)

  if (assignments && scope === 'location') request = request.in('location_id', assignments.locationIds.length ? assignments.locationIds : ['00000000-0000-0000-0000-000000000000'])
  if (assignments && scope === 'division') request = request.in('division_id', assignments.divisionIds.length ? assignments.divisionIds : ['00000000-0000-0000-0000-000000000000'])

  const words = term.split(' ').filter(Boolean)
  const pattern = (value: string) => `*${value}*`

  // Every word must match the first name, last name or employee number ("jo smi" finds Jo Smith).
  for (const word of words.slice(0, 3)) {
    request = request.or(`first_name.ilike.${pattern(word)},last_name.ilike.${pattern(word)},employee_number.ilike.${pattern(word)}`)
  }

  const { data, error } = await request.order('last_name').order('first_name').order('id').limit(20)

  if (error) throw new Error(`Unable to search people: ${error.message}`)

  return ((data || []) as any[]).map(row => ({
    id: row.id,
    name: `${row.first_name || ''} ${row.last_name || ''}`.trim(),
    employeeNumber: row.employee_number,
    locationName: row.locations?.name || null
  }))
}
