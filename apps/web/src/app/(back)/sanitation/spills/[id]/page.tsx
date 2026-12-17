import type { Metadata } from 'next'
import Link from 'next/link'
import { notFound } from 'next/navigation'

import { SpillActions } from '@/components/sanitation/ReportForms'
import { formatDateTime, PhotoStrip, SanitationHeader, SanitationTabs, SpillStatusBadge } from '@/components/sanitation/SanitationBits'
import { activityFor, companyTimeZone, loadArea, loadFinding, locationNames, rightsAt, userNameMap } from '@/lib/forgeSanitation'
import { namesFor } from '@/lib/forgeSanitationCleaning'
import { loadSpill } from '@/lib/forgeSanitationField'
import { isUuid, SPILL_HAZARDS, spillMoveRight, spillMoves } from '@/lib/forgeSanitationRules'
import { sanitationPage } from '@/lib/forgeSanitationServer'

export const metadata: Metadata = { title: 'Spill' }

/** Port slice 30c: one spill: what happened, the clean-up and its verification, and any finding. */
const SpillPage = async ({ params }: { params: Promise<{ id: string }> }) => {
  const { id } = await params
  const page = await sanitationPage()
  const row = isUuid(id) ? await loadSpill(page.organizationId, id) : null

  if (!row || !rightsAt(page.rights, row.location_id).view) notFound()
  const can = rightsAt(page.rights, row.location_id)
  const moves = spillMoves(row.status).filter(move => (spillMoveRight(move) === 'clean' ? can.clean || can.verify || can.manage : can.verify || can.manage))

  const [locations, activity, timeZone, area, finding, assets] = await Promise.all([
    locationNames(page.organizationId),
    activityFor(row.id),
    companyTimeZone(page.organizationId),
    row.area_id ? loadArea(page.organizationId, row.area_id) : null,
    row.finding_id ? loadFinding(page.organizationId, row.finding_id) : null,
    namesFor('forge_assets', page.organizationId, [row.asset_id])
  ])

  const users = await userNameMap([row.reported_by, row.cleanup_started_by, row.cleaned_by, row.verified_by, row.closed_by, ...activity.map(item => item.actor_user_id)])
  const hazards = SPILL_HAZARDS.filter(hazard => row[hazard.key])

  return (
    <div className='flex flex-col gap-6'>
      <SanitationHeader title={`${row.spill_number}: ${row.product}`} description={[locations.get(row.location_id), area?.name, row.exact_location].filter(Boolean).join(' · ')} />
      <SanitationTabs active='spills' />
      <div className='flex flex-wrap items-center gap-3 text-sm'>
        <SpillStatusBadge status={row.status} />
        <span>
          Reported by {users.get(row.reported_by || '')} on {formatDateTime(row.reported_at, timeZone)}
        </span>
        {row.estimated_quantity ? <span>About {row.estimated_quantity}</span> : null}
        {row.asset_id ? <span>Equipment: {assets.get(row.asset_id)}</span> : null}
      </div>
      {hazards.length ? (
        <ul className='text-destructive flex flex-wrap gap-3 text-sm' data-spill-hazards>
          {hazards.map(hazard => (
            <li key={hazard.key}>⚠ {hazard.label}</li>
          ))}
        </ul>
      ) : null}
      {row.cause ? <p className='text-sm whitespace-pre-wrap'>Cause: {row.cause}</p> : null}
      {row.production_impact ? <p className='text-sm whitespace-pre-wrap'>Effect on production: {row.production_impact}</p> : null}
      <PhotoStrip photos={row.photos} />
      <dl className='grid gap-1 text-sm md:grid-cols-2'>
        {row.cleanup_started_at ? (
          <div>
            Clean-up started by {users.get(row.cleanup_started_by || '')} on {formatDateTime(row.cleanup_started_at, timeZone)}
          </div>
        ) : null}
        {row.cleaned_at ? (
          <div>
            Cleaned by {users.get(row.cleaned_by || '')} on {formatDateTime(row.cleaned_at, timeZone)}
            {row.cleanup_note ? `: ${row.cleanup_note}` : ''}
          </div>
        ) : null}
        {row.verified_at ? (
          <div>
            Verified by {users.get(row.verified_by || '')} on {formatDateTime(row.verified_at, timeZone)}
          </div>
        ) : null}
        {row.closed_at ? (
          <div>
            Closed by {users.get(row.closed_by || '')} on {formatDateTime(row.closed_at, timeZone)}
            {row.close_note ? `: ${row.close_note}` : ''}
          </div>
        ) : null}
      </dl>
      {finding ? (
        <p className='text-sm' data-spill-finding-link>
          Finding{' '}
          <Link href={'/sanitation/findings/' + finding.id} className='text-primary hover:underline'>
            {finding.finding_number}
          </Link>{' '}
          ({finding.severity})
        </p>
      ) : null}
      <SpillActions spillId={row.id} moves={moves} canFinding={can.inspect && !row.finding_id} />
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

export default SpillPage
