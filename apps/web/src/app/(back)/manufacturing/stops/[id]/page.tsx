import type { Metadata } from 'next'
import Link from 'next/link'
import { notFound } from 'next/navigation'
import { Card, CardContent, CardHeader, CardTitle } from '@repo/ui/components/ui/card'

import { Detail } from '@/components/permits/PermitDetails'
import { formatWhen } from '@/components/permits/format'
import { AddStopPhotos, LinkIncidentForm, OpenCapaButton, ResumeStopButton, ReviewStopButton } from '@/components/manufacturing/MfgActionButtons'
import { LineStatusBadge, MfgTabs, StopStatusBadge } from '@/components/manufacturing/MfgBadges'
import { appPath } from '@/lib/appPath'
import { rightsAt } from '@/lib/forgeManufacturingAccess'
import { formatDate, REPORTED_VIA_LABELS, ROOT_CAUSE_LABELS, STOP_CATEGORY_LABELS, stopReviewDue, todayIn } from '@/lib/forgeManufacturingRules'
import type { RootCause, StopCategory } from '@/lib/forgeManufacturingRules'
import { capaSummaries, companyIncidents, companyPersonnel, companyTimeZone, incidentSummaries, lineMachines, loadLine, loadMfgSettings, loadStop, mfgPage, userNameMap } from '@/lib/forgeManufacturingServer'

export const metadata: Metadata = { title: 'Safety stop' }

/**
 * Port slice 25: one safety stop: what happened, who stopped the line and from where, the restart (a stop that holds
 * the line only by a manager), the review with its root cause (an injury needs its incident linked first), a
 * corrective action and photos.
 */
