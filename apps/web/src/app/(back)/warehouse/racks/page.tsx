import type { Metadata } from 'next'
import Link from 'next/link'
import { Button } from '@repo/ui/components/ui/button'

import { DueBadge, RackStatusBadge, WarehouseTabs } from '@/components/warehouse/WarehouseBadges'
import { appPath } from '@/lib/appPath'
import { companyLocations, companyTimeZone, listRacks, listZones, loadWarehouseSettings, locationsIn, rackStandingFromDb } from '@/lib/forgeWarehouseAccess'
import { dueState, isUuid, RACK_STATUS_LABELS, RACK_TYPE_LABELS, todayIn } from '@/lib/forgeWarehouseRules'
import type { RackType } from '@/lib/forgeWarehouseRules'
import { warehousePage } from '@/lib/forgeWarehouseServer'

export const metadata: Metadata = { title: 'Racks' }

const field = 'bg-background rounded-md border px-3 py-2 text-sm'

/** Port slice 24: the racks at the person's locations with their standing, filtered by location, zone and status. */
const RacksPage = async ({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) => {
  const params = await searchParams
  const one = (key: string) => (typeof params[key] === 'string' ? (params[key] as string) : '')
  const page = await warehousePage()
  const { organizationId, rights, grant } = page
  const locationId = isUuid(one('location')) ? one('location') : ''
  const zoneId = isUuid(one('zone')) ? one('zone') : ''
  const status = Object.keys(RACK_STATUS_LABELS).includes(one('status')) ? one('status') : ''

  const [locations, zones, racks, standing, settings, timeZone] = await Promise.all([
    companyLocations(organizationId),
    listZones({ organizationId, grant }),
    listRacks({ organizationId, grant, locationId: locationId || null, zoneId: zoneId || null, status: status || null }),
    rackStandingFromDb(organizationId),
    loadWarehouseSettings(organizationId),
    companyTimeZone(organizationId)
  ])

  const today = todayIn(timeZone)
  const visibleLocations = locationsIn(grant, locations)
  const locationName = new Map(locations.map(location => [location.id, location.name]))
  const zoneName = new Map(zones.map(zone => [zone.id, zone.name]))
  const canAdd = Boolean(rights.manage)
  const query = new URLSearchParams(Object.entries({ location: locationId, zone: zoneId, status }).filter(([, value]) => value)).toString()

  return (
    <div className='flex flex-col gap-6'>
      <div className='flex flex-wrap items-start justify-between gap-3'>
        <div>
          <h1 className='text-textPrimary text-3xl font-bold'>Racks</h1>
          <p className='text-textSecondary mt-2'>Storage racks, their load plaques, inspections and open damage.</p>
        </div>
        <div className='flex flex-wrap gap-2'>
          <Button asChild variant='outline'>
            <a href={appPath('/warehouse/racks/export' + (query ? '?' + query : ''))} data-racks-export>
              Export CSV
            </a>
          </Button>
          {canAdd ? (
            <Button asChild>
              <Link href='/warehouse/racks/new' data-new-rack>
                Add rack
              </Link>
            </Button>
          ) : null}
        </div>
      </div>
      <WarehouseTabs active='racks' canManage={page.canSettings} />

      <form className='flex flex-wrap items-end gap-3' data-rack-filters>
        <label className='flex flex-col gap-1 text-sm font-medium'>
          Location
          <select name='location' defaultValue={locationId} className={field}>
            <option value=''>All</option>
            {visibleLocations.map(location => (
              <option key={location.id} value={location.id}>
                {location.name}
              </option>
            ))}
          </select>
        </label>
        <label className='flex flex-col gap-1 text-sm font-medium'>
          Zone
          <select name='zone' defaultValue={zoneId} className={field}>
            <option value=''>All</option>
            {zones
              .filter(zone => !locationId || zone.location_id === locationId)
              .map(zone => (
                <option key={zone.id} value={zone.id}>
                  {zone.name}
                </option>
              ))}
          </select>
        </label>
        <label className='flex flex-col gap-1 text-sm font-medium'>
          Status
          <select name='status' defaultValue={status} className={field}>
            <option value=''>Not removed</option>
            {Object.entries(RACK_STATUS_LABELS).map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </select>
        </label>
        <Button type='submit' variant='outline'>
          Filter
        </Button>
      </form>

      {racks.length ? (
        <div className='overflow-x-auto rounded-md border'>
          <table className='w-full text-sm' data-racks-table>
            <thead className='bg-muted/40 text-left text-xs'>
              <tr>
                <th className='p-2 font-medium'>Rack</th>
                <th className='p-2 font-medium'>Where</th>
                <th className='p-2 font-medium'>Type</th>
                <th className='p-2 font-medium'>Status</th>
                <th className='p-2 font-medium'>Inspections</th>
                <th className='p-2 font-medium'>Problems</th>
              </tr>
            </thead>
            <tbody>
              {racks.map(rack => {
                const row = standing.get(rack.id)

                return (
                  <tr key={rack.id} className='border-t align-top' data-rack-row={rack.rack_number} data-rack-label={rack.label}>
                    <td className='p-2'>
                      <Link href={'/warehouse/racks/' + rack.id} className='text-primary font-medium hover:underline'>
                        {rack.rack_number}
                      </Link>
                      <div>{rack.label}</div>
                    </td>
                    <td className='p-2'>
                      {locationName.get(rack.location_id) || ''}
                      {rack.zone_id ? <div className='text-textSecondary text-xs'>{zoneName.get(rack.zone_id)}</div> : null}
                    </td>
                    <td className='p-2'>{RACK_TYPE_LABELS[rack.rack_type as RackType] || rack.rack_type}</td>
                    <td className='p-2'>
                      <RackStatusBadge status={rack.status} />
                    </td>
                    <td className='p-2'>
                      {row && rack.status !== 'removed' ? (
                        <div className='flex flex-col gap-1'>
                          <DueBadge state={dueState(row.internal_due_on, today, settings.reminder_days)} dueOn={row.internal_due_on} label='Internal' />
                          <DueBadge state={dueState(row.expert_due_on, today, settings.reminder_days)} dueOn={row.expert_due_on} label='Expert' />
                        </div>
                      ) : null}
                    </td>
                    <td className='text-warning p-2 text-xs'>{row?.problems.length ? row.problems.slice(0, 3).join(' ') : ''}</td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      ) : (
        <p className='text-textSecondary text-sm'>{canAdd ? 'No racks yet. Add the first one.' : 'No racks here yet.'}</p>
      )}
    </div>
  )
}

export default RacksPage
