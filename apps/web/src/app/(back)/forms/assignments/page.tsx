import Link from 'next/link'
import type { Metadata } from 'next'
import { TbForms } from 'react-icons/tb'
import { Badge } from '@repo/ui/components/ui/badge'
import { Button } from '@repo/ui/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@repo/ui/components/ui/card'
import { Input } from '@repo/ui/components/ui/input'
import { Label } from '@repo/ui/components/ui/label'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@repo/ui/components/ui/table'
import { createServiceRoleClient } from '@repo/supabase/server'

import FormAssignPanel, { CancelAssignmentButton } from '@/components/forms/FormAssignPanel'
import { FormsTabs } from '@/components/forms/FormBuilderLibrary'
import { FORM_ASSIGNMENT_STATUS_LABELS, assignmentDisplayStatus } from '@/lib/forgeFormAssignmentRules'
import { CLOSED_ASSIGNMENT_LIST_LIMIT, listFormAssignments } from '@/lib/forgeFormAssignments'
import { requireTenantPermission } from '@/lib/forgeTenantAuth'

export const metadata: Metadata = { title: 'Assign Forms' }

const one = (value: string | string[] | undefined) => (Array.isArray(value) ? value[0] : value) || ''

const selectClass = 'border-input bg-background h-10 rounded-md border px-3 text-sm'

const statusVariant = (status: string) => (status === 'completed' ? 'tonalSuccess' : status === 'overdue' ? 'secondary' : status === 'cancelled' ? 'outline' : 'tonalPrimary')

/**
 * Forms assigned to individual people (forms.assign): assign a published form by employee number, and follow the
 * open, completed and cancelled assignments within the assigner's scope.
 */
