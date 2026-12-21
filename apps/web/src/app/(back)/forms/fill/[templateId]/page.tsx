import { randomUUID } from 'node:crypto'

import Link from 'next/link'
import { notFound } from 'next/navigation'
import type { Metadata } from 'next'
import { Button } from '@repo/ui/components/ui/button'
import { Card, CardDescription, CardHeader, CardTitle } from '@repo/ui/components/ui/card'
import { createServiceRoleClient } from '@repo/supabase/server'

import FormSubmissionEditor from '@/components/forms/FormSubmissionEditor'
import { loadLatestTemplateVersion } from '@/lib/forgeFormAccess'
import { loadOwnOpenAssignment } from '@/lib/forgeFormAssignments'
import { prefillFormAnswers } from '@/lib/forgeFormRules'
import { dotContext, loadCompanyDriverInScope } from '@/lib/forgeDotServer'
import { formPlacementOptions } from '@/lib/forgeFormSubmissions'
import { getUserNames } from '@/lib/forgeLoto'
import { requireTenantPermission } from '@/lib/forgeTenantAuth'

export const metadata: Metadata = { title: 'Fill Out Form' }

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

const FillFormPage = async ({
  params,
  searchParams
}: {
  params: Promise<{ templateId: string }>
  searchParams: Promise<Record<string, string | string[] | undefined>>
}) => {
  const context = await requireTenantPermission('forms.submit')
  const { templateId } = await params
  const query = await searchParams
  const assignmentParam = typeof query.assignment === 'string' ? query.assignment : null
  const companyDriverParam = typeof query.companyDriver === 'string' && UUID.test(query.companyDriver) ? query.companyDriver : null
  const organizationId = context.activeOrganization.id

  if (!UUID.test(templateId)) notFound()

  const { data: template } = await (createServiceRoleClient() as any)
    .from('forge_form_templates')
    .select('id, title, description, status')
    .eq('organization_id', organizationId)
    .eq('id', templateId)
    .maybeSingle()

  if (!template) notFound()

  const version = template.status === 'archived' ? null : await loadLatestTemplateVersion({ organizationId, templateId })

  const header = (
    <div>
      <p className='text-primary text-sm font-semibold uppercase tracking-wide'>{context.activeOrganization.name} / Forms</p>
      <h1 className='text-textPrimary mt-1 text-3xl font-bold'>{version?.title || template.title}</h1>
      {template.description ? <p className='text-textSecondary mt-2 whitespace-pre-wrap'>{template.description}</p> : null}
    </div>
  )

  if (!version) {
    return (
      <div className='flex flex-col gap-6'>
        {header}
        <Card data-form-unavailable>
          <CardHeader>
            <CardTitle>This form cannot be filled out</CardTitle>
            <CardDescription>
              {template.status === 'archived' ? 'The form has been archived.' : 'The form has not been published yet. Ask a form manager to publish it.'}
            </CardDescription>
          </CardHeader>
        </Card>
        <div>
          <Button variant='outline' asChild>
            <Link href='/forms'>Back to forms</Link>
          </Button>
        </div>
      </div>
    )
  }

  // Filling a form assigned to you: the submission completes the assignment.
  const assignment = assignmentParam ? await loadOwnOpenAssignment({ organizationId, userId: context.user.id, assignmentId: assignmentParam, templateId }) : null

  // Opened from a company driver (MVR consent): the submission is about that driver, and what the roster knows
  // about them starts the answers. Needs DOT edit on that driver.
  const driverLoaded = companyDriverParam ? await loadCompanyDriverInScope(await dotContext('dot.edit', { forRoute: true }), companyDriverParam) : null
  const companyDriver = driverLoaded && 'ok' in driverLoaded ? driverLoaded.row : null
  const initialAnswers = companyDriver
    ? prefillFormAnswers(version.schema.fields, {
        employeeNumber: companyDriver.employee_number,
        name: companyDriver.driver_name,
        licenseNumber: companyDriver.license_number,
        licenseState: companyDriver.license_state,
        dateOfBirth: companyDriver.date_of_birth
      })
    : {}

  const [placement, names] = await Promise.all([
    formPlacementOptions({ organizationId, userId: context.user.id, scope: context.permission.scope ?? null }),
    getUserNames({ organizationId, userIds: [context.user.id, assignment?.assigned_by] })
  ])

  return (
    <div className='flex flex-col gap-6'>
      {header}
      <p className='text-textSecondary -mt-4 text-sm'>Version {version.version}</p>
      {assignmentParam ? (
        assignment ? (
          <div className='bg-card rounded-lg border p-4 text-sm' data-testid='form-assignment-banner'>
            <div className='text-textPrimary font-semibold'>
              Assigned to you{assignment.assigned_by && names[assignment.assigned_by] ? ` by ${names[assignment.assigned_by]}` : ''}
              {assignment.due_date ? `, due ${assignment.due_date}` : ''}
            </div>
            {assignment.note ? <p className='text-textSecondary mt-1 whitespace-pre-wrap'>{assignment.note}</p> : null}
            <p className='text-textSecondary mt-1'>Submitting this form completes the assignment.</p>
          </div>
        ) : (
          <div className='text-warning rounded-lg border p-4 text-sm' data-testid='form-assignment-closed'>
            This form is no longer assigned to you (it was completed or cancelled). You can still fill it out on its own.
          </div>
        )
      ) : null}
      {companyDriver ? (
        <div className='bg-card rounded-lg border p-4 text-sm' data-testid='form-company-driver-banner'>
          <div className='text-textPrimary font-semibold'>For company driver {companyDriver.driver_name}</div>
          <p className='text-textSecondary mt-1'>
            The submission is filed on this driver. Submitting it records their MVR consent.{' '}
            <Link className='text-primary hover:underline' href={'/dot/company-drivers/' + companyDriver.id}>
              Back to the driver
            </Link>
          </p>
        </div>
      ) : null}
      <FormSubmissionEditor
        templateId={template.id}
        submissionId={randomUUID()}
        isNew
        schema={version.schema}
        initialAnswers={initialAnswers}
        status={null}
        rowVersion={null}
        locations={placement.locations}
        divisions={placement.divisions}
        initialLocationId={null}
        initialDivisionId={null}
        defaultSignerName={names[context.user.id] || context.user.email || ''}
        assignmentId={assignment?.id || null}
        companyDriverId={companyDriver?.id || null}
      />
    </div>
  )
}

export default FillFormPage
