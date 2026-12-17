import type { Metadata } from 'next'
import Link from 'next/link'
import { Button } from '@repo/ui/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@repo/ui/components/ui/card'

import {
  AreaStatusBadge,
  ComplianceBadge,
  DustBadge,
  formatDateTime,
  SanitationHeader,
  SanitationTabs,
  SeverityBadge
} from '@/components/sanitation/SanitationBits'
import { companyTimeZone, locationNames, sanitationOverview, startOfCompanyDay } from '@/lib/forgeSanitation'
import { cleaningOverview } from '@/lib/forgeSanitationCleaning'
import { fieldOverview } from '@/lib/forgeSanitationField'
import { formatInches } from '@/lib/forgeSanitationRules'
import { sanitationPage } from '@/lib/forgeSanitationServer'

export const metadata: Metadata = { title: 'Sanitation' }

const Figure = ({ label, value, tone, href }: { label: string; value: string | number; tone?: 'bad' | 'good'; href?: string }) => {
  const body = (
    <Card className='h-full'>
      <CardContent className='flex flex-col gap-1 p-4'>
        <span className='text-textSecondary text-sm'>{label}</span>
        <span className={'text-2xl font-bold ' + (tone === 'bad' ? 'text-destructive' : tone === 'good' ? 'text-success' : '')}>{value}</span>
      </CardContent>
    </Card>
  )

  return href ? (
    <Link href={href} className='block' data-figure={label}>
      {body}
    </Link>
  ) : (
    <div data-figure={label}>{body}</div>
  )
}

/**
 * Port slice 30a: Grain Facilities Sanitation overview (1.0's sanitation dashboard): today's inspections, open critical
 * and major findings, dust over the action level in the last 7 days, the 30-day average score, inspections in progress,
 * each area's status and recurring findings, at the locations the person can see. Slice 30b adds cleaning: overdue
 * tasks, tasks due within a day, tasks awaiting verification or a reclean, and open compressed-air requests. Slice 30c
 * adds open spills and concerns, pest devices due a check, and environmental samples awaiting results or failed.
 */
