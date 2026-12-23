import type { Metadata } from 'next'
import Link from 'next/link'
import { Button } from '@repo/ui/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@repo/ui/components/ui/card'

import { CountContainerButton, DisposeContainerButton } from '@/components/chemicals/ChemicalActionButtons'
import { SignalWordBadge } from '@/components/chemicals/ChemicalBadges'
import ChemicalTabs from '@/components/chemicals/ChemicalTabs'
import {
  chemicalRights,
  companyLocations,
  companyTimeZone,
  covers,
  eitherGrant,
  listChemicals,
  listContainers,
  loadChemicalSettings,
  locationsIn,
  storageProblemsFromDb,
  trainingGapsFromDb,
  viewGrant
} from '@/lib/forgeChemicalAccess'
import { appPath } from '@/lib/appPath'
import { addDays, formatDate, STORAGE_TYPES, todayIn, totalQuantity } from '@/lib/forgeChemicalRules'
import { requireTenantPermission } from '@/lib/forgeTenantAuth'

export const metadata: Metadata = { title: 'Chemical inventory' }

const PROBLEMS: Record<string, string> = { expired: 'Expired', uncounted: 'Not counted', unlabeled: 'Unlabeled secondary container' }

/**
 * Port slice 22: the containers in use at the person's locations, by location and storage area, with each area's
 * storage problems (incompatible groups, flammable liquid limits) from the database.
 */
