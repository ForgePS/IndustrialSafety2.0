import type { Metadata } from 'next'
import Link from 'next/link'
import { Button } from '@repo/ui/components/ui/button'

import { AirStatusBadge, formatDateTime, SanitationHeader, SanitationTabs } from '@/components/sanitation/SanitationBits'
import { companyTimeZone, locationNames, userNameMap } from '@/lib/forgeSanitation'
import { listAirRequests } from '@/lib/forgeSanitationCleaning'
import { sanitationPage } from '@/lib/forgeSanitationServer'

export const metadata: Metadata = { title: 'Compressed-air cleaning' }

const FILTERS = {
  open: { label: 'Open', statuses: ['requested', 'approved', 'completed'] },
  requested: { label: 'Waiting for approval', statuses: ['requested'] },
  done: { label: 'Checked', statuses: ['verified'] },
  all: { label: 'All', statuses: null }
} as const

/**
 * Port slice 30b: requests to clean with compressed air. In grain handling, blowing dust down is allowed only when
 * ignition sources in the area are shut down or controlled (OSHA 1910.272(j)(3)), so each use is requested, approved,
 * done and checked.
 */
const AirPage = async ({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) => {
  const page = await sanitationPage()
  const params = await searchParams
  const filter = (Object.keys(FILTERS).includes(params.filter as string) ? params.filter : 'open') as keyof typeof FILTERS

  const [rows, locations, timeZone] = await Promise.all([
    listAirRequests(page.organizationId, page.grant, FILTERS[filter].statuses as unknown as string[] | null),
    locationNames(page.organizationId),
    companyTimeZone(page.organizationId)
  ])

  const users = await userNameMap(rows.map(row => row.requested_by))

  return (
    <div className='flex flex-col gap-6'>
      <SanitationHeader title='Compressed-air cleaning' description='Blowing down dust needs approval first: ignition sources in the area shut down or controlled (OSHA 1910.272(j)(3)).'>
        {page.rights.clean || page.rights.manage ? (
          <Button asChild>
            <Link href='/sanitation/air/new' data-new-air>
              Request compressed air
            </Link>
          </Button>
        ) : null}
      </SanitationHeader>
      <SanitationTabs active='air' />
      <div className='flex flex-wrap gap-2 text-sm'>
        {Object.entries(FILTERS).map(([key, item]) => (
          <Link key={key} href={'/sanitation/air' + (key === 'open' ? '' : '?filter=' + key)} className={'rounded-md border px-3 py-1 ' + (filter === key ? 'border-primary text-primary' : '')}>
            {item.label}
          </Link>
        ))}
      </div>
      {rows.length ? (
        <div className='overflow-x-auto rounded-md border'>
          <table className='w-full text-sm' data-air-requests>
            <thead className='bg-muted/50 text-left'>
              <tr>
                <th className='p-2'>Number</th>
                <th className='p-2'>Where</th>
                <th className='p-2'>Requested by</th>
                <th className='p-2'>Planned</th>
                <th className='p-2'>Status</th>
              </tr>
            </thead>
            <tbody>
              {rows.map(row => (
                <tr key={row.id} className='border-t' data-air-row={row.request_number}>
                  <td className='p-2 font-medium'>
                    <Link href={'/sanitation/air/' + row.id} className='text-primary hover:underline'>
                      {row.request_number}
                    </Link>
                  </td>
                  <td className='p-2'>
                    {locations.get(row.location_id)} · {row.area_description}
                  </td>
                  <td className='p-2'>{users.get(row.requested_by || '')}</td>
                  <td className='p-2'>{formatDateTime(row.planned_at, timeZone)}</td>
                  <td className='p-2'>
                    <AirStatusBadge status={row.status} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <p className='text-textSecondary'>No compressed-air requests match.</p>
      )}
    </div>
  )
}

export default AirPage
