import type { Metadata } from 'next'
import Link from 'next/link'
import { notFound } from 'next/navigation'

import { SampleResultForm } from '@/components/sanitation/ReportForms'
import { formatDateTime, PhotoStrip, SampleStatusBadge, SanitationHeader, SanitationTabs } from '@/components/sanitation/SanitationBits'
import { activityFor, companyTimeZone, loadArea, loadFinding, loadZone, locationNames, rightsAt, userNameMap } from '@/lib/forgeSanitation'
import { loadSample } from '@/lib/forgeSanitationField'
import { isUuid, SAMPLE_TYPES, sampleFailSeverity } from '@/lib/forgeSanitationRules'
import { sanitationPage } from '@/lib/forgeSanitationServer'

export const metadata: Metadata = { title: 'Environmental sample' }

/** Port slice 30c: one environmental sample, its result, and the finding a failure opened. */
const SamplePage = async ({ params }: { params: Promise<{ id: string }> }) => {
  const { id } = await params
  const page = await sanitationPage()
  const row = isUuid(id) ? await loadSample(page.organizationId, id) : null

  if (!row || !rightsAt(page.rights, row.location_id).view) notFound()
  const can = rightsAt(page.rights, row.location_id)

  const [locations, activity, timeZone, area, zone, finding] = await Promise.all([
    locationNames(page.organizationId),
    activityFor(row.id),
    companyTimeZone(page.organizationId),
    row.area_id ? loadArea(page.organizationId, row.area_id) : null,
    row.zone_id ? loadZone(page.organizationId, row.zone_id) : null,
    row.finding_id ? loadFinding(page.organizationId, row.finding_id) : null
  ])

  const users = await userNameMap([row.collected_by, row.result_by, ...activity.map(item => item.actor_user_id)])

  return (
    <div className='flex flex-col gap-6'>
      <SanitationHeader
        title={`${row.sample_number}: ${row.sample_point}`}
        description={[locations.get(row.location_id), zone ? `Zone ${zone.code || zone.name}${zone.is_food_contact ? ' (food contact)' : ''}` : null, area?.name].filter(Boolean).join(' · ')}
      />
      <SanitationTabs active='samples' />
      <div className='flex flex-wrap items-center gap-3 text-sm'>
        <SampleStatusBadge status={row.status} />
        <span>{[SAMPLE_TYPES[row.sample_type as keyof typeof SAMPLE_TYPES] || row.sample_type, row.test_name, row.laboratory].filter(Boolean).join(' · ')}</span>
        <span>
          Collected by {users.get(row.collected_by || '')} on {formatDateTime(row.collected_at, timeZone)}
        </span>
        {row.lot_batch ? <span>Lot {row.lot_batch}</span> : null}
      </div>
      {row.result ? (
        <p className='text-sm' data-sample-result-text>
          Result: <span className='font-medium'>{row.result}</span>
          {row.result_units ? ' ' + row.result_units : ''}
          {row.detection_limit ? ` (detection limit ${row.detection_limit})` : ''} · entered by {users.get(row.result_by || '')} on {formatDateTime(row.result_at, timeZone)}
        </p>
      ) : null}
      {row.notes ? <p className='text-sm whitespace-pre-wrap'>{row.notes}</p> : null}
      <PhotoStrip photos={row.photos} />
      {finding ? (
        <p className='text-sm'>
          Finding{' '}
          <Link href={'/sanitation/findings/' + finding.id} className='text-primary hover:underline'>
            {finding.finding_number}
          </Link>{' '}
          ({finding.severity})
        </p>
      ) : null}
      {row.status === 'pending' && can.inspect ? <SampleResultForm sampleId={row.id} defaultSeverity={sampleFailSeverity(Boolean(zone?.is_food_contact))} /> : null}
      <section className='flex flex-col gap-2'>
        <h2 className='text-lg font-semibold'>Activity</h2>
        <ul className='flex flex-col gap-1 text-sm'>
          {activity.map(item => (
            <li key={item.id}>
              <span className='text-textSecondary'>{formatDateTime(item.created_at, timeZone)}</span> · {item.message}
              {item.actor_user_id ? <span className='text-textSecondary'> · {users.get(item.actor_user_id)}</span> : null}
            </li>
          ))}
        </ul>
      </section>
    </div>
  )
}

export default SamplePage
