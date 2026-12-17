import type { Metadata } from 'next'
import Link from 'next/link'
import { Button } from '@repo/ui/components/ui/button'

import { ConcernStatusBadge, formatDateTime, SanitationHeader, SanitationTabs } from '@/components/sanitation/SanitationBits'
import { companyTimeZone, locationNames, viewGrant } from '@/lib/forgeSanitation'
import { CONCERN_FILTERS, listConcerns } from '@/lib/forgeSanitationField'
import { CONCERN_TYPES } from '@/lib/forgeSanitationRules'
import { sanitationPage } from '@/lib/forgeSanitationServer'

export const metadata: Metadata = { title: 'Sanitation concerns' }

/** Port slice 30c: concerns reported from the floor, reviewed and resolved, dismissed or made into findings. */
const ConcernsPage = async ({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) => {
  const page = await sanitationPage()
  const params = await searchParams
  const filter = (Object.keys(CONCERN_FILTERS).includes(params.filter as string) ? params.filter : 'open') as keyof typeof CONCERN_FILTERS

  const [rows, locations, timeZone] = await Promise.all([
    listConcerns(page.organizationId, page.grant, CONCERN_FILTERS[filter].statuses),
    locationNames(page.organizationId),
    companyTimeZone(page.organizationId)
  ])

  return (
    <div className='flex flex-col gap-6'>
      <SanitationHeader title='Sanitation concerns' description='Pests, trash, leaks, foreign material and anything else someone saw.'>
        {viewGrant({ ...page.rights, view: null }) ? (
          <Button asChild>
            <Link href='/sanitation/concerns/new' data-new-concern>
              Report a concern
            </Link>
          </Button>
        ) : null}
      </SanitationHeader>
      <SanitationTabs active='concerns' />
      <div className='flex flex-wrap gap-2 text-sm'>
        {Object.entries(CONCERN_FILTERS).map(([key, item]) => (
          <Link key={key} href={'/sanitation/concerns' + (key === 'open' ? '' : '?filter=' + key)} className={'rounded-md border px-3 py-1 ' + (filter === key ? 'border-primary text-primary' : '')}>
            {item.label}
          </Link>
        ))}
      </div>
      {rows.length ? (
        <div className='overflow-x-auto rounded-md border'>
          <table className='w-full text-sm' data-concerns>
            <thead className='bg-muted/50 text-left'>
              <tr>
                <th className='p-2'>Number</th>
                <th className='p-2'>Kind</th>
                <th className='p-2'>What was seen</th>
                <th className='p-2'>Where</th>
                <th className='p-2'>Reported</th>
                <th className='p-2'>Status</th>
              </tr>
            </thead>
            <tbody>
              {rows.map(row => (
                <tr key={row.id} className='border-t' data-concern-row={row.concern_number}>
                  <td className='p-2 font-medium'>
                    <Link href={'/sanitation/concerns/' + row.id} className='text-primary hover:underline'>
                      {row.concern_number}
                    </Link>
                  </td>
                  <td className='p-2'>{CONCERN_TYPES[row.concern_type as keyof typeof CONCERN_TYPES] || row.concern_type}</td>
                  <td className='max-w-md truncate p-2'>{row.description}</td>
                  <td className='p-2'>{locations.get(row.location_id)}</td>
                  <td className='p-2'>{formatDateTime(row.reported_at, timeZone)}</td>
                  <td className='p-2'>
                    <ConcernStatusBadge status={row.status} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <p className='text-textSecondary'>No concerns match.</p>
      )}
    </div>
  )
}

export default ConcernsPage
