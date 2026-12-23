import { randomUUID } from 'node:crypto'

import type { Metadata } from 'next'
import Link from 'next/link'
import { notFound } from 'next/navigation'
import { createServiceRoleClient } from '@repo/supabase/server'

import FieldFormFiller from '@/components/field/FieldFormFiller'
import FieldUnavailable from '@/components/field/FieldUnavailable'
import { fieldPage } from '@/lib/forgeField'
import { fieldFormsAvailable } from '@/lib/forgeFieldForms'
import { defaultFormLocation, FIELD_FORMS_PATH, isUuid } from '@/lib/forgeFieldFormsRules'
import { loadLatestTemplateVersion } from '@/lib/forgeFormAccess'
import { loadOwnOpenAssignment } from '@/lib/forgeFormAssignments'
import { formPlacementOptions } from '@/lib/forgeFormSubmissions'
import { getUserNames } from '@/lib/forgeLoto'

export const metadata: Metadata = { title: 'Fill out a form' }

/**
 * Field slice F5: fill out a form (the full site's /forms/fill/<id>). The latest published version, with the location
 * chosen in the Field app filled in when the form may be placed there. `?assignment=` fills one of the person's open
 * assignments, which the submission then completes.
 */
const FieldFillForm = async ({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ assignment?: string }> }) => {
  const session = await fieldPage()

  if (!fieldFormsAvailable(session)) return <FieldUnavailable title='Forms' />

  const { id } = await params
  const { assignment: assignmentParam } = await searchParams
  const { organizationId, userId } = session

  if (!isUuid(id)) notFound()

  const { data: template } = await (createServiceRoleClient() as any)
    .from('forge_form_templates')
    .select('id, title, description, status')
    .eq('organization_id', organizationId)
    .eq('id', id)
    .maybeSingle()

  if (!template) notFound()

  const version = template.status === 'archived' ? null : await loadLatestTemplateVersion({ organizationId, templateId: template.id })

  if (!version) {
    return (
      <FieldUnavailable
        title={template.title}
        message={template.status === 'archived' ? 'This form has been archived and can’t be filled out.' : 'This form hasn’t been published yet. Ask a form manager to publish it.'}
      />
    )
  }

  const submitScope = session.access.effective.find(item => item.permissionKey === 'forms.submit' && item.allowed)?.scope ?? null

  const [assignment, placement] = await Promise.all([
    isUuid(assignmentParam) ? loadOwnOpenAssignment({ organizationId, userId, assignmentId: assignmentParam, templateId: template.id }) : Promise.resolve(null),
    formPlacementOptions({ organizationId, userId, scope: submitScope })
  ])

  const names = await getUserNames({ organizationId, userIds: [userId, assignment?.assigned_by] })

  return (
    <div className='flex flex-col gap-4'>
      <div>
        <Link href={FIELD_FORMS_PATH} className='text-primary inline-block min-h-11 py-2 text-sm font-semibold'>
          ← Forms
        </Link>
        <h1 className='text-textPrimary text-2xl font-extrabold' data-testid='field-form-title'>
          {version.title || template.title}
        </h1>
        <p className='text-textSecondary text-sm'>Version {version.version}</p>
        {template.description ? <p className='text-textSecondary mt-1 whitespace-pre-wrap text-sm'>{template.description}</p> : null}
      </div>

      {assignmentParam ? (
        assignment ? (
          <div className='rounded-lg border border-sky-200 bg-sky-50 p-3 text-sm text-sky-900' data-testid='field-form-assignment'>
            <p className='font-semibold'>
              Assigned to you{assignment.assigned_by && names[assignment.assigned_by] ? ` by ${names[assignment.assigned_by]}` : ''}
              {assignment.due_date ? `, due ${assignment.due_date}` : ''}
            </p>
            {assignment.note ? <p className='mt-1 whitespace-pre-wrap'>{assignment.note}</p> : null}
            <p className='mt-1'>Submitting this form completes it.</p>
          </div>
        ) : (
          <p className='rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900' data-testid='field-form-assignment-closed'>
            This form is no longer assigned to you (it was completed or cancelled). You can still fill it out on its own.
          </p>
        )
      ) : null}

      <FieldFormFiller
        organizationId={organizationId}
        userId={userId}
        templateId={template.id}
        templateVersionId={version.id}
        title={version.title || template.title}
        submissionId={randomUUID()}
        isNew
        schema={version.schema}
        initialAnswers={{}}
        rowVersion={null}
        serverUpdatedAt={null}
        locations={placement.locations}
        divisions={placement.divisions}
        initialLocationId={defaultFormLocation(session.locationId, placement.locations)}
        initialDivisionId={null}
        defaultSignerName={names[userId] || session.user.email || ''}
        assignmentId={assignment?.id || null}
      />
    </div>
  )
}

export default FieldFillForm
