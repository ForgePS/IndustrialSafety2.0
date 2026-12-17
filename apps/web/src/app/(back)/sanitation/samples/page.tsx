import type { Metadata } from 'next'
import Link from 'next/link'
import { Button } from '@repo/ui/components/ui/button'

import { formatDateTime, SampleStatusBadge, SanitationHeader, SanitationTabs } from '@/components/sanitation/SanitationBits'
import { companyTimeZone, locationNames } from '@/lib/forgeSanitation'
import { listSamples, SAMPLE_FILTERS } from '@/lib/forgeSanitationField'
import { SAMPLE_TYPES } from '@/lib/forgeSanitationRules'
import { sanitationPage } from '@/lib/forgeSanitationServer'

export const metadata: Metadata = { title: 'Environmental samples' }

/** Port slice 30c: environmental monitoring samples (ATP, swabs, air, water) and their results. */
const SamplesPage = async ({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) => {
  const page = await sanitationPage()
  const params = await searchParams
  const filter = (Object.keys(SAMPLE_FILTERS).includes(params.filter as string) ? params.filter : 'pending') as keyof typeof SAMPLE_FILTERS

  const [rows, locations, timeZone] = await Promise.all([
    listSamples(page.organizationId, page.grant, SAMPLE_FILTERS[filter].statuses),
    locationNames(page.organizationId),
    companyTimeZone(page.organizationId)
  ])

  return (
    <div className='flex flex-col gap-6'>
      <SanitationHeader title='Environmental samples' description='A failed sample opens a finding: critical in a food-contact zone, major elsewhere.'>
        {page.rights.inspect ? (
          <Button asChild>
            <Link href='/sanitation/samples/new' data-new-sample>
              Record a sample
            </Link>
          </Button>
        ) : null}
      </SanitationHeader>
      <SanitationTabs active='samples' />
      <div className='flex flex-wrap gap-2 text-sm'>
        {Object.entries(SAMPLE_FILTERS).map(([key, item]) => (
          <Link key={key} href={'/sanitation/samples' + (key === 'pending' ? '' : '?filter=' + key)} className={'rounded-md border px-3 py-1 ' + (filter === key ? 'border-primary text-primary' : '')}>
            {item.label}
          </Link>
        ))}
      </div>
      {rows.length ? (
        <div className='overflow-x-auto rounded-md border'>
          <table className='w-full text-sm' data-samples>
            <thead className='bg-muted/50 text-left'>
              <tr>
                <th className='p-2'>Number</th>
                <th className='p-2'>Sample point</th>
                <th className='p-2'>Type and test</th>
                <th className='p-2'>Collected</th>
                <th className='p-2'>Result</th>
                <th className='p-2'>Status</th>
              </tr>
            </thead>
            <tbody>
              {rows.map(row => (
                <tr key={row.id} className='border-t' data-sample-row={row.sample_number}>
                  <td className='p-2 font-medium'>
                    <Link href={'/sanitation/samples/' + row.id} className='text-primary hover:underline'>
                      {row.sample_number}
                    </Link>
                  </td>
                  <td className='p-2'>
                    {row.sample_point}
                    <span className='text-textSecondary'> · {locations.get(row.location_id)}</span>
                  </td>
                  <td className='p-2'>{[SAMPLE_TYPES[row.sample_type as keyof typeof SAMPLE_TYPES] || row.sample_type, row.test_name].filter(Boolean).join(' · ')}</td>
                  <td className='p-2'>{formatDateTime(row.collected_at, timeZone)}</td>
                  <td className='p-2'>{row.result ? `${row.result}${row.result_units ? ' ' + row.result_units : ''}` : '—'}</td>
                  <td className='p-2'>
                    <SampleStatusBadge status={row.status} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <p className='text-textSecondary'>No samples match.</p>
      )}
    </div>
  )
}

export default SamplesPage
