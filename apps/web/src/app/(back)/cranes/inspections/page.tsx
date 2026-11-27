import type { Metadata } from 'next'
import Link from 'next/link'
import { Button } from '@repo/ui/components/ui/button'
import { Card, CardContent } from '@repo/ui/components/ui/card'

import CraneTabs from '@/components/cranes/CraneTabs'
import { formatWhen } from '@/components/permits/format'
import { companyTimeZone, craneRights, listCranes, listInspectionsInScope } from '@/lib/forgeCraneAccess'
import { formatDate, INSPECTION_KIND_LABELS, isUuid, todayIn } from '@/lib/forgeCraneRules'
import { requireTenantPermission } from '@/lib/forgeTenantAuth'

export const metadata: Metadata = { title: 'Crane inspections' }

const DATE = /^\d{4}-\d{2}-\d{2}$/
const SHOWN = 500

/** Port slice 20: crane inspections across the cranes in scope, with crane, kind, result and since filters. */
const InspectionsPage = async ({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) => {
  const context = await requireTenantPermission('cranes.view')
  const organizationId = context.activeOrganization.id
  const rights = await craneRights(organizationId, context.user.id, context.access)
  const query = await searchParams
  const one = (key: string) => (typeof query[key] === 'string' ? (query[key] as string) : '')
  const timeZone = await companyTimeZone(organizationId)
  const today = todayIn(timeZone)
  const craneId = isUuid(one('crane')) ? one('crane') : ''
  const kind = one('kind') === 'frequent' || one('kind') === 'periodic' ? one('kind') : ''
  const result = one('result') === 'pass' || one('result') === 'fail' ? one('result') : ''
  const chosen = DATE.test(one('since')) ? one('since') : ''
  const since = chosen || todayIn(timeZone, new Date(Date.now() - 90 * 86400_000))

  const [rows, cranes] = await Promise.all([
    listInspectionsInScope({ organizationId, rights, since, kind: kind || undefined, result: result || undefined }),
    listCranes({ organizationId, rights, includeRetired: true })
  ])

  const names = new Map(cranes.map(crane => [crane.id, crane.asset.name]))
  const inspections = (rows as any[]).filter(row => !craneId || row.crane_id === craneId)
  const field = 'bg-background rounded-md border px-3 py-2 text-sm'

  return (
    <div className='flex flex-col gap-6'>
      <div>
        <h1 className='text-textPrimary text-3xl font-bold'>Inspections</h1>
        <p className='text-textSecondary mt-2'>
          Shift (frequent) and periodic crane inspections (1910.179(j), 1926.1412). {chosen ? '' : 'Showing the last 90 days.'}
        </p>
      </div>
      <CraneTabs active='inspections' canManage={Boolean(rights.manage)} />
      <form method='get' className='flex flex-wrap items-end gap-2' data-inspection-filters>
        <label className='flex flex-col gap-1 text-xs font-medium'>
          Crane
          <select name='crane' defaultValue={craneId} className={field}>
            <option value=''>All</option>
            {cranes.map(crane => (
              <option key={crane.id} value={crane.id}>
                {crane.asset.name}
              </option>
            ))}
          </select>
        </label>
        <label className='flex flex-col gap-1 text-xs font-medium'>
          Kind
          <select name='kind' defaultValue={kind} className={field}>
            <option value=''>All</option>
            <option value='frequent'>Shift (frequent)</option>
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
                  <th className='px-4 py-2 font-semibold'>Crane</th>
                  <th className='px-4 py-2 font-semibold'>Kind</th>
                  <th className='px-4 py-2 font-semibold'>Inspector</th>
                  <th className='px-4 py-2 font-semibold'>Result</th>
                </tr>
              </thead>
              <tbody>
                {inspections.slice(0, SHOWN).map(row => (
                  <tr key={row.id} className='border-b last:border-0' data-inspection-row={names.get(row.crane_id) || ''} data-inspection-kind={row.kind}>
                    <td className='px-4 py-2'>
                      <Link href={'/cranes/inspections/' + row.id} className='text-primary hover:underline'>
                        {row.kind === 'frequent' ? formatWhen(row.performed_at, timeZone) : formatDate(row.inspected_on)}
                      </Link>
                    </td>
                    <td className='px-4 py-2'>
                      <Link href={'/cranes/' + row.crane_id} className='hover:underline'>
                        {names.get(row.crane_id) || 'Unknown'}
                      </Link>
                    </td>
                    <td className='px-4 py-2'>{INSPECTION_KIND_LABELS[row.kind as 'frequent' | 'periodic'] || row.kind}</td>
                    <td className='px-4 py-2'>
                      {row.inspector_name}
                      {row.inspector_company ? <span className='text-textSecondary'>, {row.inspector_company}</span> : null}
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
