import type { Metadata } from 'next'
import Link from 'next/link'
import { notFound } from 'next/navigation'
import { Card, CardContent, CardHeader, CardTitle } from '@repo/ui/components/ui/card'

import { FindingActions } from '@/components/sanitation/FieldForms'
import { FindingStatusBadge, formatDateTime, PhotoStrip, SanitationHeader, SanitationTabs, SeverityBadge } from '@/components/sanitation/SanitationBits'
import { activityFor, capaSummaries, companyTimeZone, loadArea, loadDust, loadFinding, loadInspection, locationNames, rightsAt, userNameMap } from '@/lib/forgeSanitation'
import { findingNeedsCapa, formatInches, isUuid } from '@/lib/forgeSanitationRules'
import { sanitationPage } from '@/lib/forgeSanitationServer'

export const metadata: Metadata = { title: 'Sanitation finding' }

/** Port slice 30a: one finding, where it came from, its corrective action, and starting, closing or reopening it. */
const FindingPage = async ({ params }: { params: Promise<{ id: string }> }) => {
  const { id } = await params
  const page = await sanitationPage()
  const finding = isUuid(id) ? await loadFinding(page.organizationId, id) : null

  if (!finding || !rightsAt(page.rights, finding.location_id).view) notFound()
  const can = rightsAt(page.rights, finding.location_id)

  const [area, inspection, dust, locations, capas, activity, timeZone] = await Promise.all([
    finding.area_id ? loadArea(page.organizationId, finding.area_id) : null,
    finding.inspection_id ? loadInspection(page.organizationId, finding.inspection_id) : null,
    finding.dust_id ? loadDust(page.organizationId, finding.dust_id) : null,
    locationNames(page.organizationId),
    capaSummaries(page.organizationId, [finding.capa_id]),
    activityFor(finding.id),
    companyTimeZone(page.organizationId)
  ])

  const names = await userNameMap([finding.reported_by, finding.closed_by, ...activity.map(row => row.actor_user_id)])
  const capa = finding.capa_id ? capas.get(finding.capa_id) : null
  const inspectionPhotos = inspection && finding.question_key ? inspection.responses?.[finding.question_key]?.photos || [] : []

  return (
    <div className='flex flex-col gap-6'>
      <SanitationHeader title={`${finding.finding_number}: ${finding.title}`} description={[locations.get(finding.location_id), area?.name].filter(Boolean).join(' · ')} />
      <SanitationTabs active='findings' />
      <div className='flex flex-wrap items-center gap-2 text-sm' data-finding-summary>
        <SeverityBadge severity={finding.severity} />
        <FindingStatusBadge status={finding.status} />
        {finding.is_recurring ? <span className='text-destructive font-medium'>Recurring: {finding.recurrence_count}× in this area in 90 days</span> : null}
        {finding.stop_work ? <span className='text-destructive font-medium'>Stop work</span> : null}
        {finding.product_hold ? <span className='text-destructive font-medium'>Product hold</span> : null}
      </div>
      {can.inspect ? <FindingActions findingId={finding.id} status={finding.status} needsCapa={findingNeedsCapa(finding.severity) && !finding.capa_id} /> : null}
      <Card>
        <CardContent className='flex flex-col gap-3 p-4 text-sm'>
          {finding.description ? <p className='whitespace-pre-wrap'>{finding.description}</p> : null}
          {finding.regulation_refs?.length ? <p>Reference: {finding.regulation_refs.join(', ')}</p> : null}
          <p className='text-textSecondary'>
            Recorded {formatDateTime(finding.created_at, timeZone)}
            {finding.reported_by ? ` by ${names.get(finding.reported_by)}` : ''}
          </p>
          {inspection ? (
            <p>
              From inspection{' '}
              <Link href={'/sanitation/inspections/' + inspection.id} className='text-primary hover:underline'>
                {inspection.inspection_number}: {inspection.title}
              </Link>
            </p>
          ) : null}
          {dust ? (
            <p>
              From dust measurement {dust.measurement_number}: {formatInches(dust.depth_in)} against a {formatInches(dust.threshold_in)} action level
              {dust.surface ? ` (${dust.surface})` : ''}.
            </p>
          ) : null}
          <PhotoStrip photos={[...(finding.photos || []), ...inspectionPhotos, ...(dust?.photos || [])]} />
          {capa ? (
            <p data-finding-capa>
              Corrective action{' '}
              <Link href={'/corrective-actions/' + capa.id} className='text-primary hover:underline'>
                {capa.action_number}
              </Link>{' '}
              · {capa.status}
              {capa.due_at ? ` · due ${formatDateTime(capa.due_at, timeZone)}` : ''}
            </p>
          ) : findingNeedsCapa(finding.severity) ? (
            <p className='text-destructive'>No corrective action yet.</p>
          ) : null}
          {finding.status === 'closed' ? (
            <p data-close-note>
              Closed {formatDateTime(finding.closed_at, timeZone)}
              {finding.closed_by ? ` by ${names.get(finding.closed_by)}` : ''}: {finding.close_note}
            </p>
          ) : null}
        </CardContent>
      </Card>
      {activity.length ? (
        <Card>
          <CardHeader>
            <CardTitle className='text-lg'>Activity</CardTitle>
          </CardHeader>
          <CardContent className='flex flex-col gap-1 text-sm'>
            {activity.map(row => (
              <div key={row.id}>
                <span className='text-textSecondary'>{formatDateTime(row.created_at, timeZone)}</span> · {row.message}
                {row.actor_user_id ? <span className='text-textSecondary'> · {names.get(row.actor_user_id)}</span> : null}
              </div>
            ))}
          </CardContent>
        </Card>
      ) : null}
    </div>
  )
}

export default FindingPage
