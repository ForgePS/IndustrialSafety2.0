import type { Metadata } from 'next'
import Link from 'next/link'
import { TbBuildingFactory2 } from 'react-icons/tb'
import { Card, CardContent, CardHeader, CardTitle } from '@repo/ui/components/ui/card'

import LegacyRecordsLink from '@/components/legacy/LegacyRecordsLink'
import { DueBadge, LineStatusBadge, MfgTabs, RiskBadge, StopStatusBadge } from '@/components/manufacturing/MfgBadges'
import {
  countBy,
  daysSinceInjury,
  dueState,
  formatDate,
  HAZARD_CATEGORY_LABELS,
  lastMonths,
  monthLabel,
  RISK_BAND_LABELS,
  riskBand,
  ROOT_CAUSE_LABELS,
  startupMissing,
  startupPassRate,
  STOP_CATEGORY_LABELS,
  stopReviewDue,
  stopsByMonth,
  todayIn,
  weakControlsOnly
} from '@/lib/forgeManufacturingRules'
import { appPath } from '@/lib/appPath'
import type { HazardCategory, RiskBand, RootCause, StopCategory } from '@/lib/forgeManufacturingRules'
import { companyTimeZone, listHazards, listLines, listStartupChecks, listStops, loadMfgSettings, locationNames, mfgPage, mfgTemplate, openMfgCapas } from '@/lib/forgeManufacturingServer'

export const metadata: Metadata = { title: 'Manufacturing Safety' }

const MAX = 15
const STOPS_CSV = '/manufacturing/stops/export'
const BANDS: RiskBand[] = ['critical', 'high', 'medium', 'low']

const Section = ({ title, empty, children, count, name }: { title: string; empty: string; children: React.ReactNode; count: number; name: string }) => (
  <Card data-overview-section={name}>
    <CardHeader>
      <CardTitle className='text-lg'>
        {title} <span className='text-textSecondary text-sm font-normal'>({count})</span>
      </CardTitle>
    </CardHeader>
    <CardContent>{count ? <ul className='flex flex-col gap-2 text-sm'>{children}</ul> : <p className='text-textSecondary text-sm'>{empty}</p>}</CardContent>
  </Card>
)

const CountTable = ({ rows, labels, name, empty }: { rows: { name: string; count: number }[]; labels: Record<string, string>; name: string; empty: string }) =>
  rows.length ? (
    <table className='w-full text-sm' data-trend-table={name}>
      <tbody>
        {rows.map(row => (
          <tr key={row.name} className='border-t first:border-t-0' data-trend-row={row.name}>
            <td className='py-1 pr-2'>{labels[row.name] || row.name.replace(/_/g, ' ')}</td>
            <td className='py-1 text-right font-medium'>{row.count}</td>
          </tr>
        ))}
      </tbody>
    </table>
  ) : (
    <p className='text-textSecondary text-sm'>{empty}</p>
  )

/**
 * Port slice 25: manufacturing safety at a glance: line status and holds, stops still to resume or review, hazards by
 * risk band (high and critical ones controlled only by procedures or PPE flagged), hazard reviews due, lines without
 * today's startup check, and the trends: stops by month, startup pass rate, stops by category and root cause, and days
 * since the last injury on each line.
 */