const FormAssignmentsPage = async ({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) => {
  const context = await requireTenantPermission('forms.assign')
  const organizationId = context.activeOrganization.id
  const params = await searchParams
  const scope = context.permission.scope ?? null
  const allowed = (key: string) => context.access.effective.some(item => item.permissionKey === key && item.allowed)
  const canAssign = ['organization', 'location', 'division'].includes(scope || '')
  const status = ['open', 'completed', 'cancelled'].includes(one(params.status)) ? one(params.status) : 'open'
  const filters = { status, templateId: one(params.form), q: one(params.q) }

  const [{ data: templates }, list] = await Promise.all([
    (createServiceRoleClient() as any)
      .from('forge_form_templates')
      .select('id, title')
      .eq('organization_id', organizationId)
      .eq('status', 'active')
      .gt('current_version', 0)
      .order('title'),
    canAssign ? listFormAssignments({ organizationId, userId: context.user.id, scope, filters }) : Promise.resolve({ items: [], truncated: false })
  ])

  const today = new Date().toISOString().slice(0, 10)
  const forms = (templates || []) as { id: string; title: string }[]

  return (
    <div className='flex flex-col gap-6'>
      <div>
        <h1 className='text-textPrimary flex items-center gap-3 text-3xl font-bold'>
          <TbForms />
          Assign forms to people
        </h1>
        <p className='text-textSecondary mt-2'>Pick employees by employee number; each one then owes the form until they submit it.</p>
      </div>

      <FormsTabs active='assignments' canManage={allowed('forms.manage')} canSubmit={allowed('forms.submit')} canAssign />

      {canAssign ? (
        <FormAssignPanel key={organizationId} templates={forms} initialTemplateId={filters.templateId} />
      ) : (
        <Card>
          <CardHeader>
            <CardTitle>Assigning needs a location, division or company scope</CardTitle>
            <CardDescription>Your Assign Forms permission covers only your own records. Ask a company administrator to scope it to your locations.</CardDescription>
          </CardHeader>
        </Card>
      )}

      <Card>
        <CardHeader>
          <CardTitle>Assignments</CardTitle>
          <CardDescription>
            {scope === 'organization' ? 'Every assignment in the company.' : 'Assignments for people at your locations or divisions, and the ones you made.'}
          </CardDescription>
        </CardHeader>
        <CardContent className='flex flex-col gap-4'>
          <form className='grid gap-3 md:grid-cols-[180px_1fr_1fr_auto]' method='get'>
            <div className='flex flex-col gap-1'>
              <Label htmlFor='filter-status'>Status</Label>
              <select id='filter-status' name='status' defaultValue={filters.status} className={selectClass}>
                <option value='open'>Open</option>
                <option value='completed'>Completed</option>
                <option value='cancelled'>Cancelled</option>
              </select>
            </div>
            <div className='flex flex-col gap-1'>
              <Label htmlFor='filter-form'>Form</Label>
              <select id='filter-form' name='form' defaultValue={filters.templateId} className={selectClass}>
                <option value=''>All forms</option>
                {forms.map(form => (
                  <option key={form.id} value={form.id}>
                    {form.title}
                  </option>
                ))}
              </select>
            </div>
            <div className='flex flex-col gap-1'>
              <Label htmlFor='filter-q'>Person or number</Label>
              <Input id='filter-q' name='q' defaultValue={filters.q} placeholder='Search...' />
            </div>
            <div className='flex items-end'>
              <Button type='submit' variant='outline'>
                Filter
              </Button>
            </div>
          </form>

          <div className='text-textSecondary text-sm' data-testid='assignment-count'>
            {list.items.length.toLocaleString('en-US')} {filters.status} assignment{list.items.length === 1 ? '' : 's'}
            {list.truncated ? ` (the newest ${CLOSED_ASSIGNMENT_LIST_LIMIT.toLocaleString('en-US')}; filter by form to see others)` : ''}
          </div>

          {list.items.length ? (
            <div className='overflow-x-auto'>
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Person</TableHead>
                    <TableHead>Form</TableHead>
                    <TableHead>Status</TableHead>
                    <TableHead>Due</TableHead>
                    <TableHead>Assigned</TableHead>
                    <TableHead>{filters.status === 'completed' ? 'Submission' : ''}</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {list.items.map(item => {
                    const status = assignmentDisplayStatus({ status: item.status, due_date: item.dueDate }, today)

                    return (
                      <TableRow key={item.id} data-assignment-row={item.employeeNumber || item.personnelId}>
                        <TableCell>
                          <div className='font-medium'>{item.personName}</div>
                          <div className='text-textSecondary text-xs'>{item.employeeNumber || 'No employee number'}</div>
                        </TableCell>
                        <TableCell>{item.templateTitle}</TableCell>
                        <TableCell>
                          <Badge size='sm' variant={statusVariant(status)}>
                            {FORM_ASSIGNMENT_STATUS_LABELS[status]}
                          </Badge>
                        </TableCell>
                        <TableCell>{item.dueDate || '—'}</TableCell>
                        <TableCell>
                          <div>{new Date(item.assignedAt).toLocaleDateString()}</div>
                          {item.assignedByName ? <div className='text-textSecondary text-xs'>by {item.assignedByName}</div> : null}
                        </TableCell>
                        <TableCell>
                          {item.status === 'open' ? <CancelAssignmentButton assignmentId={item.id} /> : null}
                          {item.status === 'completed' && item.completedSubmissionId ? (
                            <Link href={`/forms/submissions/${item.completedSubmissionId}`} className='text-primary text-sm hover:underline'>
                              {item.completedAt ? new Date(item.completedAt).toLocaleDateString() : 'Open'}
                            </Link>
                          ) : null}
                          {item.status === 'cancelled' && item.cancelledAt ? <span className='text-textSecondary text-sm'>{new Date(item.cancelledAt).toLocaleDateString()}</span> : null}
                        </TableCell>
                      </TableRow>
                    )
                  })}
                </TableBody>
              </Table>
            </div>
          ) : (
            <p className='text-textSecondary text-sm'>No {filters.status} assignments.</p>
          )}
        </CardContent>
      </Card>
    </div>
  )
}

export default FormAssignmentsPage
