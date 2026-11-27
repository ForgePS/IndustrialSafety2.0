import type { Metadata } from 'next'
import Link from 'next/link'
import { Button } from '@repo/ui/components/ui/button'
import { Card, CardContent } from '@repo/ui/components/ui/card'

import { DueBadge, RiggingStatusBadge } from '@/components/cranes/CraneStatusBadge'
import CraneTabs from '@/components/cranes/CraneTabs'
import { companyLocations, companyTimeZone, craneRights, listRigging, loadCraneSettings } from '@/lib/forgeCraneAccess'
import type { RiggingCategory } from '@/lib/forgeCraneRules'
import { formatLb, inspectionDue, RIGGING_CATEGORY_LABELS, RIGGING_STATUS_LABELS, RIGGING_TYPES, todayIn } from '@/lib/forgeCraneRules'
import { requireTenantPermission } from '@/lib/forgeTenantAuth'

export const metadata: Metadata = { title: 'Rigging' }

/** Port slice 20: the rigging register (slings, hardware, below-the-hook devices) with category, status, due and location filters. */
const RiggingListPage = async ({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) => {
  const context = await requireTenantPermission('cranes.view')
  const organizationId = context.activeOrganization.id
  const rights = await craneRights(organizationId, context.user.id, context.access)
  const query = await searchParams
  const one = (key: string) => (typeof query[key] === 'string' ? (query[key] as string) : '')
  const category = one('category') in RIGGING_CATEGORY_LABELS ? (one('category') as RiggingCategory) : ''
  const status = one('status') in RIGGING_STATUS_LABELS ? one('status') : ''
  const due = ['overdue', 'due_soon', 'current'].includes(one('due')) ? one('due') : ''
  const locationId = one('location')
  const search = one('q').trim().toLowerCase()

  const [all, locations, timeZone, settings] = await Promise.all([
    listRigging({ organizationId, rights, includeDestroyed: status === 'destroyed' }),
    companyLocations(organizationId),
    companyTimeZone(organizationId),
    loadCraneSettings(organizationId)
  ])

  const names = new Map(locations.map(location => [location.id, location.name]))
  const today = todayIn(timeZone)

  const rows = all
    .map(item => ({ item, due: inspectionDue(item.last_inspected_on, settings.rigging_inspection_months, today, settings.expiry_notice_days) }))
    .filter(
      ({ item, due: standing }) =>
        (!category || item.category === category) &&
        (!status || item.status === status) &&
        (!locationId || (locationId === 'shared' ? !item.location_id : item.location_id === locationId)) &&
        (!due || standing.standing === due || (due === 'overdue' && standing.standing === 'none')) &&
        (!search || [item.tag_number, item.description, item.serial_number, item.manufacturer, RIGGING_TYPES[item.item_type]?.label].filter(Boolean).join(' ').toLowerCase().includes(search))
    )

  const field = 'bg-background rounded-md border px-3 py-2 text-sm'

  return (
    <div className='flex flex-col gap-6'>
      <div className='flex flex-wrap items-start justify-between gap-4'>
        <div>
          <h1 className='text-textPrimary text-3xl font-bold'>Rigging</h1>
          <p className='text-textSecondary mt-2'>Slings, rigging hardware and below-the-hook devices: tag, rated load and periodic inspection (1910.184, ASME B30.9, B30.26, B30.20).</p>
        </div>
        {rights.manage ? (
          <Button asChild>
            <Link href='/cranes/rigging/new' data-new-rigging>
              Add rigging
            </Link>
          </Button>
        ) : null}
      </div>
      <CraneTabs active='rigging' canManage={Boolean(rights.manage)} />
      <form method='get' className='flex flex-wrap items-end gap-2' data-rigging-filters>
        <label className='flex flex-col gap-1 text-xs font-medium'>
          Search
          <input name='q' defaultValue={one('q')} placeholder='Tag, description, serial' className={field} />
        </label>
        <label className='flex flex-col gap-1 text-xs font-medium'>
          Category
          <select name='category' defaultValue={category} className={field}>
            <option value=''>All</option>
            {Object.entries(RIGGING_CATEGORY_LABELS).map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </select>
        </label>
        <label className='flex flex-col gap-1 text-xs font-medium'>
          Status
          <select name='status' defaultValue={status} className={field}>
            <option value=''>Not destroyed</option>
            {Object.entries(RIGGING_STATUS_LABELS).map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </select>
        </label>
        <label className='flex flex-col gap-1 text-xs font-medium'>
          Inspection
          <select name='due' defaultValue={due} className={field}>
            <option value=''>Any</option>
            <option value='overdue'>Overdue or none on record</option>
            <option value='due_soon'>Due soon</option>
            <option value='current'>Current</option>
          </select>
        </label>
        <label className='flex flex-col gap-1 text-xs font-medium'>
          Location
          <select name='location' defaultValue={locationId} className={field}>
            <option value=''>All</option>
            <option value='shared'>Shared</option>
            {locations.map(item => (
              <option key={item.id} value={item.id}>
                {item.name}
              </option>
            ))}
          </select>
        </label>
        <Button type='submit' variant='outline' size='sm'>
          Filter
        </Button>
      </form>
      {rows.length ? (
        <Card>
          <CardContent className='overflow-x-auto p-0'>
            <table className='w-full border-collapse text-sm' data-rigging-list>
              <thead>
                <tr className='border-b text-left'>
                  <th className='px-4 py-2 font-semibold'>Tag</th>
                  <th className='px-4 py-2 font-semibold'>Rated load</th>
                  <th className='px-4 py-2 font-semibold'>Location</th>
                  <th className='px-4 py-2 font-semibold'>Inspection</th>
                  <th className='px-4 py-2 font-semibold'>Status</th>
                </tr>
              </thead>
              <tbody>
                {rows.map(({ item, due: standing }) => (
                  <tr key={item.id} className='border-b last:border-0' data-rigging-row={item.tag_number}>
                    <td className='px-4 py-2'>
                      <Link href={'/cranes/rigging/' + item.id} className='text-primary font-medium hover:underline'>
                        {item.tag_number}
                      </Link>
                      <p className='text-textSecondary text-xs'>
                        {RIGGING_TYPES[item.item_type]?.label || item.item_type}
                        {item.description ? ` · ${item.description}` : ''}
                      </p>
                    </td>
                    <td className='px-4 py-2'>{formatLb(item.wll_lb)}</td>
                    <td className='px-4 py-2' data-rigging-location>
                      {item.location_id ? names.get(item.location_id) || 'Unknown' : 'Shared'}
                    </td>
                    <td className='px-4 py-2'>{item.status === 'in_service' ? <DueBadge standing={standing.standing} dueOn={standing.dueOn} /> : null}</td>
                    <td className='px-4 py-2'>
                      <RiggingStatusBadge status={item.status} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </CardContent>
        </Card>
      ) : (
        <Card>
          <CardContent className='text-textSecondary p-6 text-center text-sm'>No rigging matches.</CardContent>
        </Card>
      )}
    </div>
  )
}

export default RiggingListPage
