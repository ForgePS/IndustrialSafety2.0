import { createServiceRoleClient } from '@repo/supabase/server'

import type { FieldSession } from '@/lib/forgeField'
import { fieldFormPath, fieldSubmissionPath, type FieldFormCard } from '@/lib/forgeFieldFormsRules'
import { countAnswerFields } from '@/lib/forgeFormBuilderRules'
import { listMyFormAssignments, type MyFormAssignment } from '@/lib/forgeFormAssignments'

/**
 * Field slice F5: what the Field app's Forms screen lists. It reads the same rows as the full site's library
 * (`/forms`), assigned forms (`/forms/assigned`) and submissions, limited to the person's own drafts and sends.
 * Saving goes through the full site's `saveFormSubmission`; nothing here writes.
 */

const db = () => createServiceRoleClient() as any

/** Whether the Field app offers forms to this person: the company has Forms and they may fill one out. */
export const fieldFormsAvailable = (session: FieldSession) => session.view.moduleRoutes.has('/forms') && session.view.permissions.has('forms.submit')

/** And training: the company has it and the person sees My Training. */
export const fieldTrainingAvailable = (session: FieldSession) => session.view.moduleRoutes.has('/my-training') && session.view.permissions.has('my_training.view')

export type FieldOwnSubmission = { id: string; number: string; title: string; status: string; updatedAt: string; href: string }

/** Active, published forms, with the number of questions on the version people fill. */
const publishedForms = async (organizationId: string): Promise<FieldFormCard[]> => {
  const { data: templates, error } = await db()
    .from('forge_form_templates')
    .select('id, title, description, category, location_id, current_version')
    .eq('organization_id', organizationId)
    .eq('status', 'active')
    .gt('current_version', 0)
    .order('title')

  if (error) throw new Error(error.message)

  const rows = (templates || []) as Array<{ id: string; title: string; description: string | null; category: string | null; location_id: string | null; current_version: number }>
  const counts = new Map<string, number>()

  for (let index = 0; index < rows.length; index += 100) {
    const chunk = rows.slice(index, index + 100)

    const { data } = await db()
      .from('forge_form_template_versions')
      .select('template_id, schema')
      .eq('organization_id', organizationId)
      .or(chunk.map(row => `and(template_id.eq.${row.id},version.eq.${Number(row.current_version)})`).join(','))

    for (const version of (data || []) as any[]) counts.set(version.template_id, countAnswerFields(version.schema?.fields))
  }

  return rows.map(row => ({ id: row.id, title: row.title, description: row.description, category: row.category, locationId: row.location_id, fieldCount: counts.get(row.id) || 0 }))
}

/** The person's own submissions: drafts to finish, and the last few sent. */
const ownSubmissions = async (organizationId: string, userId: string) => {
  const columns = 'id, submission_number, title, status, updated_at'

  const [drafts, sent] = await Promise.all([
    db()
      .from('forge_form_submissions')
      .select(columns)
      .eq('organization_id', organizationId)
      .eq('created_by', userId)
      .eq('status', 'draft')
      .order('updated_at', { ascending: false })
      .limit(25),
    db()
      .from('forge_form_submissions')
      .select(columns)
      .eq('organization_id', organizationId)
      .or(`created_by.eq.${userId},submitted_by.eq.${userId}`)
      .in('status', ['pending_signature', 'submitted'])
      .order('updated_at', { ascending: false })
      .limit(10)
  ])

  if (drafts.error) throw new Error(drafts.error.message)
  if (sent.error) throw new Error(sent.error.message)

  const toItem = (row: any): FieldOwnSubmission => ({
    id: row.id,
    number: row.submission_number,
    title: row.title,
    status: row.status,
    updatedAt: row.updated_at,
    href: fieldSubmissionPath(row.id)
  })

  return { drafts: ((drafts.data || []) as any[]).map(toItem), sent: ((sent.data || []) as any[]).map(toItem) }
}

export type FieldAssignedForm = MyFormAssignment & { href: string | null }

export const loadFieldForms = async (session: FieldSession) => {
  const { organizationId, userId } = session

  const [forms, mine, assignments] = await Promise.all([publishedForms(organizationId), ownSubmissions(organizationId, userId), listMyFormAssignments({ organizationId, userId })])

  const assigned: FieldAssignedForm[] = assignments.open.map(item => ({
    ...item,
    href: item.templateStatus !== 'active' || !item.templatePublished ? null : item.draftSubmissionId ? fieldSubmissionPath(item.draftSubmissionId) : fieldFormPath(item.templateId, item.id)
  }))

  // A draft started against an assignment is shown on the assignment, not twice.
  const assignedDrafts = new Set(assigned.map(item => item.draftSubmissionId).filter(Boolean))

  return { forms, assigned, linked: assignments.linked, drafts: mine.drafts.filter(draft => !assignedDrafts.has(draft.id)), sent: mine.sent }
}
