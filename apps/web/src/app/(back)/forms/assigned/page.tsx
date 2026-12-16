import Link from 'next/link'
import type { Metadata } from 'next'
import { TbForms } from 'react-icons/tb'
import { Badge } from '@repo/ui/components/ui/badge'
import { Button } from '@repo/ui/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@repo/ui/components/ui/card'

import { FormsTabs } from '@/components/forms/FormBuilderLibrary'
import { FORM_ASSIGNMENT_STATUS_LABELS, assignmentDisplayStatus } from '@/lib/forgeFormAssignmentRules'
import type { MyFormAssignment } from '@/lib/forgeFormAssignments'
import { listMyFormAssignments } from '@/lib/forgeFormAssignments'
import { requireTenantPermission } from '@/lib/forgeTenantAuth'

export const metadata: Metadata = { title: 'Forms Assigned to Me' }

/**
 * The forms the signed-in person owes: open assignments made to their personnel record (matched through
 * forge_personnel.auth_user_id), each with Fill out (or Continue for a draft already started), and the ones they
 * completed recently.
 */
const AssignedFormsPage = async () => {
  const context = await requireTenantPermission('forms.submit')
  const organizationId = context.activeOrganization.id
  const allowed = (key: string) => context.access.effective.some(item => item.permissionKey === key && item.allowed)
  const mine = await listMyFormAssignments({ organizationId, userId: context.user.id })
  const today = new Date().toISOString().slice(0, 10)

  const action = (item: MyFormAssignment) => {
    if (item.templateStatus !== 'active' || !item.templatePublished) return <span className='text-textSecondary text-sm'>This form is not available right now.</span>

    if (item.draftSubmissionId) {
      return (
        <Button asChild>
          <Link href={`/forms/submissions/${item.draftSubmissionId}/edit`}>Continue draft</Link>
        </Button>
      )
    }

    return (
      <Button asChild>
        <Link href={`/forms/fill/${item.templateId}?assignment=${item.id}`}>Fill out</Link>
      </Button>
    )
  }

  return (
    <div className='flex flex-col gap-6'>
      <div>
        <h1 className='text-textPrimary flex items-center gap-3 text-3xl font-bold'>
          <TbForms />
          Forms assigned to me
        </h1>
        <p className='text-textSecondary mt-2'>Forms a supervisor or administrator asked you to fill out. Submitting a form completes it.</p>
      </div>

      <FormsTabs active='assigned' canManage={allowed('forms.manage')} canSubmit canAssign={allowed('forms.assign')} />

      {!mine.linked ? (
        <Card data-testid='assigned-not-linked'>
          <CardHeader>
            <CardTitle>Your sign-in is not linked to an employee record</CardTitle>
            <CardDescription>Forms are assigned to employees by employee number. Ask an administrator to link your user to your personnel record.</CardDescription>
          </CardHeader>
        </Card>
      ) : (
        <>
          <Card>
            <CardHeader>
              <CardTitle>To do</CardTitle>
            </CardHeader>
            <CardContent>
              {mine.open.length ? (
                <ul className='flex flex-col gap-3' data-testid='assigned-open'>
                  {mine.open.map(item => {
                    const status = assignmentDisplayStatus({ status: item.status, due_date: item.dueDate }, today)

                    return (
                      <li key={item.id} data-assigned-form={item.templateTitle} className='flex flex-wrap items-center justify-between gap-3 rounded-lg border p-4'>
                        <div className='flex flex-col gap-1'>
                          <div className='text-textPrimary font-semibold'>{item.templateTitle}</div>
                          <div className='text-textSecondary flex flex-wrap items-center gap-2 text-sm'>
                            {status === 'overdue' ? (
                              <Badge size='sm' variant='secondary'>
                                {FORM_ASSIGNMENT_STATUS_LABELS.overdue}
                              </Badge>
                            ) : null}
                            <span>{item.dueDate ? `Due ${item.dueDate}` : 'No due date'}</span>
                            <span>
                              · Assigned {new Date(item.assignedAt).toLocaleDateString()}
                              {item.assignedByName ? ` by ${item.assignedByName}` : ''}
                            </span>
                            {item.draftSubmissionId ? <span>· Draft started</span> : null}
                          </div>
                          {item.note ? <p className='text-textSecondary whitespace-pre-wrap text-sm'>{item.note}</p> : null}
                        </div>
                        {action(item)}
                      </li>
                    )
                  })}
                </ul>
              ) : (
                <p className='text-textSecondary text-sm' data-testid='assigned-none'>
                  You have no forms to fill out.
                </p>
              )}
            </CardContent>
          </Card>

          {mine.completed.length ? (
            <Card>
              <CardHeader>
                <CardTitle>Completed</CardTitle>
              </CardHeader>
              <CardContent>
                <ul className='flex flex-col gap-2' data-testid='assigned-completed'>
                  {mine.completed.map(item => (
                    <li key={item.id} className='flex flex-wrap items-center justify-between gap-2 text-sm'>
                      <span className='text-textPrimary'>{item.templateTitle}</span>
                      <span className='text-textSecondary'>
                        {FORM_ASSIGNMENT_STATUS_LABELS.completed} {item.completedAt ? new Date(item.completedAt).toLocaleDateString() : ''}
                        {item.completedSubmissionId ? (
                          <>
                            {' · '}
                            <Link href={`/forms/submissions/${item.completedSubmissionId}`} className='text-primary hover:underline'>
                              View
                            </Link>
                          </>
                        ) : null}
                      </span>
                    </li>
                  ))}
                </ul>
              </CardContent>
            </Card>
          ) : null}
        </>
      )}
    </div>
  )
}

export default AssignedFormsPage
