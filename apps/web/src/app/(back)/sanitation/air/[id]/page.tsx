import type { Metadata } from 'next'
import { notFound } from 'next/navigation'

import { AirActions } from '@/components/sanitation/CleaningForms'
import { AirStatusBadge, formatDateTime, SanitationHeader, SanitationTabs } from '@/components/sanitation/SanitationBits'
import { activityFor, companyTimeZone, locationNames, rightsAt, userNameMap } from '@/lib/forgeSanitation'
import { loadAirRequest } from '@/lib/forgeSanitationCleaning'
import { AIR_CHECKS, airMoves, isUuid } from '@/lib/forgeSanitationRules'
import { sanitationPage } from '@/lib/forgeSanitationServer'

export const metadata: Metadata = { title: 'Compressed-air request' }

/** Port slice 30b: one compressed-air request: its checks, the decision, and the work done and checked. */
const AirRequestPage = async ({ params }: { params: Promise<{ id: string }> }) => {
  const { id } = await params
  const page = await sanitationPage()
  const row = isUuid(id) ? await loadAirRequest(page.organizationId, id) : null

  if (!row || !rightsAt(page.rights, row.location_id).view) notFound()
  const can = rightsAt(page.rights, row.location_id)

  const moves = airMoves(row.status).filter(move =>
    move === 'complete' ? can.clean || can.manage : move === 'verify' ? can.verify || can.manage : move === 'cancel' ? can.manage || row.requested_by === page.userId : can.manage
  )

  const [locations, activity, timeZone] = await Promise.all([locationNames(page.organizationId), activityFor(row.id), companyTimeZone(page.organizationId)])
  const users = await userNameMap([row.requested_by, row.decided_by, row.completed_by, row.verified_by, ...activity.map(item => item.actor_user_id)])

  return (
    <div className='flex flex-col gap-6'>
      <SanitationHeader title={`${row.request_number}: ${row.area_description}`} description={locations.get(row.location_id)} />
      <SanitationTabs active='air' />
      <div className='flex flex-wrap items-center gap-3 text-sm'>
        <AirStatusBadge status={row.status} />
        <span>
          Requested by {users.get(row.requested_by || '')} on {formatDateTime(row.created_at, timeZone)}
        </span>
        {row.planned_at ? <span>Planned for {formatDateTime(row.planned_at, timeZone)}</span> : null}
      </div>
      {row.reason ? <p className='text-sm whitespace-pre-wrap'>{row.reason}</p> : null}
      <ul className='flex flex-col gap-1 text-sm' data-air-check-list>
        {AIR_CHECKS.map(check => (
          <li key={check.key} className={row[check.key] ? '' : 'text-textSecondary'}>
            {row[check.key] ? '✓' : '○'} {check.label}
          </li>
        ))}
      </ul>
      {row.decided_at ? (
        <p className='text-sm'>
          {row.status === 'denied' ? 'Denied' : 'Approved'} by {users.get(row.decided_by || '')} on {formatDateTime(row.decided_at, timeZone)}
          {row.decision_note ? `: ${row.decision_note}` : ''}
        </p>
      ) : null}
      {row.completed_at ? (
        <p className='text-sm'>
          Done by {users.get(row.completed_by || '')} on {formatDateTime(row.completed_at, timeZone)}
          {row.completion_note ? `: ${row.completion_note}` : ''}
        </p>
      ) : null}
      {row.verified_at ? (
        <p className='text-sm'>
          Area checked by {users.get(row.verified_by || '')} on {formatDateTime(row.verified_at, timeZone)}
        </p>
      ) : null}
      <AirActions request={row} moves={moves} />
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

export default AirRequestPage
