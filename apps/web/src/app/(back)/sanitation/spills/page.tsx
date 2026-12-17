import type { Metadata } from 'next'
import Link from 'next/link'
import { Button } from '@repo/ui/components/ui/button'

import { formatDateTime, SanitationHeader, SanitationTabs, SpillStatusBadge } from '@/components/sanitation/SanitationBits'
import { companyTimeZone, locationNames, viewGrant } from '@/lib/forgeSanitation'
import { listSpills, SPILL_FILTERS } from '@/lib/forgeSanitationField'
import { sanitationPage } from '@/lib/forgeSanitationServer'

export const metadata: Metadata = { title: 'Spills' }

/** Port slice 30c: spills reported, cleaned up, verified and closed. */
const SpillsPage = async ({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) => {
  const page = await sanitationPage()
  const params = await searchParams
  const filter = (Object.keys(SPILL_FILTERS).includes(params.filter as string) ? params.filter : 'open') as keyof typeof SPILL_FILTERS

  const [rows, locations, timeZone] = await Promise.all([
    listSpills(page.organizationId, page.grant, SPILL_FILTERS[filter].statuses),
    locationNames(page.organizationId),
    companyTimeZone(page.organizationId)
  ])

  const canReport = Boolean(viewGrant({ ...page.rights, view: null }))

  return (
    <div className='flex flex-col gap-6'>
      <SanitationHeader title='Spills' description='Grain, product and chemical spills, from the report to a verified clean-up.'>
        {canReport ? (
          <Button asChild>
            <Link href='/sanitation/spills/new' data-new-spill>
              Report a spill
            </Link>
          </Button>
        ) : null}
      </SanitationHeader>
      <SanitationTabs active='spills' />
      <div className='flex flex-wrap gap-2 text-sm'>
        {Object.entries(SPILL_FILTERS).map(([key, item]) => (
          <Link key={key} href={'/sanitation/spills' + (key === 'open' ? '' : '?filter=' + key)} className={'rounded-md border px-3 py-1 ' + (filter === key ? 'border-primary text-primary' : '')}>
            {item.label}
          </Link>
        ))}
      </div>
      {rows.length ? (
        <div className='overflow-x-auto rounded-md border'>
          <table className='w-full text-sm' data-spills>
            <thead className='bg-muted/50 text-left'>
              <tr>
                <th className='p-2'>Number</th>
                <th className='p-2'>What</th>
                <th className='p-2'>Where</th>
                <th className='p-2'>Reported</th>
                <th className='p-2'>Hazards</th>
                <th className='p-2'>Status</th>
              </tr>
            </thead>
            <tbody>
              {rows.map(row => (
                <tr key={row.id} className='border-t' data-spill-row={row.spill_number}>
                  <td className='p-2 font-medium'>
                    <Link href={'/sanitation/spills/' + row.id} className='text-primary hover:underline'>
                      {row.spill_number}
                    </Link>
                  </td>
                  <td className='p-2'>
                    {row.product}
                    {row.estimated_quantity ? <span className='text-textSecondary'> · {row.estimated_quantity}</span> : null}
                  </td>
                  <td className='p-2'>
                    {locations.get(row.location_id)}
                    {row.exact_location ? ' · ' + row.exact_location : ''}
                  </td>
                  <td className='p-2'>{formatDateTime(row.reported_at, timeZone)}</td>
                  <td className='p-2'>
                    {[row.dust_hazard && 'Dust', row.contamination_concern && 'Contamination', row.slip_fall_hazard && 'Slip', row.pest_concern && 'Pests'].filter(Boolean).join(', ') || '—'}
                  </td>
                  <td className='p-2'>
                    <SpillStatusBadge status={row.status} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <p className='text-textSecondary'>No spills match.</p>
      )}
    </div>
  )
}

export default SpillsPage
