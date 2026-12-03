import type { Metadata } from 'next'
import Link from 'next/link'
import { Button } from '@repo/ui/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@repo/ui/components/ui/card'

import { AssessmentStatusBadge, DueBadge } from '@/components/machines/MachineStatusBadge'
import MachineTabs from '@/components/machines/MachineTabs'
import { companyTimeZone, listAssessments, listMachines, loadMachineSettings, machineRights, personnelNames, rightsAt } from '@/lib/forgeMachineAccess'
import { ASSESSMENT_STATUS_LABELS, formatDate, reviewDue, todayIn } from '@/lib/forgeMachineRules'
import { requireTenantPermission } from '@/lib/forgeTenantAuth'

export const metadata: Metadata = { title: 'Guarding risk assessments' }

/** Port slice 21: guarding risk assessments across the machines in scope, and the machines that need one (missing or due for review). */
const AssessmentsPage = async ({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) => {
  const context = await requireTenantPermission('machines.view')
  const organizationId = context.activeOrganization.id
  const rights = await machineRights(organizationId, context.user.id, context.access)
  const raw = (await searchParams).status
  const status = typeof raw === 'string' && raw in ASSESSMENT_STATUS_LABELS ? raw : ''

  const [machines, timeZone, settings] = await Promise.all([listMachines({ organizationId, rights }), companyTimeZone(organizationId), loadMachineSettings(organizationId)])
  const today = todayIn(timeZone)
  const assessments = machines.length ? await listAssessments({ organizationId, machineIds: machines.map(machine => machine.id), status: status || undefined }) : []

  const assessors = await personnelNames(
    organizationId,
    assessments.map(row => row.assessor_personnel_id)
  )

  const byId = new Map(machines.map(machine => [machine.id, machine]))
  const drafts = new Set(assessments.filter(row => row.status === 'draft').map(row => row.machine_id))

  const due = machines
    .map(machine => ({ machine, ...reviewDue(machine.assessment_due_on, today, settings.expiry_notice_days) }))
    .filter(row => row.standing !== 'current')
    .sort((a, b) => String(a.dueOn || '').localeCompare(String(b.dueOn || '')))

  const field = 'bg-background rounded-md border px-3 py-2 text-sm'

  return (
    <div className='flex flex-col gap-6'>
      <div>
        <h1 className='text-textPrimary text-3xl font-bold'>Guarding risk assessments</h1>
        <p className='text-textSecondary mt-2'>
          Each task and hazard rated for severity and probability, the safeguards chosen, and the risk that remains (ANSI B11.0, B11.19). Reviewed every {settings.assessment_review_months} months.
        </p>
      </div>
      <MachineTabs active='assessments' canManage={Boolean(rights.manage)} />

      <Card data-assessments-due>
        <CardHeader>
          <CardTitle className='text-lg'>
            Missing or due for review <span className='text-textSecondary text-sm font-normal'>({due.length})</span>
          </CardTitle>
        </CardHeader>
        <CardContent>
          {due.length ? (
            <ul className='flex flex-col gap-2 text-sm'>
              {due.map(row => {
                const here = rightsAt(rights, row.machine.asset.location_id)

                return (
                  <li key={row.machine.id} className='flex flex-wrap items-center justify-between gap-2' data-assessment-due={row.machine.asset.name}>
                    <span>
                      <Link href={'/machines/' + row.machine.id} className='text-primary font-medium hover:underline'>
                        {row.machine.asset.name}
                      </Link>{' '}
                      <span className='text-textSecondary'>{row.machine.asset.asset_number}</span>
                    </span>
                    <span className='flex items-center gap-2'>
                      <DueBadge standing={row.standing} dueOn={row.dueOn} />
                      {(here.assess || here.manage) && !drafts.has(row.machine.id) ? (
                        <Button asChild size='sm' variant='outline'>
                          <Link href={`/machines/${row.machine.id}/assessments/new`}>Start</Link>
                        </Button>
                      ) : null}
                    </span>
                  </li>
                )
              })}
            </ul>
          ) : (
            <p className='text-textSecondary text-sm'>Every machine has a current guarding risk assessment.</p>
          )}
        </CardContent>
      </Card>

      <form method='get' className='flex flex-wrap items-end gap-2'>
        <label className='flex flex-col gap-1 text-xs font-medium'>
          Status
          <select name='status' defaultValue={status} className={field}>
            <option value=''>All</option>
            {Object.entries(ASSESSMENT_STATUS_LABELS).map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </select>
        </label>
        <Button type='submit' variant='outline' size='sm'>
          Filter
        </Button>
      </form>
      {assessments.length ? (
        <Card>
          <CardContent className='overflow-x-auto p-0'>
            <table className='w-full border-collapse text-sm' data-assessment-list>
              <thead>
                <tr className='border-b text-left'>
                  <th className='px-4 py-2 font-semibold'>Assessment</th>
                  <th className='px-4 py-2 font-semibold'>Machine</th>
                  <th className='px-4 py-2 font-semibold'>Assessed</th>
                  <th className='px-4 py-2 font-semibold'>Led by</th>
                  <th className='px-4 py-2 font-semibold'>Review by</th>
                  <th className='px-4 py-2 font-semibold'>Status</th>
                </tr>
              </thead>
              <tbody>
                {assessments.map(row => {
                  const machine = byId.get(row.machine_id)

                  return (
                    <tr key={row.id} className='border-b last:border-0' data-assessment-row={row.assessment_number}>
                      <td className='px-4 py-2'>
                        <Link href={'/machines/assessments/' + row.id} className='text-primary font-medium hover:underline'>
                          {row.assessment_number}
                        </Link>
                      </td>
                      <td className='px-4 py-2'>{machine ? machine.asset.name : 'Unknown'}</td>
                      <td className='px-4 py-2'>{formatDate(row.assessed_on)}</td>
                      <td className='px-4 py-2'>{assessors.get(row.assessor_personnel_id) || ''}</td>
                      <td className='px-4 py-2'>{formatDate(row.next_review_on)}</td>
                      <td className='px-4 py-2'>
                        <AssessmentStatusBadge status={row.status} />
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </CardContent>
        </Card>
      ) : (
        <Card>
          <CardContent className='text-textSecondary p-6 text-center text-sm'>No assessments match.</CardContent>
        </Card>
      )}
    </div>
  )
}

export default AssessmentsPage
