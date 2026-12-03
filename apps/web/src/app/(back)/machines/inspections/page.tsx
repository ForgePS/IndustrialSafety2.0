import type { Metadata } from 'next'
import Link from 'next/link'
import { Button } from '@repo/ui/components/ui/button'
import { Card, CardContent } from '@repo/ui/components/ui/card'

import MachineTabs from '@/components/machines/MachineTabs'
import { formatWhen } from '@/components/permits/format'
import { companyTimeZone, listInspectionsInScope, listMachines, machineRights } from '@/lib/forgeMachineAccess'
import { formatDate, INSPECTION_KIND_LABELS, isUuid, todayIn } from '@/lib/forgeMachineRules'
import { requireTenantPermission } from '@/lib/forgeTenantAuth'

export const metadata: Metadata = { title: 'Machine inspections' }

const DATE = /^\d{4}-\d{2}-\d{2}$/
const SHOWN = 500

/** Port slice 21: machine inspections across the machines in scope, with machine, kind, result and since filters. */
const InspectionsPage = async ({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) => {
  const context = await requireTenantPermission('machines.view')
  const organizationId = context.activeOrganization.id
  const rights = await machineRights(organizationId, context.user.id, context.access)
  const query = await searchParams
  const one = (key: string) => (typeof query[key] === 'string' ? (query[key] as string) : '')
  const timeZone = await companyTimeZone(organizationId)
  const today = todayIn(timeZone)
  const machineId = isUuid(one('machine')) ? one('machine') : ''
  const kind = one('kind') === 'pre_use' || one('kind') === 'periodic' ? one('kind') : ''
  const result = one('result') === 'pass' || one('result') === 'fail' ? one('result') : ''
  const chosen = DATE.test(one('since')) ? one('since') : ''
  const since = chosen || todayIn(timeZone, new Date(Date.now() - 90 * 86400_000))

  const [rows, machines] = await Promise.all([
    listInspectionsInScope({ organizationId, rights, since, kind: kind || undefined, result: result || undefined }),
    listMachines({ organizationId, rights, includeRetired: true })
  ])

  const names = new Map(machines.map(machine => [machine.id, machine.asset.name]))
  const inspections = (rows as any[]).filter(row => !machineId || row.machine_id === machineId)
  const field = 'bg-background rounded-md border px-3 py-2 text-sm'

  return (
    <div className='flex flex-col gap-6'>
      <div>
        <h1 className='text-textPrimary text-3xl font-bold'>Inspections</h1>
        <p className='text-textSecondary mt-2'>
          Pre-use and periodic machine inspections, with every safeguard checked (1910.212, 1910.217(e)). {chosen ? '' : 'Showing the last 90 days.'}
        </p>
      </div>
      <MachineTabs active='inspections' canManage={Boolean(rights.manage)} />
      <form method='get' className='flex flex-wrap items-end gap-2' data-inspection-filters>
        <label className='flex flex-col gap-1 text-xs font-medium'>
          Machine
          <select name='machine' defaultValue={machineId} className={field}>
            <option value=''>All</option>
            {machines.map(machine => (
              <option key={machine.id} value={machine.id}>
                {machine.asset.name}
              </option>
            ))}
          </select>
        </label>
        <label className='flex flex-col gap-1 text-xs font-medium'>
          Kind
          <select name='kind' defaultValue={kind} className={field}>
            <option value=''>All</option>
            <option value='pre_use'>Pre-use</option>
            <option value='periodic'>Periodic</option>
          </select>
        </label>
        <label className='flex flex-col gap-1 text-xs font-medium'>
          Result
          <select name='result' defaultValue={result} className={field}>
            <option value=''>All</option>
            <option value='pass'>Passed</option>
            <option value='fail'>Failed</option>
          </select>
        </label>
        <label className='flex flex-col gap-1 text-xs font-medium'>
          Since
          <input type='date' name='since' defaultValue={chosen} max={today} className={field} />
        </label>
        <Button type='submit' variant='outline' size='sm'>
          Filter
        </Button>
      </form>
      {inspections.length ? (
        <Card>
          <CardContent className='overflow-x-auto p-0'>
            <table className='w-full border-collapse text-sm' data-inspection-list>
              <thead>
                <tr className='border-b text-left'>
                  <th className='px-4 py-2 font-semibold'>Date</th>
                  <th className='px-4 py-2 font-semibold'>Machine</th>
                  <th className='px-4 py-2 font-semibold'>Kind</th>
                  <th className='px-4 py-2 font-semibold'>Inspector</th>
                  <th className='px-4 py-2 font-semibold'>Result</th>
                </tr>
              </thead>
              <tbody>
                {inspections.slice(0, SHOWN).map(row => (
                  <tr key={row.id} className='border-b last:border-0' data-inspection-row={names.get(row.machine_id) || ''} data-inspection-kind={row.kind}>
                    <td className='px-4 py-2'>
                      <Link href={'/machines/inspections/' + row.id} className='text-primary hover:underline'>
                        {row.kind === 'pre_use' ? formatWhen(row.performed_at, timeZone) : formatDate(row.inspected_on)}
                      </Link>
                    </td>
                    <td className='px-4 py-2'>
                      <Link href={'/machines/' + row.machine_id} className='hover:underline'>
                        {names.get(row.machine_id) || 'Unknown'}
                      </Link>
                    </td>
                    <td className='px-4 py-2'>{INSPECTION_KIND_LABELS[row.kind as 'pre_use' | 'periodic'] || row.kind}</td>
                    <td className='px-4 py-2'>
                      {row.inspector_name}
                      {row.source === 'qr_scan' ? <span className='text-textSecondary text-xs'> (QR scan)</span> : null}
                    </td>
                    <td className='px-4 py-2' data-inspection-result={row.result}>
                      <span className={row.result === 'fail' ? 'text-error font-semibold' : ''}>{row.result === 'pass' ? 'Passed' : 'Failed'}</span>
                      {row.took_out_of_service ? <span className='text-error text-xs'> · taken out of service</span> : null}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            {inspections.length > SHOWN ? <p className='text-textSecondary p-4 text-sm'>Showing the latest {SHOWN} of {inspections.length}. Narrow the dates to see more.</p> : null}
          </CardContent>
        </Card>
      ) : (
        <Card>
          <CardContent className='text-textSecondary p-6 text-center text-sm'>No inspections match.</CardContent>
        </Card>
      )}
    </div>
  )
}

export default InspectionsPage
