import type { Metadata } from 'next'
import Link from 'next/link'
import { Button } from '@repo/ui/components/ui/button'

import { FindingStatusBadge, formatDateTime, SanitationHeader, SanitationTabs, SeverityBadge } from '@/components/sanitation/SanitationBits'
import { capaSummaries, companyTimeZone, listAreas, listFindings, locationNames } from '@/lib/forgeSanitation'
import { SEVERITY_LABELS } from '@/lib/forgeSanitationRules'
import { sanitationPage } from '@/lib/forgeSanitationServer'

export const metadata: Metadata = { title: 'Sanitation findings' }

const STATUSES = [
  { key: 'unresolved', label: 'Open and in progress' },
  { key: 'open', label: 'Open' },
  { key: 'in_progress', label: 'In progress' },
  { key: 'closed', label: 'Closed' },
  { key: 'all', label: 'All' }
]

/** Port slice 30a: sanitation findings, unresolved first by default, with their corrective actions. */
const FindingsPage = async ({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) => {
  const page = await sanitationPage()
  const params = await searchParams
  const status = STATUSES.some(item => item.key === params.status) ? (params.status as string) : 'unresolved'
  const severity = Object.keys(SEVERITY_LABELS).includes(params.severity as string) ? (params.severity as string) : ''

  const [rows, locations, areas, timeZone] = await Promise.all([
    listFindings({ organizationId: page.organizationId, grant: page.grant, status: status === 'all' ? null : status, severity: severity || null }),
    locationNames(page.organizationId),
    listAreas(page.organizationId, page.grant, true),
    companyTimeZone(page.organizationId)
  ])

  const capas = await capaSummaries(page.organizationId, rows.map(row => row.capa_id))
  const areaNames = new Map(areas.map(area => [area.id, area.name]))

  const link = (next: Record<string, string>) => {
    const query = new URLSearchParams({ ...(status !== 'unresolved' ? { status } : {}), ...(severity ? { severity } : {}), ...next })

    for (const [key, value] of [...query.entries()]) if (!value) query.delete(key)

    return '/sanitation/findings' + (query.toString() ? '?' + query : '')
  }

  return (
    <div className='flex flex-col gap-6'>
      <SanitationHeader title='Findings' description='What inspections and dust measurements found, and what was done about it.'>
        {page.rights.inspect ? (
          <Button asChild variant='outline'>
            <Link href='/sanitation/findings/new' data-new-finding>
              Record a finding
            </Link>
          </Button>
        ) : null}
      </SanitationHeader>
      <SanitationTabs active='findings' />
      <div className='flex flex-wrap gap-2 text-sm'>
        {STATUSES.map(item => (
          <Link key={item.key} href={link({ status: item.key === 'unresolved' ? '' : item.key })} className={'rounded-md border px-3 py-1 ' + (status === item.key ? 'border-primary text-primary' : '')}>
            {item.label}
          </Link>
        ))}
        <span className='text-textSecondary self-center px-2'>|</span>
        {[['', 'Any severity'], ...Object.entries(SEVERITY_LABELS)].map(([key, label]) => (
          <Link key={key} href={link({ severity: key })} className={'rounded-md border px-3 py-1 ' + (severity === key ? 'border-primary text-primary' : '')}>
            {label}
          </Link>
        ))}
      </div>
      {rows.length ? (
        <div className='overflow-x-auto rounded-md border'>
          <table className='w-full text-sm' data-findings>
            <thead className='bg-muted/50 text-left'>
              <tr>
                <th className='p-2'>Number</th>
                <th className='p-2'>Finding</th>
                <th className='p-2'>Where</th>
                <th className='p-2'>Severity</th>
                <th className='p-2'>Status</th>
                <th className='p-2'>Corrective action</th>
                <th className='p-2'>Found</th>
              </tr>
            </thead>
            <tbody>
              {rows.map(row => {
                const capa = row.capa_id ? capas.get(row.capa_id) : null

                return (
                  <tr key={row.id} className='border-t' data-finding-row={row.finding_number}>
                    <td className='p-2 font-medium'>
                      <Link href={'/sanitation/findings/' + row.id} className='text-primary hover:underline'>
                        {row.finding_number}
                      </Link>
                    </td>
                    <td className='p-2'>
                      {row.title}
                      {row.is_recurring ? <span className='text-destructive'> · {row.recurrence_count}× in 90 days</span> : null}
                      {row.stop_work ? <span className='text-destructive'> · stop work</span> : null}
                    </td>
                    <td className='p-2'>
                      {locations.get(row.location_id)}
                      {row.area_id ? ` · ${areaNames.get(row.area_id) || ''}` : ''}
                    </td>
                    <td className='p-2'>
                      <SeverityBadge severity={row.severity} />
                    </td>
                    <td className='p-2'>
                      <FindingStatusBadge status={row.status} />
                    </td>
                    <td className='p-2'>
                      {capa ? (
                        <Link href={'/corrective-actions/' + capa.id} className='text-primary hover:underline'>
                          {capa.action_number}
                        </Link>
                      ) : null}
                    </td>
                    <td className='p-2'>{formatDateTime(row.created_at, timeZone)}</td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      ) : (
        <p className='text-textSecondary'>No findings match.</p>
      )}
    </div>
  )
}

export default FindingsPage
