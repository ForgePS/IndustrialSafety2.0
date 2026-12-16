'use server'

import { revalidatePath } from 'next/cache'
import { createServiceRoleClient } from '@repo/supabase/server'

import { writeForgeAudit } from '@/lib/forgeAudit'
import { getEffectiveTenantAccess } from '@/lib/forgeEffectiveAccess'
import type { AssigneeResolution } from '@/lib/forgeFormAssignmentRules'
import { MAX_ASSIGNEES_PER_REQUEST, MAX_ASSIGNMENT_NOTE, parseDueDate, parseEmployeeNumbers, personWithinAssignScope } from '@/lib/forgeFormAssignmentRules'
import type { AssignablePersonOption } from '@/lib/forgeFormAssignments'
import { createFormAssignments, loadAssignableTemplate, resolveFormAssignees, searchAssignablePeople } from '@/lib/forgeFormAssignments'
import { allowedPermission } from '@/lib/forgeFormSubmissions'
import { getTenantScopeAssignments } from '@/lib/forgeScope'
import { getTenantContext } from '@/lib/forgeTenantContext'

/**
 * Assigning forms to individual people by employee number (forms.assign). Every call checks the permission and,
 * for location / division scope, that each person is at one of the assigner's locations or divisions.
 */

type Failure = { ok: false; error: string }

const assigner = async () => {
  const context = await getTenantContext()

  if (!context.user || !context.activeOrganization) return null

  const access = await getEffectiveTenantAccess({ organizationId: context.activeOrganization.id, userId: context.user.id })
  const permission = allowedPermission(access, 'forms.assign')

  if (!permission) return null

  // Own / assigned scope covers nobody else, so it cannot assign.
  const scope = permission.scope ?? null

  if (!['organization', 'location', 'division'].includes(scope || '')) return null

  return { userId: context.user.id, organizationId: context.activeOrganization.id, scope }
}

const NO_PERMISSION: Failure = { ok: false, error: 'You do not have permission to assign forms.' }

const tooMany = (input: string | string[]) => parseEmployeeNumbers(input).entries.length > MAX_ASSIGNEES_PER_REQUEST

export type PreviewAssignmentResult = { ok: true; templateTitle: string; resolution: AssigneeResolution } | Failure

/** Resolves the employee numbers without saving anything, so the assigner sees who will get the form. */
export const previewFormAssignment = async (input: { templateId: string; employeeNumbers: string | string[] }): Promise<PreviewAssignmentResult> => {
  const auth = await assigner()

  if (!auth) return NO_PERMISSION

  const template = await loadAssignableTemplate(auth.organizationId, String(input?.templateId || ''))

  if (!template) return { ok: false, error: 'Choose a published form.' }
  if (tooMany(input.employeeNumbers)) return { ok: false, error: `Assign at most ${MAX_ASSIGNEES_PER_REQUEST.toLocaleString('en-US')} people at a time.` }

  const resolution = await resolveFormAssignees({ ...auth, templateId: template.id, employeeNumbers: input.employeeNumbers })

  return { ok: true, templateTitle: template.title, resolution }
}

export type AssignFormResult = { ok: true; created: number; templateTitle: string; resolution: AssigneeResolution } | Failure