const SanitationOverviewPage = async () => {
  const page = await sanitationPage()
  const { organizationId, rights, grant } = page

  const [overview, cleaning, field, locations, timeZone] = await Promise.all([
    startOfCompanyDay(organizationId).then(start => sanitationOverview(organizationId, grant, start)),
    cleaningOverview(organizationId, grant),
    fieldOverview(organizationId, grant),
    locationNames(organizationId),
    companyTimeZone(organizationId)
  ])

  const trend = overview.score30 !== null && overview.scorePrior !== null ? Math.round((overview.score30 - overview.scorePrior) * 10) / 10 : null

  return (
    <div className='flex flex-col gap-6'>
      <SanitationHeader title='Sanitation' description='Grain facility housekeeping and sanitation: cleaning, inspections, findings and combustible dust.'>
        {rights.inspect ? (
          <>
            <Button asChild>
              <Link href='/sanitation/inspections/new' data-new-inspection>
                Start inspection
              </Link>
            </Button>
            <Button asChild variant='outline'>
              <Link href='/sanitation/dust/new'>Record dust</Link>
            </Button>
          </>
        ) : null}
      </SanitationHeader>
      <SanitationTabs active='overview' />

      <div className='grid gap-3 sm:grid-cols-2 lg:grid-cols-4' data-cleaning-figures>
        <Figure label='Overdue cleaning' value={cleaning.overdue.length} tone={cleaning.overdue.length ? 'bad' : 'good'} href='/sanitation/tasks?filter=overdue' />
        <Figure label='Cleaning due within a day' value={cleaning.dueToday.length} href='/sanitation/tasks?filter=to_do' />
        <Figure
          label='Awaiting verification'
          value={cleaning.awaitingVerification.length + (cleaning.reclean.length ? ` · ${cleaning.reclean.length} to reclean` : '')}
          tone={cleaning.reclean.length ? 'bad' : undefined}
          href='/sanitation/tasks?filter=awaiting_verification'
        />
        <Figure
          label='Compressed-air requests open'
          value={cleaning.pendingAir.length}
          tone={cleaning.pendingAir.some(row => row.status === 'requested') ? 'bad' : undefined}
          href='/sanitation/air'
        />
      </div>

      <div className='grid gap-3 sm:grid-cols-2 lg:grid-cols-4' data-field-figures>
        <Figure
          label='Open spills'
          value={field.openSpills.length}
          tone={field.openSpills.some(row => row.status === 'reported' || row.status === 'cleanup_in_progress') ? 'bad' : undefined}
          href='/sanitation/spills'
        />
        <Figure label='Open concerns' value={field.openConcerns.length} tone={field.openConcerns.length ? 'bad' : undefined} href='/sanitation/concerns' />
        <Figure label='Pest devices due a check' value={field.devicesDue.length} tone={field.devicesDue.length ? 'bad' : 'good'} href='/sanitation/pests' />
        <Figure
          label='Samples awaiting results'
          value={field.samplesPending.length + (field.samplesFailed30.length ? ` · ${field.samplesFailed30.length} failed in 30 days` : '')}
          tone={field.samplesFailed30.length ? 'bad' : undefined}
          href={field.samplesFailed30.length ? '/sanitation/samples?filter=failed' : '/sanitation/samples'}
        />
      </div>

      <div className='grid gap-3 sm:grid-cols-2 lg:grid-cols-4'>
        <Figure label='Inspections today' value={overview.startedToday} href='/sanitation/inspections' />
        <Figure label='Passed today' value={overview.passedToday} tone={overview.passedToday ? 'good' : undefined} />
        <Figure label='Failed today' value={overview.failedToday} tone={overview.failedToday ? 'bad' : undefined} />
        <Figure label='In progress' value={overview.inProgress.length} href='/sanitation/inspections?status=in_progress' />
        <Figure label='Open critical findings' value={overview.openCritical} tone={overview.openCritical ? 'bad' : 'good'} href='/sanitation/findings?severity=critical' />
        <Figure label='Open major findings' value={overview.openMajor} tone={overview.openMajor ? 'bad' : undefined} href='/sanitation/findings?severity=major' />
        <Figure label='Dust alerts (7 days)' value={overview.dustAlerts.length} tone={overview.dustAlerts.length ? 'bad' : 'good'} href='/sanitation/dust?over=1' />
        <Figure
          label='Average score (30 days)'
          value={overview.score30 === null ? 'None yet' : `${overview.score30}%${trend === null ? '' : ` (${trend >= 0 ? '+' : ''}${trend})`}`}
        />
      </div>

      {overview.dustAlerts.length ? (
        <Card data-dust-alerts>
          <CardHeader>
            <CardTitle className='text-lg'>Dust over the action level</CardTitle>
          </CardHeader>
          <CardContent className='flex flex-col gap-2 text-sm'>
            {overview.dustAlerts.map(row => (
              <div key={row.id} className='flex flex-wrap items-center gap-2'>
                <DustBadge exceeds priority />
                <span className='font-medium'>{row.measurement_number}</span>
                <span>
                  {formatInches(row.depth_in)} at {locations.get(row.location_id)}
                  {row.surface ? `, ${row.surface}` : ''}
                </span>
                <span className='text-textSecondary'>{formatDateTime(row.measured_at, timeZone)}</span>
                {row.finding_id ? (
                  <Link href={'/sanitation/findings/' + row.finding_id} className='text-primary hover:underline'>
                    Finding
                  </Link>
                ) : null}
              </div>
            ))}
          </CardContent>
        </Card>
      ) : null}

      <div className='grid gap-6 lg:grid-cols-2'>
        <Card>
          <CardHeader>
            <CardTitle className='text-lg'>Areas</CardTitle>
          </CardHeader>
          <CardContent className='flex flex-col gap-2 text-sm' data-area-statuses>
            {overview.areaStatuses.length ? (
              overview.areaStatuses
                .sort((a, b) => ['critical', 'major', 'attention', 'good'].indexOf(a.status) - ['critical', 'major', 'attention', 'good'].indexOf(b.status))
                .map(({ area, status, open, last }) => (
                  <div key={area.id} className='flex flex-wrap items-center justify-between gap-2 border-b pb-2 last:border-0' data-area-status-row={area.name}>
                    <span>
                      <span className='font-medium'>{area.name}</span>
                      <span className='text-textSecondary'> · {locations.get(area.location_id)}</span>
                      {area.is_priority ? <span className='text-textSecondary'> · priority</span> : null}
                    </span>
                    <span className='flex items-center gap-2'>
                      {open ? <span className='text-textSecondary'>{open} open</span> : null}
                      {last ? <span className='text-textSecondary'>last {last.score_percent}%</span> : <span className='text-textSecondary'>not inspected</span>}
                      <AreaStatusBadge status={status} />
                    </span>
                  </div>
                ))
            ) : (
              <p className='text-textSecondary'>
                No areas yet. <Link href='/sanitation/areas' className='text-primary hover:underline'>Set up zones and areas</Link> to inspect them.
              </p>
            )}
          </CardContent>
        </Card>

        <div className='flex flex-col gap-6'>
          <Card>
            <CardHeader>
              <CardTitle className='text-lg'>In progress</CardTitle>
            </CardHeader>
            <CardContent className='flex flex-col gap-2 text-sm'>
              {overview.inProgress.length ? (
                overview.inProgress.slice(0, 10).map(row => (
                  <Link key={row.id} href={'/sanitation/inspections/' + row.id} className='hover:underline'>
                    {row.inspection_number}: {row.title} <span className='text-textSecondary'>· started {formatDateTime(row.started_at, timeZone)}</span>
                  </Link>
                ))
              ) : (
                <p className='text-textSecondary'>Nothing in progress.</p>
              )}
            </CardContent>
          </Card>
          <Card>
            <CardHeader>
              <CardTitle className='text-lg'>Recently completed</CardTitle>
            </CardHeader>
            <CardContent className='flex flex-col gap-2 text-sm'>
              {overview.recent.length ? (
                overview.recent.map(row => (
                  <Link key={row.id} href={'/sanitation/inspections/' + row.id} className='flex flex-wrap items-center gap-2 hover:underline'>
                    <span>
                      {row.inspection_number}: {row.title}
                    </span>
                    <span className='font-medium'>{row.score_percent}%</span>
                    <ComplianceBadge status={row.compliance_status} />
                  </Link>
                ))
              ) : (
                <p className='text-textSecondary'>No inspections completed yet.</p>
              )}
            </CardContent>
          </Card>
          {overview.recurring.length ? (
            <Card>
              <CardHeader>
                <CardTitle className='text-lg'>Recurring findings</CardTitle>
              </CardHeader>
              <CardContent className='flex flex-col gap-2 text-sm'>
                {overview.recurring.map(finding => (
                  <Link key={finding.id} href={'/sanitation/findings/' + finding.id} className='flex flex-wrap items-center gap-2 hover:underline'>
                    <SeverityBadge severity={finding.severity} />
                    <span>{finding.title}</span>
                    <span className='text-textSecondary'>{finding.recurrence_count}× in 90 days</span>
                  </Link>
                ))}
              </CardContent>
            </Card>
          ) : null}
        </div>
      </div>
    </div>
  )
}

export default SanitationOverviewPage