const MfgOverviewPage = async () => {
  const page = await mfgPage()
  const { organizationId, grant } = page

  const [timeZone, settings, locations, lines, capas, template] = await Promise.all([
    companyTimeZone(organizationId),
    loadMfgSettings(organizationId),
    locationNames(organizationId),
    listLines({ organizationId, grant }),
    openMfgCapas(organizationId, grant),
    mfgTemplate(organizationId)
  ])

  const today = todayIn(timeZone)
  const months = lastMonths(today, 12)
  const lineIds = lines.map(line => line.id)

  const [hazards, openStops, recentStops, checks] = await Promise.all([
    listHazards({ organizationId, lineIds }),
    listStops({ organizationId, lineIds, notReviewed: true }),
    listStops({ organizationId, lineIds, since: months[0] + '-01' }),
    listStartupChecks({ organizationId, lineIds, since: months[0] + '-01' })
  ])

  const lineById = new Map(lines.map(line => [line.id, line]))
  const held = lines.filter(line => line.status === 'safety_hold')
  const missing = lines.filter(line => startupMissing(line, today, settings))
  const banded = hazards.map(hazard => ({ hazard, band: riskBand(hazard.severity, hazard.likelihood) }))
  const weak = banded.filter(item => weakControlsOnly(item.hazard.controls, item.band))
  const reviews = hazards.map(hazard => ({ hazard, state: dueState(hazard.review_due_on, today, settings.reminder_days) })).filter(item => item.state !== 'ok')

  reviews.sort((a, b) => (a.state === b.state ? String(a.hazard.review_due_on).localeCompare(String(b.hazard.review_due_on)) : a.state === 'overdue' ? -1 : 1))
  const stopTrend = stopsByMonth(recentStops, months)
  const passTrend = startupPassRate(checks, months)
  const peak = Math.max(1, ...stopTrend.map(row => row.total))
  const byCategory = countBy(recentStops, stop => stop.category)

  const byCause = countBy(
    recentStops.filter(stop => stop.root_cause),
    stop => stop.root_cause as string
  )

  const lineLink = (lineId: string) => {
    const line = lineById.get(lineId)

    return line ? (
      <Link href={'/manufacturing/lines/' + line.id} className='text-primary font-medium hover:underline'>
        {line.line_number} {line.name}
      </Link>
    ) : (
      'Line'
    )
  }

  const counts = [
    { key: 'held', label: 'Lines on safety hold', value: held.length, href: '/manufacturing/lines?status=safety_hold' },
    { key: 'stops', label: 'Stops not yet reviewed', value: openStops.length, extra: `${openStops.filter(stop => stop.status === 'open').length} still stopped`, href: '#stops' },
    { key: 'reviews', label: 'Hazard reviews overdue', value: reviews.filter(item => item.state === 'overdue').length, extra: `${reviews.filter(item => item.state === 'due_soon').length} due soon`, href: '#hazards' },
    { key: 'startup', label: "No startup check today", value: missing.length, href: '/manufacturing/lines?startup=missing' },
    { key: 'weak', label: 'High risks with only procedures or PPE', value: weak.length, href: '#weak' }
  ]

  return (
    <div className='flex flex-col gap-6'>
      <div>
        <h1 className='text-textPrimary flex items-center gap-3 text-3xl font-bold'>
          <TbBuildingFactory2 />
          Manufacturing Safety
        </h1>
        <p className='text-textSecondary mt-2'>
          Production lines, their hazards and controls, pre-shift startup checks, safety stops and changeovers (OSHA 1910.212, 1910.147, 1910.95, 1910.132; NIOSH lifting equation).
        </p>
      </div>
      <MfgTabs active='overview' canManage={page.canSettings} />
      <LegacyRecordsLink module='manufacturing' organizationId={organizationId} grant={page.grant} />

      <div className='grid gap-4 sm:grid-cols-2 lg:grid-cols-5' data-overview-counts>
        {counts.map(item => (
          <Link key={item.key} href={item.href} className='hover:border-primary rounded-md border p-4' data-overview-count={item.key}>
            <p className='text-sm font-semibold'>{item.label}</p>
            <p className={'text-2xl font-bold' + (item.value ? ' text-error' : '')} data-count-value>
              {item.value}
            </p>
            {item.extra ? <p className='text-textSecondary text-xs'>{item.extra}</p> : null}
          </Link>
        ))}
      </div>

      <Section title='Production lines' empty='No production lines yet.' count={lines.length} name='lines'>
        {lines.slice(0, 50).map(line => {
          const days = daysSinceInjury(
            recentStops.filter(stop => stop.line_id === line.id),
            today
          )

          return (
            <li key={line.id} className='flex flex-wrap items-baseline justify-between gap-2' data-overview-line={line.line_number}>
              <span className='flex flex-wrap items-center gap-2'>
                <LineStatusBadge status={line.status} />
                {lineLink(line.id)}
                <span className='text-textSecondary'>· {locations.get(line.location_id) || ''}</span>
                {line.status === 'safety_hold' && line.hold_reason ? (
                  <span className='text-error' data-hold-reason>
                    {line.hold_reason}
                  </span>
                ) : null}
              </span>
              <span className='text-textSecondary text-xs' data-days-since-injury={days ?? 'none'}>
                {startupMissing(line, today, settings) ? <span className='text-warning mr-2 font-semibold'>No startup check today</span> : null}
                {days === null ? 'No injury stop in 12 months' : `${days} day${days === 1 ? '' : 's'} since the last injury`}
              </span>
            </li>
          )
        })}
      </Section>

      <div id='stops'>
        <Section title='Stops not yet reviewed' empty='Every safety stop has been reviewed.' count={openStops.length} name='stops'>
          {openStops.slice(0, MAX).map(stop => {
            const due = stopReviewDue(stop, settings)

            return (
              <li key={stop.id} className='flex flex-wrap items-baseline justify-between gap-2' data-overview-stop={stop.stop_number}>
                <span className='flex flex-wrap items-center gap-2'>
                  <StopStatusBadge status={stop.status} holds={stop.holds_line} />
                  <Link href={'/manufacturing/stops/' + stop.id} className='text-primary font-medium hover:underline'>
                    {stop.stop_number}
                  </Link>
                  {lineLink(stop.line_id)}
                  <span className='text-textSecondary'>{STOP_CATEGORY_LABELS[stop.category as StopCategory] || stop.category}</span>
                </span>
                <span className={'text-xs ' + (stop.status === 'resumed' && due && due < today ? 'text-error font-semibold' : 'text-textSecondary')}>
                  {stop.status === 'open' ? `Stopped ${formatDate(stop.occurred_at)}` : `Review by ${formatDate(due)}`}
                </span>
              </li>
            )
          })}
        </Section>
      </div>

      <div className='grid gap-6 lg:grid-cols-2'>
        <Card data-overview-section='bands'>
          <CardHeader>
            <CardTitle className='text-lg'>Open hazards by risk</CardTitle>
          </CardHeader>
          <CardContent>
            <table className='w-full text-sm' data-hazard-bands>
              <tbody>
                {BANDS.map(band => (
                  <tr key={band} className='border-t first:border-t-0' data-band-row={band}>
                    <td className='py-1 pr-2'>
                      <RiskBadge band={band} label={RISK_BAND_LABELS[band]} />
                    </td>
                    <td className='py-1 text-right font-medium' data-band-count>
                      {banded.filter(item => item.band === band).length}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </CardContent>
        </Card>

        <div id='weak'>
          <Section title='High risks controlled only by procedures or PPE' empty='Every high or critical hazard has an engineering control or better.' count={weak.length} name='weak'>
            {weak.slice(0, MAX).map(({ hazard, band }) => (
              <li key={hazard.id} className='flex flex-wrap items-baseline justify-between gap-2' data-overview-weak={hazard.hazard_number}>
                <span className='flex flex-wrap items-center gap-2'>
                  <RiskBadge band={band} />
                  <Link href={`/manufacturing/lines/${hazard.line_id}#hazard-${hazard.id}`} className='text-primary font-medium hover:underline'>
                    {hazard.hazard_number}
                  </Link>
                  <span className='text-textSecondary'>{HAZARD_CATEGORY_LABELS[hazard.category as HazardCategory] || hazard.category}</span>
                </span>
                <span className='text-textSecondary text-xs'>{lineById.get(hazard.line_id)?.name}</span>
              </li>
            ))}
          </Section>
        </div>
      </div>

      <div id='hazards'>
        <Section title='Hazard reviews overdue or due soon' empty='Every hazard review is current.' count={reviews.length} name='reviews'>
          {reviews.slice(0, MAX).map(({ hazard, state }) => (
            <li key={hazard.id} className='flex flex-wrap items-baseline justify-between gap-2' data-overview-review={hazard.hazard_number}>
              <span>
                <Link href={`/manufacturing/lines/${hazard.line_id}#hazard-${hazard.id}`} className='text-primary font-medium hover:underline'>
                  {hazard.hazard_number}
                </Link>{' '}
                <span className='text-textSecondary'>
                  {HAZARD_CATEGORY_LABELS[hazard.category as HazardCategory] || hazard.category} · {lineById.get(hazard.line_id)?.name}
                </span>
              </span>
              <DueBadge state={state} dueOn={hazard.review_due_on} label='Review' />
            </li>
          ))}
        </Section>
      </div>

      <Card data-overview-section='trend'>
        <CardHeader>
          <CardTitle className='flex flex-wrap items-baseline justify-between gap-2 text-lg'>
            Safety stops and startup checks, last 12 months
            <a href={appPath(STOPS_CSV)} download className='text-primary text-sm font-normal hover:underline' data-stops-export>
              Download stops (CSV)
            </a>
          </CardTitle>
        </CardHeader>
        <CardContent className='overflow-x-auto'>
          <table className='w-full text-sm' data-stop-trend>
            <thead>
              <tr className='text-textSecondary text-left text-xs'>
                <th className='py-1 pr-2 font-medium'>Month</th>
                <th className='py-1 pr-2 font-medium'>Injuries</th>
                <th className='py-1 pr-2 font-medium'>Line held</th>
                <th className='py-1 pr-2 font-medium'>Other stops</th>
                <th className='py-1 pr-2 font-medium'>Startup checks</th>
                <th className='py-1 pr-2 font-medium'>Passed</th>
                <th className='w-1/3 py-1 font-medium'>
                  <span className='sr-only'>Bar</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {stopTrend.map((row, index) => (
                <tr key={row.month} className='border-t' data-trend-month={row.month} data-trend-stops={row.total}>
                  <td className='py-1 pr-2'>{monthLabel(row.month)}</td>
                  <td className='py-1 pr-2'>{row.injuries}</td>
                  <td className='py-1 pr-2'>{row.holds}</td>
                  <td className='py-1 pr-2'>{row.other}</td>
                  <td className='py-1 pr-2'>{passTrend[index].checks}</td>
                  <td className='py-1 pr-2' data-pass-rate={passTrend[index].passRate ?? ''}>
                    {passTrend[index].passRate === null ? '' : `${passTrend[index].passRate}%`}
                  </td>
                  <td className='py-1'>
                    <div className='flex h-3 w-full overflow-hidden rounded' aria-hidden>
                      <div className='bg-destructive' style={{ width: `${(row.injuries / peak) * 100}%` }} />
                      <div className='bg-amber-500' style={{ width: `${(row.holds / peak) * 100}%` }} />
                      <div className='bg-slate-400' style={{ width: `${(row.other / peak) * 100}%` }} />
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </CardContent>
      </Card>

      <div className='grid gap-6 lg:grid-cols-2'>
        <Card data-overview-section='categories'>
          <CardHeader>
            <CardTitle className='text-lg'>Stops by reason, last 12 months</CardTitle>
          </CardHeader>
          <CardContent>
            <CountTable rows={byCategory} labels={STOP_CATEGORY_LABELS} name='category' empty='No safety stops in the last 12 months.' />
          </CardContent>
        </Card>
        <Card data-overview-section='causes'>
          <CardHeader>
            <CardTitle className='text-lg'>Stops by root cause, last 12 months</CardTitle>
          </CardHeader>
          <CardContent>
            <CountTable rows={byCause} labels={ROOT_CAUSE_LABELS as Record<RootCause, string>} name='root_cause' empty='No reviewed stops in the last 12 months.' />
          </CardContent>
        </Card>
      </div>

      <Section title='Open corrective actions' empty='No open corrective actions from stops, hazards or startup checks.' count={capas.length} name='capas'>
        {capas.slice(0, MAX).map(capa => (
          <li key={capa.id} className='flex flex-wrap items-baseline justify-between gap-2' data-overview-capa={capa.action_number}>
            <Link href={'/corrective-actions/' + capa.id} className='text-primary font-medium hover:underline'>
              {capa.action_number} {capa.title}
            </Link>
            <span className='text-textSecondary text-xs'>
              {capa.source_type === 'mfg_safety_stop' ? 'Safety stop' : capa.source_type === 'mfg_hazard' ? 'Line hazard' : 'Startup check'} · {capa.status.replace(/_/g, ' ')}
              {capa.due_at ? ` · due ${formatDate(capa.due_at)}` : ''}
            </span>
          </li>
        ))}
      </Section>

      <Card data-overview-section='templates'>
        <CardHeader>
          <CardTitle className='text-lg'>Line walkthrough in Inspections</CardTitle>
        </CardHeader>
        <CardContent className='flex flex-col gap-2 text-sm'>
          {template ? (
            <p data-mfg-template={template.template_key}>
              {template.name}
              {template.is_active ? '' : ' (inactive)'}
            </p>
          ) : (
            <p className='text-textSecondary'>Not added yet. A company-wide manager can add it from Settings.</p>
          )}
          <p className='flex flex-wrap gap-4'>
            <Link href='/inspections/create' className='text-primary hover:underline'>
              Start a walkthrough
            </Link>
            <Link href='/inspections/templates' className='text-primary hover:underline'>
              Inspection templates
            </Link>
          </p>
        </CardContent>
      </Card>
    </div>
  )
}

export default MfgOverviewPage
