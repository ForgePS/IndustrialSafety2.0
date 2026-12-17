import type { Metadata } from 'next'
import Link from 'next/link'
import { Button } from '@repo/ui/components/ui/button'

import { ComplianceBadge, formatDateTime, InspectionStatusBadge, SanitationHeader, SanitationTabs } from '@/components/sanitation/SanitationBits'
import { companyTimeZone, listInspections, locationNames, userNameMap } from '@/lib/forgeSanitation'
import { isUuid } from '@/lib/forgeSanitationRules'
import { sanitationPage } from '@/lib/forgeSanitationServer'

export const metadata: Metadata = { title: 'Sanitation inspections' }

const FILTERS = [
  { key: '', label: 'All' },
  { key: 'in_progress', label: 'In progress' },
  { key: 'completed', label: 'Completed' },
  { key: 'discarded', label: 'Discarded' }
]

/** Port slice 30a: sanitation inspections at the locations the person can see, newest first. */
const InspectionsPage = async ({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) => {
  const page = await sanitationPage()
  const params = await searchParams
  const status = FILTERS.some(filter => filter.key && filter.key === params.status) ? (params.status as string) : ''
  const areaId = isUuid(params.area) ? (params.area as string) : null

  const [rows, locations, timeZone] = await Promise.all([
    listInspections({ organizationId: page.organizationId, grant: page.grant, status: status || null, areaId }),
    locationNames(page.organizationId),
    companyTimeZone(page.organizationId)
  ])

  const names = await userNameMap(rows.map(row => row.inspector_user_id))

  return (
    <div className='flex flex-col gap-6'>
      <SanitationHeader title='Inspections' description='Sanitation, housekeeping and pre-operational inspections.'>
        {page.rights.inspect ? (
          <Button asChild>
            <Link href='/sanitation/inspections/new' data-new-inspection>
              Start inspection
            </Link>
          </Button>
        ) : null}
      </SanitationHeader>
      <SanitationTabs active='inspections' />
      <div className='flex flex-wrap gap-2 text-sm'>
        {FILTERS.map(filter => (
          <Link
            key={filter.key}
            href={'/sanitation/inspections' + (filter.key ? '?status=' + filter.key : '')}
            className={'rounded-md border px-3 py-1 ' + (status === filter.key ? 'border-primary text-primary' : '')}
          >
            {filter.label}
          </Link>
        ))}
      </div>
      {rows.length ? (
        <div className='overflow-x-auto rounded-md border'>
          <table className='w-full text-sm' data-inspections>
            <thead className='bg-muted/50 text-left'>
              <tr>
                <th className='p-2'>Number</th>
                <th className='p-2'>Inspection</th>
                <th className='p-2'>Location</th>
                <th className='p-2'>Inspector</th>
                <th className='p-2'>Started</th>
                <th className='p-2'>Status</th>
                <th className='p-2'>Score</th>
              </tr>
            </thead>
            <tbody>
              {rows.map(row => (
                <tr key={row.id} className='border-t' data-inspection-row={row.inspection_number}>
                  <td className='p-2 font-medium'>
                    <Link href={'/sanitation/inspections/' + row.id} className='text-primary hover:underline'>
                      {row.inspection_number}
                    </Link>
                  </td>
                  <td className='p-2'>
                    {row.title}
                    {row.is_preop ? <span className='text-textSecondary'> · pre-op</span> : null}
                  </td>
                  <td className='p-2'>{locations.get(row.location_id)}</td>
                  <td className='p-2'>{names.get(row.inspector_user_id) || ''}</td>
                  <td className='p-2'>{formatDateTime(row.started_at, timeZone)}</td>
                  <td className='p-2'>
                    <span className='flex flex-wrap gap-1'>
                      <InspectionStatusBadge status={row.status} />
                      <ComplianceBadge status={row.compliance_status} />
                    </span>
                  </td>
                  <td className='p-2'>{row.score_percent === null ? '' : `${Number(row.score_percent)}%`}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <p className='text-textSecondary'>No inspections{status ? ' with that status' : ' yet'}.</p>
      )}
    </div>
  )
}

export default InspectionsPage
