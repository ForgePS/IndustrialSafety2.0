import type { Metadata } from 'next'
import Link from 'next/link'
import { Button } from '@repo/ui/components/ui/button'

import { DustBadge, formatDateTime, SanitationHeader, SanitationTabs } from '@/components/sanitation/SanitationBits'
import { companyTimeZone, listAreas, listDust, locationNames, userNameMap } from '@/lib/forgeSanitation'
import { formatInches } from '@/lib/forgeSanitationRules'
import { sanitationPage } from '@/lib/forgeSanitationServer'

export const metadata: Metadata = { title: 'Dust measurements' }

/** Port slice 30a: combustible dust measurements, newest first; ?over=1 shows only those over the action level. */
const DustPage = async ({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) => {
  const page = await sanitationPage()
  const params = await searchParams
  const over = params.over === '1'

  const [rows, locations, areas, timeZone] = await Promise.all([
    listDust({ organizationId: page.organizationId, grant: page.grant, exceedsOnly: over }),
    locationNames(page.organizationId),
    listAreas(page.organizationId, page.grant, true),
    companyTimeZone(page.organizationId)
  ])

  const names = await userNameMap(rows.map(row => row.measured_by))
  const areaNames = new Map(areas.map(area => [area.id, area.name]))

  return (
    <div className='flex flex-col gap-6'>
      <SanitationHeader
        title='Dust measurements'
        description='Dust depth in priority housekeeping areas is held to the action level (1/8 inch under OSHA 29 CFR 1910.272(j)(2), or a stricter company level).'
      >
        {page.rights.inspect ? (
          <Button asChild>
            <Link href='/sanitation/dust/new' data-new-dust>
              Record dust
            </Link>
          </Button>
        ) : null}
      </SanitationHeader>
      <SanitationTabs active='dust' />
      <div className='flex gap-2 text-sm'>
        <Link href='/sanitation/dust' className={'rounded-md border px-3 py-1 ' + (!over ? 'border-primary text-primary' : '')}>
          All
        </Link>
        <Link href='/sanitation/dust?over=1' className={'rounded-md border px-3 py-1 ' + (over ? 'border-primary text-primary' : '')}>
          Over the action level
        </Link>
      </div>
      {rows.length ? (
        <div className='overflow-x-auto rounded-md border'>
          <table className='w-full text-sm' data-dust>
            <thead className='bg-muted/50 text-left'>
              <tr>
                <th className='p-2'>Number</th>
                <th className='p-2'>Where</th>
                <th className='p-2'>Surface</th>
                <th className='p-2'>Depth</th>
                <th className='p-2'>Action level</th>
                <th className='p-2'>Result</th>
                <th className='p-2'>Measured</th>
              </tr>
            </thead>
            <tbody>
              {rows.map(row => (
                <tr key={row.id} className='border-t' data-dust-row={row.measurement_number}>
                  <td className='p-2 font-medium'>{row.measurement_number}</td>
                  <td className='p-2'>
                    {locations.get(row.location_id)}
                    {row.area_id ? ` · ${areaNames.get(row.area_id) || ''}` : ''}
                  </td>
                  <td className='p-2'>
                    {row.surface}
                    {row.measurement_point ? ` · ${row.measurement_point}` : ''}
                  </td>
                  <td className='p-2'>
                    {row.depth} {row.unit}
                    {row.unit === 'mm' ? <span className='text-textSecondary'> ({formatInches(row.depth_in)})</span> : null}
                  </td>
                  <td className='p-2'>{row.is_priority ? formatInches(row.threshold_in) : ''}</td>
                  <td className='p-2'>
                    <span className='flex flex-wrap items-center gap-2'>
                      <DustBadge exceeds={row.exceeds} priority={row.is_priority} />
                      {row.finding_id ? (
                        <Link href={'/sanitation/findings/' + row.finding_id} className='text-primary hover:underline'>
                          Finding
                        </Link>
                      ) : null}
                    </span>
                  </td>
                  <td className='p-2'>
                    {formatDateTime(row.measured_at, timeZone)}
                    {row.measured_by ? <span className='text-textSecondary'> · {names.get(row.measured_by)}</span> : null}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <p className='text-textSecondary'>No measurements{over ? ' over the action level' : ' yet'}.</p>
      )}
    </div>
  )
}

export default DustPage