/** Assigns the form to every resolvable person; the rest are reported back, nobody is assigned twice. */
export const assignFormToPeople = async (input: {
  templateId: string
  employeeNumbers: string | string[]
  dueDate?: string | null
  note?: string | null
}): Promise<AssignFormResult> => {
  const auth = await assigner()

  if (!auth) return NO_PERMISSION

  const template = await loadAssignableTemplate(auth.organizationId, String(input?.templateId || ''))

  if (!template) return { ok: false, error: 'Choose a published form.' }
  if (tooMany(input.employeeNumbers)) return { ok: false, error: `Assign at most ${MAX_ASSIGNEES_PER_REQUEST.toLocaleString('en-US')} people at a time.` }

  const dueDate = parseDueDate(input.dueDate)

  if (dueDate === undefined) return { ok: false, error: 'Enter the due date as a calendar date.' }

  const note = typeof input.note === 'string' ? input.note.trim().slice(0, MAX_ASSIGNMENT_NOTE) || null : null
  const resolution = await resolveFormAssignees({ ...auth, templateId: template.id, employeeNumbers: input.employeeNumbers })

  if (!resolution.assignable.length) return { ok: true, created: 0, templateTitle: template.title, resolution }

  const { created, raced } = await createFormAssignments({
    organizationId: auth.organizationId,
    userId: auth.userId,
    templateId: template.id,
    assignees: resolution.assignable,
    dueDate,
    note
  })

  const racedIds = new Set(raced.map(person => person.personnelId))

  const final: AssigneeResolution = {
    ...resolution,
    assignable: resolution.assignable.filter(person => !racedIds.has(person.personnelId)),
    alreadyAssigned: [...resolution.alreadyAssigned, ...raced.map(person => ({ raw: person.raw, name: person.name }))]
  }

  // One audit entry per request: personnel ids, never names or answers.
  await writeForgeAudit({
    actorUserId: auth.userId,
    organizationId: auth.organizationId,
    action: 'form_assignment.created',
    entityType: 'form_template',
    entityId: template.id,
    afterValue: {
      template_id: template.id,
      assignment_count: created.length,
      personnel_ids: final.assignable.map(person => person.personnelId),
      due_date: dueDate
    }
  }).catch(() => undefined)

  revalidatePath('/forms/assignments')

  return { ok: true, created: created.length, templateTitle: template.title, resolution: final }
}

/** Cancels an open assignment the assigner can see. A draft already started stays a draft. */
export const cancelFormAssignment = async (assignmentId: string): Promise<{ ok: true } | Failure> => {
  const auth = await assigner()

  if (!auth) return NO_PERMISSION
  if (typeof assignmentId !== 'string' || !/^[0-9a-f-]{36}$/i.test(assignmentId)) return { ok: false, error: 'Assignment not found.' }

  const supabase = createServiceRoleClient() as any

  const { data: row } = await supabase
    .from('forge_form_assignments')
    .select('id, status, template_id, personnel_id, location_id, division_id, assigned_by')
    .eq('organization_id', auth.organizationId)
    .eq('id', assignmentId)
    .maybeSingle()

  if (!row) return { ok: false, error: 'Assignment not found.' }

  if (row.assigned_by !== auth.userId && auth.scope !== 'organization') {
    const assignments = await getTenantScopeAssignments({ organizationId: auth.organizationId, userId: auth.userId })

    if (!personWithinAssignScope(auth.scope, assignments, row)) return { ok: false, error: 'Assignment not found.' }
  }

  if (row.status !== 'open') return { ok: false, error: row.status === 'completed' ? 'This assignment is already completed.' : 'This assignment is already cancelled.' }

  const now = new Date().toISOString()

  const { data, error } = await supabase
    .from('forge_form_assignments')
    .update({ status: 'cancelled', cancelled_at: now, cancelled_by: auth.userId, updated_at: now })
    .eq('organization_id', auth.organizationId)
    .eq('id', row.id)
    .eq('status', 'open')
    .select('id')

  if (error) return { ok: false, error: 'Unable to cancel the assignment. Try again.' }
  if (!data?.length) return { ok: false, error: 'The assignment changed meanwhile. Reload and try again.' }

  await writeForgeAudit({
    actorUserId: auth.userId,
    organizationId: auth.organizationId,
    action: 'form_assignment.cancelled',
    entityType: 'form_assignment',
    entityId: row.id,
    beforeValue: { status: 'open' },
    afterValue: { status: 'cancelled', template_id: row.template_id, personnel_id: row.personnel_id }
  }).catch(() => undefined)

  revalidatePath('/forms/assignments')
  revalidatePath('/forms/assigned')

  return { ok: true }
}

/** People the assigner may pick, by name or employee number. */
export const searchPeopleToAssign = async (query: string): Promise<{ ok: true; people: AssignablePersonOption[] } | Failure> => {
  const auth = await assigner()

  if (!auth) return NO_PERMISSION

  return { ok: true, people: await searchAssignablePeople({ ...auth, query: String(query || '') }) }
}