const StopPage = async ({ params }: { params: Promise<{ id: string }> }) => {
  const { id } = await params
  const page = await mfgPage()
  const { organizationId } = page
  const stop = await loadStop(organizationId, id)

  if (!stop) notFound()
  const line = await loadLine(organizationId, stop.line_id)

  if (!line) notFound()
  const here = rightsAt(page.rights, line.location_id)

  if (!here.view) notFound()

  const [machines, settings, timeZone, names, capas, incidents, choices, people] = await Promise.all([
    lineMachines(organizationId, [line.id]),
    loadMfgSettings(organizationId),
    companyTimeZone(organizationId),
    userNameMap([stop.stopped_by_user_id, stop.resumed_by, stop.reviewed_by]),
    capaSummaries(organizationId, [stop.capa_id]),
    incidentSummaries(organizationId, [stop.incident_id]),
    here.manage && !stop.incident_id ? companyIncidents(organizationId, line.location_id) : Promise.resolve([]),
    here.manage ? companyPersonnel(organizationId) : Promise.resolve([])
  ])

  const today = todayIn(timeZone)
  const machine = machines.find(item => item.asset_id === stop.asset_id)
  const capa = stop.capa_id ? capas.get(stop.capa_id) : null
  const incident = stop.incident_id ? incidents.get(stop.incident_id) : null
  const reviewDue = stopReviewDue(stop, settings)
  const canResume = stop.status === 'open' && (stop.holds_line ? here.manage : here.operate)

  return (
    <div className='flex flex-col gap-6'>
      <MfgTabs active='lines' canManage={page.canSettings} />
      <div>
        <p className='text-textSecondary text-sm'>
          <Link href={'/manufacturing/lines/' + line.id} className='hover:underline'>
            {line.line_number} {line.name}
          </Link>{' '}
          / {stop.stop_number}
        </p>
        <h1 className='text-textPrimary mt-1 flex flex-wrap items-center gap-3 text-3xl font-bold' data-stop-heading={stop.stop_number}>
          Safety stop {stop.stop_number} <StopStatusBadge status={stop.status} holds={stop.holds_line} />
        </h1>
        <p className='text-textSecondary mt-1 flex flex-wrap items-center gap-2'>
          {STOP_CATEGORY_LABELS[stop.category as StopCategory] || stop.category} · {formatWhen(stop.occurred_at, timeZone)} · line <LineStatusBadge status={line.status} />
        </p>
      </div>

      {stop.status === 'open' && stop.holds_line ? (
        <p className='border-error text-error rounded-md border p-3 text-sm font-medium' data-stop-holding>
          The line is on safety hold until a manager releases it.
        </p>
      ) : null}

      <Card>
        <CardContent className='pt-6'>
          <dl className='grid gap-4 sm:grid-cols-2 lg:grid-cols-3'>
            <Detail label='What happened'>{stop.description}</Detail>
            <Detail label='Injury'>{stop.injury ? 'Yes' : 'No'}</Detail>
            <Detail label='Held the line'>{stop.holds_line ? 'Yes' : 'No'}</Detail>
            <Detail label='Machine'>{machine?.asset ? `${machine.asset.asset_number} ${machine.asset.name}` : stop.asset_id ? 'Machine' : ''}</Detail>
            <Detail label='Station'>{stop.station}</Detail>
            <Detail label='Stopped by'>
              {stop.stopped_by_name || (stop.stopped_by_user_id ? names.get(stop.stopped_by_user_id) : '')}
              {' · '}
              {REPORTED_VIA_LABELS[stop.reported_via] || stop.reported_via}
            </Detail>
          </dl>
        </CardContent>
      </Card>

      <Card data-stop-section='restart'>
        <CardHeader>
          <CardTitle className='text-lg'>Restart</CardTitle>
        </CardHeader>
        <CardContent className='flex flex-col gap-3 text-sm'>
          {stop.resumed_at ? (
            <dl className='grid gap-4 sm:grid-cols-3'>
              <Detail label='Resumed'>{formatWhen(stop.resumed_at, timeZone)}</Detail>
              <Detail label='Released by'>{stop.resumed_by ? names.get(stop.resumed_by) : ''}</Detail>
              <Detail label='Stopped for'>{stop.duration_minutes !== null ? `${stop.duration_minutes} minutes` : ''}</Detail>
              <Detail label='What was done'>{stop.resume_note}</Detail>
            </dl>
          ) : (
            <p className='text-textSecondary'>{stop.holds_line ? 'The line stays stopped until a manager releases it.' : 'The line has not restarted yet.'}</p>
          )}
          {canResume ? (
            <div>
              <ResumeStopButton stopId={stop.id} holds={stop.holds_line} />
            </div>
          ) : stop.status === 'open' && stop.holds_line && here.operate ? (
            <p className='text-textSecondary'>Only a manager can release this stop.</p>
          ) : null}
        </CardContent>
      </Card>

      <Card data-stop-section='review'>
        <CardHeader>
          <CardTitle className='text-lg'>Review</CardTitle>
        </CardHeader>
        <CardContent className='flex flex-col gap-3 text-sm'>
          {stop.status === 'reviewed' ? (
            <dl className='grid gap-4 sm:grid-cols-3'>
              <Detail label='Reviewed'>
                {stop.reviewed_at ? formatWhen(stop.reviewed_at, timeZone) : ''}
                {stop.reviewed_by ? ` by ${names.get(stop.reviewed_by) || ''}` : ''}
              </Detail>
              <Detail label='Root cause'>
                <span data-stop-root-cause={stop.root_cause || ''}>{stop.root_cause ? ROOT_CAUSE_LABELS[stop.root_cause as RootCause] || stop.root_cause : ''}</span>
              </Detail>
              <Detail label='Findings'>{stop.review_note}</Detail>
            </dl>
          ) : (
            <p className={'text-textSecondary' + (stop.status === 'resumed' && reviewDue && reviewDue < today ? ' text-error font-semibold' : '')}>
              {stop.status === 'open' ? 'Reviewed once the line has restarted.' : `Review by ${formatDate(reviewDue)}.`}
            </p>
          )}

          <div className='flex flex-col gap-1' data-stop-incident={incident?.incident_number || ''}>
            <span className='font-medium'>Incident report</span>
            {incident ? (
              <Link href={'/incidents/' + incident.id} className='text-primary hover:underline'>
                {incident.incident_number} {incident.summary || ''}
              </Link>
            ) : here.manage ? (
              <LinkIncidentForm
                stopId={stop.id}
                incidents={choices.map(item => ({
                  id: item.id,
                  label: `${item.incident_number}${item.occurred_at ? ` · ${formatDate(item.occurred_at)}` : ''}${item.summary ? ` · ${item.summary.slice(0, 80)}` : ''}${item.involves_injury ? ' · injury' : ''}`
                }))}
              />
            ) : (
              <span className='text-textSecondary'>{stop.injury ? 'Not linked yet.' : 'None'}</span>
            )}
          </div>

          {stop.status === 'resumed' && here.manage ? (
            <div>
              <ReviewStopButton stopId={stop.id} needsIncident={stop.injury && !stop.incident_id} />
            </div>
          ) : null}
        </CardContent>
      </Card>

      <Card data-stop-section='capa'>
        <CardHeader>
          <CardTitle className='text-lg'>Corrective action</CardTitle>
        </CardHeader>
        <CardContent className='text-sm'>
          {capa ? (
            <Link href={'/corrective-actions/' + capa.id} className='text-primary hover:underline' data-stop-capa={capa.action_number}>
              {capa.action_number} {capa.title} ({capa.status.replace(/_/g, ' ')})
            </Link>
          ) : here.manage ? (
            <OpenCapaButton
              kind='safety_stop'
              subjectId={stop.id}
              defaultTitle={`Fix the cause of safety stop ${stop.stop_number} on ${line.line_number}`}
              defaultSeverity={stop.injury ? 'high' : 'moderate'}
              people={people}
              today={today}
            />
          ) : (
            <p className='text-textSecondary'>None</p>
          )}
        </CardContent>
      </Card>

      <Card data-stop-section='photos'>
        <CardHeader>
          <CardTitle className='text-lg'>Photos ({stop.photo_paths.length})</CardTitle>
        </CardHeader>
        <CardContent className='flex flex-col gap-3'>
          {stop.photo_paths.length ? (
            <div className='flex flex-wrap gap-3'>
              {stop.photo_paths.map(path => (
                <a key={path} href={appPath(`/manufacturing/lines/${line.id}/photos?path=${encodeURIComponent(path)}`)} target='_blank' rel='noreferrer' className='block'>
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img src={appPath(`/manufacturing/lines/${line.id}/photos?path=${encodeURIComponent(path)}`)} alt='Safety stop photo' className='h-32 w-32 rounded-md border object-cover' />
                </a>
              ))}
            </div>
          ) : (
            <p className='text-textSecondary text-sm'>No photos.</p>
          )}
          {here.report && stop.photo_paths.length < 10 ? <AddStopPhotos stopId={stop.id} uploadUrl={appPath(`/manufacturing/lines/${line.id}/photos`)} count={stop.photo_paths.length} /> : null}
        </CardContent>
      </Card>
    </div>
  )
}

export default StopPage