const InventoryPage = async ({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) => {
  const context = await requireTenantPermission('chemicals.view')
  const organizationId = context.activeOrganization.id
  const rights = await chemicalRights(organizationId, context.user.id, context.access)
  const grant = viewGrant(rights)
  const query = await searchParams
  const one = (key: string) => (typeof query[key] === 'string' ? (query[key] as string) : '')
  const problem = one('problem') in PROBLEMS ? one('problem') : ''
  const search = one('q').trim().toLowerCase()

  const [allLocations, timeZone, settings, chemicals] = await Promise.all([companyLocations(organizationId), companyTimeZone(organizationId), loadChemicalSettings(organizationId), listChemicals(organizationId)])
  const locations = locationsIn(grant, allLocations)
  const locationId = locations.some(item => item.id === one('location')) ? one('location') : ''

  // Training gaps name people: only for those who keep the inventory, approve or manage at the location.
  const trainingGrant = eitherGrant(rights.inventory, rights.approve, rights.manage)

  const [containers, storage, gaps] = await Promise.all([
    listContainers({ organizationId, grant, locationId: locationId || null }),
    storageProblemsFromDb(organizationId, locationId || null),
    trainingGrant ? trainingGapsFromDb(organizationId, { locationId: locationId || null }) : Promise.resolve([])
  ])

  const today = todayIn(timeZone)
  const byChemical = new Map(chemicals.map(chemical => [chemical.id, chemical]))
  const keeper = eitherGrant(rights.inventory, rights.manage)
  const visibleGaps = gaps.filter(gap => covers(trainingGrant, gap.location_id))

  const rows = containers.filter(container => {
    const chemical = byChemical.get(container.chemical_id)

    return (
      (!problem ||
        (problem === 'expired' && container.expires_on && container.expires_on < today) ||
        (problem === 'uncounted' && addDays(container.last_counted_on || container.created_at.slice(0, 10), settings.inventory_count_days) < today) ||
        (problem === 'unlabeled' && container.secondary_container && !container.labeled)) &&
      (!search || [chemical?.product_name, chemical?.chemical_number, chemical?.manufacturer, container.area, container.lot_number].filter(Boolean).join(' ').toLowerCase().includes(search))
    )
  })

  const groups = new Map<string, { locationId: string; area: string; label: string; rows: typeof rows }>()

  for (const container of rows) {
    const key = `${container.location_id}|${container.area.trim().toLowerCase()}`

    if (!groups.has(key)) groups.set(key, { locationId: container.location_id, area: container.area.trim().toLowerCase(), label: container.area, rows: [] })
    groups.get(key)!.rows.push(container)
  }

  const names = new Map(allLocations.map(item => [item.id, item.name]))
  const field = 'bg-background rounded-md border px-3 py-2 text-sm'
  const sorted = [...groups.values()].sort((a, b) => (names.get(a.locationId) || '').localeCompare(names.get(b.locationId) || '') || a.area.localeCompare(b.area))

  return (
    <div className='flex flex-col gap-6'>
      <div className='flex flex-wrap items-start justify-between gap-4'>
        <div>
          <h1 className='text-textPrimary text-3xl font-bold'>Chemical inventory</h1>
          <p className='text-textSecondary mt-2'>Containers in use by location and storage area. Count each container every {settings.inventory_count_days} days.</p>
        </div>
        <div className='flex flex-wrap gap-2'>
          {keeper ? (
            <Button asChild>
              <Link href={'/chemicals/inventory/new' + (locationId ? '?location=' + locationId : '')} data-new-container>
                Add container
              </Link>
            </Button>
          ) : null}
          <Button asChild variant='outline'>
            <Link href={'/chemicals/inventory/print' + (locationId ? '?location=' + locationId : '')} data-hazcom-list>
              HazCom chemical list
            </Link>
          </Button>
          <Button asChild variant='outline'>
            <Link href={'/chemicals/reports/tier2' + (locationId ? '?location=' + locationId : '')} data-tier2-link>
              Tier II report
            </Link>
          </Button>
          <Button asChild variant='outline'>
            <a href={appPath('/chemicals/inventory/export' + (locationId ? '?location=' + locationId : ''))} data-inventory-csv>
              Export CSV
            </a>
          </Button>
        </div>
      </div>
      <ChemicalTabs active='inventory' canManage={Boolean(rights.manage)} canMonitor={Boolean(eitherGrant(rights.approve, rights.manage))} />
      <form method='get' className='flex flex-wrap items-end gap-2' data-inventory-filters>
        <label className='flex flex-col gap-1 text-xs font-medium'>
          Search
          <input name='q' defaultValue={one('q')} placeholder='Chemical, area, lot' className={field} />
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
          Needs attention
          <select name='problem' defaultValue={problem} className={field}>
            <option value=''>Any</option>
            {Object.entries(PROBLEMS).map(([value, label]) => (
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

      {visibleGaps.length ? (
        <Card data-inventory-training-gaps>
          <CardHeader className='pb-2'>
            <CardTitle className='text-base'>Training gaps ({visibleGaps.length})</CardTitle>
          </CardHeader>
          <CardContent className='text-sm'>
            <p className='text-textSecondary mb-2'>People working where these chemicals are in use without a current completion of the required course.</p>
            <ul className='flex flex-col gap-1'>
              {visibleGaps.map(gap => (
                <li key={gap.location_id + gap.personnel_id + gap.course_id} data-training-gap={gap.person_name} data-training-course={gap.course_title}>
                  <Link href={'/personnel/' + gap.personnel_id} className='text-primary hover:underline'>
                    {gap.person_name}
                  </Link>{' '}
                  at {gap.location_name}: {gap.stage === 'expired' ? 'expired' : 'no'} {gap.course_title}
                  <span className='text-textSecondary text-xs'> ({gap.hazcom ? 'HazCom training for everyone at this location' : `required for ${gap.chemical_names.join(', ')}`})</span>
                </li>
              ))}
            </ul>
          </CardContent>
        </Card>
      ) : null}

      {sorted.length ? (
        sorted.map(group => {
          const areaProblems = storage.filter(item => item.location_id === group.locationId && item.area === group.area)
          const mayKeep = covers(keeper, group.locationId)

          return (
            <Card key={group.locationId + group.area} data-inventory-area={group.label}>
              <CardHeader className='pb-2'>
                <CardTitle className='text-base'>
                  {names.get(group.locationId) || 'Location'} · {group.label}
                </CardTitle>
                {areaProblems.length ? (
                  <ul className='border-warning text-warning mt-2 list-disc rounded-md border p-2 pl-6 text-sm' data-area-problems>
                    {areaProblems.map(item => (
                      <li key={item.message} data-area-problem={item.kind}>
                        {item.message}
                      </li>
                    ))}
                  </ul>
                ) : null}
              </CardHeader>
              <CardContent className='overflow-x-auto p-0'>
                <table className='w-full border-collapse text-sm'>
                  <thead>
                    <tr className='border-b text-left'>
                      <th className='px-4 py-2 font-semibold'>Chemical</th>
                      <th className='px-4 py-2 font-semibold'>Quantity</th>
                      <th className='px-4 py-2 font-semibold'>Stored in</th>
                      <th className='px-4 py-2 font-semibold'>Expires</th>
                      <th className='px-4 py-2 font-semibold'>Last counted</th>
                      <th className='px-4 py-2' />
                    </tr>
                  </thead>
                  <tbody>
                    {group.rows.map(container => {
                      const chemical = byChemical.get(container.chemical_id)
                      const expired = Boolean(container.expires_on && container.expires_on < today)
                      const uncounted = addDays(container.last_counted_on || container.created_at.slice(0, 10), settings.inventory_count_days) < today

                      return (
                        <tr key={container.id} className='border-b align-top last:border-0' data-container-row={chemical?.product_name || container.id} data-container-id={container.id}>
                          <td className='px-4 py-2'>
                            <Link href={'/chemicals/inventory/' + container.id} className='text-primary font-medium hover:underline'>
                              {chemical?.product_name || 'Chemical'}
                            </Link>
                            <div className='mt-1'>
                              <SignalWordBadge word={chemical?.signal_word || 'none'} />
                            </div>
                            {container.secondary_container ? <p className={'text-xs ' + (container.labeled ? 'text-textSecondary' : 'text-error')}>{container.labeled ? 'Secondary container, labeled' : 'Secondary container, NOT labeled'}</p> : null}
                          </td>
                          <td className='px-4 py-2' data-container-quantity>
                            {container.container_count} × {totalQuantity(1, container.size, container.unit)}
                            <p className='text-textSecondary text-xs'>{totalQuantity(container.container_count, container.size, container.unit)} in all</p>
                          </td>
                          <td className='px-4 py-2'>{STORAGE_TYPES[container.storage_type] || container.storage_type}</td>
                          <td className={'px-4 py-2' + (expired ? ' text-error font-semibold' : '')}>{container.expires_on ? formatDate(container.expires_on) : '—'}</td>
                          <td className={'px-4 py-2' + (uncounted ? ' text-warning' : '')}>{formatDate(container.last_counted_on || container.created_at)}</td>
                          <td className='px-4 py-2'>
                            {mayKeep ? (
                              <div className='flex flex-wrap gap-1'>
                                <CountContainerButton containerId={container.id} current={container.container_count} />
                                <DisposeContainerButton containerId={container.id} />
                              </div>
                            ) : null}
                          </td>
                        </tr>
                      )
                    })}
                  </tbody>
                </table>
              </CardContent>
            </Card>
          )
        })
      ) : (
        <Card>
          <CardContent className='text-textSecondary p-6 text-center text-sm'>No containers match.</CardContent>
        </Card>
      )}
    </div>
  )
}

export default InventoryPage
