import type { Metadata } from 'next'
import Link from 'next/link'
import { notFound } from 'next/navigation'

import { ConcernActions } from '@/components/sanitation/ReportForms'
import { ConcernStatusBadge, formatDateTime, PhotoStrip, SanitationHeader, SanitationTabs } from '@/components/sanitation/SanitationBits'
import { activityFor, companyTimeZone, loadArea, loadFinding, locationNames, rightsAt, userNameMap } from '@/lib/forgeSanitation'
import { loadConcern } from '@/lib/forgeSanitationField'
import { CONCERN_TYPES, concernMoves, isUuid } from '@/lib/forgeSanitationRules'
import { sanitationPage } from '@/lib/forgeSanitationServer'

export const metadata: Metadata = { title: 'Sanitation concern' }

/** Port slice 30c: one concern and how it was dealt with. */
const ConcernPage = async ({ params }: { params: Promise<{ id: string }> }) => {
  const { id } = await params
  const page = await sanitationPage()
  const row = isUuid(id) ? await loadConcern(page.organizationId, id) : null

  // The reporter can follow their own concern even with no view right at the location.
  if (!row || !(rightsAt(page.rights, row.location_id).view || row.reported_by === page.userId)) notFound()
  const can = rightsAt(page.rights, row.location_id)

  const [locations, activity, timeZone, area, finding] = await Promise.all([
    locationNames(page.organizationId),
    activityFor(row.id),
    companyTimeZone(page.organizationId),
    row.area_id ? loadArea(page.organizationId, row.area_id) : null,
    row.finding_id ? loadFinding(page.organizationId, row.finding_id) : null
  ])

  const users = await userNameMap([row.reported_by, row.reviewed_by, row.resolved_by, ...activity.map(item => item.actor_user_id)])

  return (
    <div className='flex flex-col gap-6'>
      <SanitationHeader
        title={`${row.concern_number}: ${CONCERN_TYPES[row.concern_type as keyof typeof CONCERN_TYPES] || row.concern_type}`}
        description={[locations.get(row.location_id), area?.name].filter(Boolean).join(' · ')}
      />
      <SanitationTabs active='concerns' />
      <div className='flex flex-wrap items-center gap-3 text-sm'>
        <ConcernStatusBadge status={row.status} />
        <span>
          Reported by {users.get(row.reported_by || '')} on {formatDateTime(row.reported_at, timeZone)}
        </span>
      </div>
      <p className='text-sm whitespace-pre-wrap'>{row.description}</p>
      <PhotoStrip photos={row.photos} />
      {row.reviewed_at ? (
        <p className='text-sm'>
          Reviewed by {users.get(row.reviewed_by || '')} on {formatDateTime(row.reviewed_at, timeZone)}
        </p>
      ) : null}
      {row.resolved_at ? (
        <p className='text-sm' data-concern-resolution>
          {row.status === 'converted' ? 'Made a finding' : row.status === 'dismissed' ? 'Dismissed' : 'Resolved'} by {users.get(row.resolved_by || '')} on{' '}
          {formatDateTime(row.resolved_at, timeZone)}
          {row.resolution_note ? `: ${row.resolution_note}` : ''}
        </p>
      ) : null}
      {finding ? (
        <p className='text-sm'>
          Finding{' '}
          <Link href={'/sanitation/findings/' + finding.id} className='text-primary hover:underline'>
            {finding.finding_number}
          </Link>
        </p>
      ) : null}
      <ConcernActions concernId={row.id} moves={can.inspect ? concernMoves(row.status) : []} />
      {can.view ? (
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
      ) : null}
    </div>
  )
}

export default ConcernPage
