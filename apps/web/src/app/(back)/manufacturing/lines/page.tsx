import type { Metadata } from 'next'
import Link from 'next/link'
import { Button } from '@repo/ui/components/ui/button'

import { LineStatusBadge, MfgTabs } from '@/components/manufacturing/MfgBadges'
import { locationsIn } from '@/lib/forgeManufacturingAccess'
import { formatDate, isUuid, LINE_STATUS_LABELS, LINE_TYPE_LABELS, startupMissing, todayIn } from '@/lib/forgeManufacturingRules'
import type { LineType } from '@/lib/forgeManufacturingRules'
import { companyLocations, companyTimeZone, lineMachines, listHazards, listLines, listStops, loadMfgSettings, mfgPage } from '@/lib/forgeManufacturingServer'

export const metadata: Metadata = { title: 'Production lines' }

const field = 'bg-background rounded-md border px-3 py-2 text-sm'

/** Port slice 25: the production lines at the person's locations, filtered by location, status and today's startup check. */
const LinesPage = async ({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) => {
  const params = await searchParams
  const one = (key: string) => (typeof params[key] === 'string' ? (params[key] as string) : '')
  const page = await mfgPage()
  const { organizationId, rights, grant } = page
  const locationId = isUuid(one('location')) ? one('location') : ''
  const status = Object.keys(LINE_STATUS_LABELS).includes(one('status')) ? one('status') : ''
  const onlyMissing = one('startup') === 'missing'

  const [locations, all, settings, timeZone] = await Promise.all([
    companyLocations(organizationId),
    listLines({ organizationId, grant, locationId: locationId || null, status: status || null }),
    loadMfgSettings(organizationId),
    companyTimeZone(organizationId)
  ])

  const today = todayIn(timeZone)
  const lines = onlyMissing ? all.filter(line => startupMissing(line, today, settings)) : all
  const lineIds = lines.map(line => line.id)
  const [machines, hazards, stops] = await Promise.all([lineMachines(organizationId, lineIds), listHazards({ organizationId, lineIds }), listStops({ organizationId, lineIds, notReviewed: true })])
  const visibleLocations = locationsIn(grant, locations)
  const locationName = new Map(locations.map(location => [location.id, location.name]))
  const canAdd = Boolean(rights.manage)
  const countFor = <T extends { line_id: string }>(rows: T[], lineId: string) => rows.filter(row => row.line_id === lineId).length

  return (
    <div className='flex flex-col gap-6'>
      <div className='flex flex-wrap items-start justify-between gap-3'>
        <div>
          <h1 className='text-textPrimary text-3xl font-bold'>Production lines</h1>
          <p className='text-textSecondary mt-2'>Each line, its machines, open hazards, safety stops and today&apos;s startup check.</p>
        </div>
        {canAdd ? (
          <Button asChild>
            <Link href='/manufacturing/lines/new' data-new-line>
              Add line
            </Link>
          </Button>
        ) : null}
      </div>
      <MfgTabs active='lines' canManage={page.canSettings} />

      <form className='flex flex-wrap items-end gap-3' data-line-filters>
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
          Status
          <select name='status' defaultValue={status} className={field}>
            <option value=''>Not retired</option>
            {Object.entries(LINE_STATUS_LABELS).map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </select>
        </label>
        <label className='flex items-center gap-2 text-sm'>
          <input type='checkbox' name='startup' value='missing' defaultChecked={onlyMissing} />
          No startup check today
        </label>
        <Button type='submit' variant='outline'>
          Filter
        </Button>
      </form>

      {lines.length ? (
        <div className='overflow-x-auto rounded-md border'>
          <table className='w-full text-sm' data-lines-table>
            <thead className='bg-muted/40 text-left text-xs'>
              <tr>
                <th className='p-2 font-medium'>Line</th>
                <th className='p-2 font-medium'>Where</th>
                <th className='p-2 font-medium'>Kind</th>
                <th className='p-2 font-medium'>Status</th>
                <th className='p-2 font-medium'>Machines</th>
                <th className='p-2 font-medium'>Open hazards</th>
                <th className='p-2 font-medium'>Stops to review</th>
                <th className='p-2 font-medium'>Last startup check</th>
              </tr>
            </thead>
            <tbody>
              {lines.map(line => (
                <tr key={line.id} className='border-t align-top' data-line-row={line.line_number} data-line-name={line.name}>
                  <td className='p-2'>
                    <Link href={'/manufacturing/lines/' + line.id} className='text-primary font-medium hover:underline'>
                      {line.line_number}
                    </Link>
                    <div>{line.name}</div>
                  </td>
                  <td className='p-2'>{locationName.get(line.location_id) || ''}</td>
                  <td className='p-2'>{LINE_TYPE_LABELS[line.line_type as LineType] || line.line_type}</td>
                  <td className='p-2'>
                    <LineStatusBadge status={line.status} />
                    {line.status === 'safety_hold' && line.hold_reason ? <div className='text-error mt-1 text-xs'>{line.hold_reason}</div> : null}
                  </td>
                  <td className='p-2'>{countFor(machines, line.id)}</td>
                  <td className='p-2'>{countFor(hazards, line.id)}</td>
                  <td className='p-2'>{countFor(stops, line.id)}</td>
                  <td className={'p-2 ' + (startupMissing(line, today, settings) ? 'text-warning font-semibold' : '')}>{line.last_startup_on ? formatDate(line.last_startup_on) : 'None yet'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <p className='text-textSecondary text-sm'>{canAdd ? 'No production lines here. Add the first one.' : 'No production lines here yet.'}</p>
      )}
    </div>
  )
}

export default LinesPage
