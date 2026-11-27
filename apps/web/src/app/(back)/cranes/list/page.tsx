import type { Metadata } from 'next'
import Link from 'next/link'
import { Button } from '@repo/ui/components/ui/button'
import { Card, CardContent } from '@repo/ui/components/ui/card'

import CraneStatusBadge, { CRANE_STATUS_LABELS, DueBadge } from '@/components/cranes/CraneStatusBadge'
import CraneTabs from '@/components/cranes/CraneTabs'
import { formatWhen } from '@/components/permits/format'
import { companyLocations, companyTimeZone, craneRights, latestShiftInspections, listCraneDefects, listCranes, loadCraneSettings } from '@/lib/forgeCraneAccess'
import { CRANE_TYPES, craneSummary, DUE_LABELS, inspectedToday, inspectionDue, isCraneType, todayIn } from '@/lib/forgeCraneRules'
import { requireTenantPermission } from '@/lib/forgeTenantAuth'

export const metadata: Metadata = { title: 'Cranes' }

/** Port slice 20: the crane register with search and status, type, location, periodic standing and "no shift inspection today" filters. */
const CraneListPage = async ({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) => {
  const context = await requireTenantPermission('cranes.view')
  const organizationId = context.activeOrganization.id
  const rights = await craneRights(organizationId, context.user.id, context.access)
  const query = await searchParams
  const one = (key: string) => (typeof query[key] === 'string' ? (query[key] as string) : '')
  const craneType = isCraneType(one('type')) ? one('type') : ''
  const status = one('status') in CRANE_STATUS_LABELS ? one('status') : ''
  const due = one('due') in DUE_LABELS || one('due') === 'overdue' ? one('due') : ''
  const locationId = one('location')
  const search = one('q').trim().toLowerCase()
  const uninspected = one('uninspected') === '1'

  const [all, locations, timeZone, settings] = await Promise.all([
    listCranes({ organizationId, rights, includeRetired: status === 'retired' }),
    companyLocations(organizationId),
    companyTimeZone(organizationId),
    loadCraneSettings(organizationId)
  ])

  const ids = all.map(crane => crane.id)
  const [latest, defects] = await Promise.all([latestShiftInspections(organizationId, ids), ids.length ? listCraneDefects({ organizationId, craneIds: ids, openOnly: true }) : Promise.resolve([])])
  const names = new Map(locations.map(location => [location.id, location.name]))
  const today = todayIn(timeZone)
  const openDefects = new Map<string, number>()

  for (const defect of defects) openDefects.set(defect.crane_id, (openDefects.get(defect.crane_id) || 0) + 1)

  const rows = all
    .map(crane => ({ crane, due: inspectionDue(crane.periodic_inspected_on, settings.periodic_months, today, settings.expiry_notice_days) }))
    .filter(
      ({ crane, due: standing }) =>
        (!craneType || crane.crane_type === craneType) &&
        (!status || crane.asset.status === status) &&
        (!locationId || crane.asset.location_id === locationId) &&

        // "Overdue" includes cranes with no periodic inspection on record.
        (!due || standing.standing === due || (due === 'overdue' && standing.standing === 'none')) &&
        (!uninspected || (crane.asset.status === 'active' && !inspectedToday(latest.get(crane.id)?.performed_at, timeZone))) &&
        (!search ||
          [crane.asset.asset_number, crane.asset.name, crane.asset.serial_number, crane.asset.manufacturer, crane.asset.model].filter(Boolean).join(' ').toLowerCase().includes(search))
    )

  const field = 'bg-background rounded-md border px-3 py-2 text-sm'

  return (
    <div className='flex flex-col gap-6'>
      <div className='flex flex-wrap items-start justify-between gap-4'>
        <div>
          <h1 className='text-textPrimary text-3xl font-bold'>Cranes</h1>
          <p className='text-textSecondary mt-2'>Every crane and hoist, its status, its last shift inspection and when its periodic inspection is due.</p>
        </div>
        {rights.manage ? (
          <Button asChild>
            <Link href='/cranes/new' data-new-crane>
              Add crane
            </Link>
          </Button>
        ) : null}
      </div>
      <CraneTabs active='cranes' canManage={Boolean(rights.manage)} />
      <form method='get' className='flex flex-wrap items-end gap-2' data-crane-filters>
        <label className='flex flex-col gap-1 text-xs font-medium'>
          Search
          <input name='q' defaultValue={one('q')} placeholder='Unit, name, serial, model' className={field} />
        </label>
        <label className='flex flex-col gap-1 text-xs font-medium'>
          Type
          <select name='type' defaultValue={craneType} className={field}>
            <option value=''>All</option>
            {Object.entries(CRANE_TYPES).map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </select>
        </label>
        <label className='flex flex-col gap-1 text-xs font-medium'>
          Status
          <select name='status' defaultValue={status} className={field}>
            <option value=''>In use (not retired)</option>
            {Object.entries(CRANE_STATUS_LABELS).map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </select>
        </label>
        <label className='flex flex-col gap-1 text-xs font-medium'>
          Location
          <select name='location' defaultValue={locationId} className={field}>
            <option value=''>All</option>
            {locations.map(item => (
              <option key={item.id} value={item.id}>
                {item.name}
              </option>
            ))}
          </select>
        </label>
        <label className='flex flex-col gap-1 text-xs font-medium'>
          Periodic inspection
          <select name='due' defaultValue={due} className={field}>
            <option value=''>Any</option>
            <option value='overdue'>Overdue or none on record</option>
            <option value='due_soon'>Due soon</option>
            <option value='current'>Current</option>
          </select>
        </label>
        <label className='flex items-center gap-2 pb-2 text-sm'>
          <input type='checkbox' name='uninspected' value='1' defaultChecked={uninspected} />
          No shift inspection today
        </label>
        <Button type='submit' variant='outline' size='sm'>
          Filter
        </Button>
      </form>
      {rows.length ? (
        <Card>
          <CardContent className='overflow-x-auto p-0'>
            <table className='w-full border-collapse text-sm' data-crane-list>
              <thead>
                <tr className='border-b text-left'>
                  <th className='px-4 py-2 font-semibold'>Crane</th>
                  <th className='px-4 py-2 font-semibold'>Location</th>
                  <th className='px-4 py-2 font-semibold'>Last shift inspection</th>
                  <th className='px-4 py-2 font-semibold'>Periodic</th>
                  <th className='px-4 py-2 font-semibold'>Status</th>
                </tr>
              </thead>
              <tbody>
                {rows.map(({ crane, due: standing }) => {
                  const last = latest.get(crane.id)
                  const open = openDefects.get(crane.id) || 0

                  return (
                    <tr key={crane.id} className='border-b last:border-0' data-crane-row={crane.asset.name}>
                      <td className='px-4 py-2'>
                        <Link href={'/cranes/' + crane.id} className='text-primary font-medium hover:underline'>
                          {crane.asset.name}
                        </Link>
                        <span className='text-textSecondary text-xs'> {crane.asset.asset_number}</span>
                        <p className='text-textSecondary text-xs'>{craneSummary(crane)}</p>
                      </td>
                      <td className='px-4 py-2'>{names.get(crane.asset.location_id || '') || 'Unknown'}</td>
                      <td className='px-4 py-2 text-xs'>
                        {last ? (
                          <>
                            <span className={last.result === 'fail' ? 'text-error font-semibold' : ''}>{last.result === 'pass' ? 'Passed' : 'Failed'}</span> {formatWhen(last.performed_at, timeZone)}
                          </>
                        ) : (
                          <span className='text-textSecondary'>None in 14 days</span>
                        )}
                        {crane.asset.status === 'active' && !inspectedToday(last?.performed_at, timeZone) ? (
                          <p className='text-warning font-semibold' data-not-inspected-today>
                            No shift inspection today
                          </p>
                        ) : null}
                      </td>
                      <td className='px-4 py-2'>
                        <DueBadge standing={standing.standing} dueOn={standing.dueOn} />
                      </td>
                      <td className='px-4 py-2'>
                        <CraneStatusBadge status={crane.asset.status} />
                        {open ? <p className='text-error mt-1 text-xs'>{open} open defect{open === 1 ? '' : 's'}</p> : null}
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
          <CardContent className='text-textSecondary p-6 text-center text-sm'>No cranes match.</CardContent>
        </Card>
      )}
    </div>
  )
}

export default CraneListPage
