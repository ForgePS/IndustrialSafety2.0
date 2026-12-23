import type { Metadata } from 'next'
import Link from 'next/link'
import { TbChartHistogram, TbDownload, TbReportAnalytics, TbSparkles } from 'react-icons/tb'
import { Button } from '@repo/ui/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@repo/ui/components/ui/card'
import { cn } from '@repo/ui/lib/utils'

import BodyMapCard from '@/components/dashboard/BodyMapCard'
import { BarList, GRADE_TONE, MonthBars, ScoreTable, StatTile } from '@/components/analytics/AnalyticsParts'
import PrintButton from '@/components/analytics/PrintButton'
import { appPath } from '@/lib/appPath'
import { canAnalytics, loadHotspots, loadOverview } from '@/lib/forgeAnalytics'
import { ANALYTICS_PERIODS, ANALYTICS_TABS, parseTab, type AnalyticsTab } from '@/lib/forgeAnalyticsRules'
import { requireTenantPermission } from '@/lib/forgeTenantAuth'

export const metadata: Metadata = { title: 'Analytics' }

const INSIGHT_TONE = {
  danger: 'border-l-destructive',
  warning: 'border-l-warning',
  success: 'border-l-success',
  info: 'border-l-primary'
} as const

/**
 * Port slice 27: the Safety Intelligence Center (1.0 /modules/analytics). Period and location come from the URL, so
 * every view, tab and drill-down can be linked to and printed. Each number counts only what the viewer can see.
 */
const AnalyticsPage = async ({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) => {
  const context = await requireTenantPermission('analytics.view')
  const raw = await searchParams
  const organizationId = context.activeOrganization.id
  const tab = parseTab(Array.isArray(raw.tab) ? raw.tab[0] : raw.tab)
  const { period, location, locations, overview } = await loadOverview({ organizationId, userId: context.user.id, access: context.access, raw })
  const hotspots = tab === 'hotspots' ? await loadHotspots(organizationId, context.user.id, context.access) : null

  const link = (changes: { period?: string; tab?: AnalyticsTab }) => {
    const query = new URLSearchParams({ period: changes.period || period, tab: changes.tab || tab })

    if (location) query.set('location', location.id)

    return '/analytics?' + query.toString()
  }

  const exportLink = (format: 'csv' | 'xlsx') => {
    const query = new URLSearchParams({ format, period })

    if (location) query.set('location', location.id)

    return '/analytics/export?' + query.toString()
  }

  const noModules = !overview.kpis.length && !overview.activity.length

  return (
    <div className='flex flex-col gap-6' data-testid='analytics-page'>
      <div className='flex flex-wrap items-start justify-between gap-4'>
        <div>
          <h1 className='text-textPrimary flex items-center gap-3 text-3xl font-bold'>
            <TbChartHistogram />
            Safety Intelligence Center
          </h1>
          <p className='text-textSecondary mt-2'>
            {ANALYTICS_PERIODS[period].label}, {overview.from} to {overview.to}, {location ? location.name : 'all locations you can see'}. Each number counts only the records you can open in that module.
          </p>
        </div>
        <div className='flex flex-wrap gap-2 print:hidden'>
          <Button asChild size='sm'>
            <Link href='/analytics/performance'>
              <TbReportAnalytics />
              Performance Report
            </Link>
          </Button>
          {canAnalytics(context.access, 'forge_ai.view_analytics') ? (
            <Button asChild size='sm' variant='outline'>
              <Link href='/ai/analytics' data-testid='analytics-ai-link'>
                <TbSparkles />
                AI summary
              </Link>
            </Button>
          ) : null}
          <Button asChild size='sm' variant='outline'>
            <a href={appPath(exportLink('xlsx'))} data-testid='analytics-export-xlsx'>
              <TbDownload />
              Excel
            </a>
          </Button>
          <Button asChild size='sm' variant='outline'>
            <a href={appPath(exportLink('csv'))} data-testid='analytics-export-csv'>
              <TbDownload />
              CSV
            </a>
          </Button>
          <PrintButton />
        </div>
      </div>

      <form method='get' action={appPath('/analytics')} className='flex flex-wrap items-end gap-3 print:hidden' data-testid='analytics-filters'>
        <input type='hidden' name='period' value={period} />
        <input type='hidden' name='tab' value={tab} />
        <label className='flex flex-col gap-1 text-sm'>
          <span className='text-textSecondary'>Location</span>
          <select name='location' defaultValue={location?.id || ''} className='bg-background rounded-md border px-3 py-2 text-sm' aria-label='Location'>
            <option value=''>All locations</option>
            {locations.map(item => (
              <option key={item.id} value={item.id}>
                {item.name}
              </option>
            ))}
          </select>
        </label>
        <Button type='submit' size='sm' variant='outline'>
          Show
        </Button>
      </form>

      <nav aria-label='Period' className='grid gap-4 md:grid-cols-3'>
        {overview.cards.map(card => (
          <Link
            key={card.period}
            href={link({ period: card.period })}
            aria-current={card.period === period ? 'true' : undefined}
            className={cn('rounded-lg border p-4 transition-colors', card.period === period ? 'border-primary bg-primary/5' : 'hover:border-primary')}
            data-period-card={card.period}
          >
            <div className='text-textSecondary text-sm'>{card.label}</div>
            <div className='mt-1 flex items-end gap-2'>
              <span className='text-textPrimary text-4xl font-bold tabular-nums'>{card.score}</span>
              <span className={cn('pb-1 text-xl font-bold', GRADE_TONE[card.grade])}>{card.grade}</span>
            </div>
            <dl className='text-textSecondary mt-2 grid grid-cols-2 gap-x-3 text-xs'>
              {card.incidents !== null ? (
                <>
                  <dt>Incidents</dt>
                  <dd className='text-right tabular-nums'>{card.incidents}</dd>
                </>
              ) : null}
              {card.inspections !== null ? (
                <>
                  <dt>Inspections</dt>
                  <dd className='text-right tabular-nums'>{card.inspections}</dd>
                </>
              ) : null}
              {card.observations !== null ? (
                <>
                  <dt>Observations</dt>
                  <dd className='text-right tabular-nums'>{card.observations}</dd>
                </>
              ) : null}
              <dt>All activity</dt>
              <dd className='text-right tabular-nums'>{card.activity}</dd>
            </dl>
          </Link>
        ))}
      </nav>

      <nav aria-label='Analytics views' className='flex flex-wrap gap-1 border-b print:hidden'>
        {ANALYTICS_TABS.map(item => (
          <Link
            key={item.key}
            href={link({ tab: item.key })}
            aria-current={item.key === tab ? 'page' : undefined}
            className={cn('-mb-px border-b-2 px-3 py-2 text-sm', item.key === tab ? 'border-primary text-primary font-medium' : 'text-textSecondary hover:text-textPrimary border-transparent')}
            data-tab={item.key}
          >
            {item.label}
          </Link>
        ))}
      </nav>

      {noModules ? (
        <Card>
          <CardContent className='text-textSecondary p-6 text-center text-sm'>You don&apos;t have access to any of the modules Analytics counts.</CardContent>
        </Card>
      ) : null}

      {tab === 'overview' ? (
        <div className='flex flex-col gap-6' data-testid='analytics-overview'>
          <div className='grid gap-4 lg:grid-cols-3'>
            <Card className='break-inside-avoid'>
              <CardHeader className='pb-2'>
                <CardTitle className='text-base'>Safety score</CardTitle>
                <CardDescription>{ANALYTICS_PERIODS[period].label}</CardDescription>
              </CardHeader>
              <CardContent>
                <div className='flex items-end gap-3'>
                  <span className='text-textPrimary text-5xl font-bold tabular-nums' data-testid='analytics-score'>
                    {overview.score}
                  </span>
                  <span className={cn('pb-1 text-2xl font-bold', GRADE_TONE[overview.grade])} data-testid='analytics-grade'>
                    {overview.grade}
                  </span>
                </div>
                <p className='text-textSecondary mt-3 text-xs'>Starts at 100, loses points for open incidents, and gains for closed incidents, inspections and training in the period. A 90, B 80, C 70, D 60.</p>
              </CardContent>
            </Card>
            <Card className='break-inside-avoid lg:col-span-2'>
              <CardHeader className='pb-2'>
                <CardTitle className='text-base'>Key insights</CardTitle>
              </CardHeader>
              <CardContent>
                <ul className='flex flex-col gap-2' data-testid='analytics-insights'>
                  {overview.insights.map(item => (
                    <li key={item.text} className={cn('border-l-4 pl-3 text-sm', INSIGHT_TONE[item.tone])}>
                      {item.href ? (
                        <Link href={item.href} className='hover:text-primary'>
                          {item.text}
                        </Link>
                      ) : (
                        item.text
                      )}
                    </li>
                  ))}
                </ul>
              </CardContent>
            </Card>
          </div>
          <div className='grid gap-4 sm:grid-cols-2 xl:grid-cols-4' data-testid='analytics-kpis'>
            {overview.kpis.map(kpi => (
              <StatTile key={kpi.key} label={kpi.label} value={kpi.value} detail={kpi.detail} href={kpi.href} tone={kpi.tone} testId={kpi.key} />
            ))}
          </div>
          <div className='grid gap-4 lg:grid-cols-2'>
            {overview.incidentTrend ? <MonthBars title='Incidents by month' series={overview.incidentTrend} testId='trend-incidents' /> : null}
            {overview.observationTrend ? <MonthBars title='Observations by month' series={overview.observationTrend} testId='trend-observations' /> : null}
          </div>
          {overview.departments ? (
            <ScoreTable
              title='Department scores'
              description="Each department's safety score, less points for unsafe observations and plus a point for each positive one (at most 5). Records are placed by the employee they name."
              rows={overview.departments}
              testId='department-scores'
            />
          ) : null}
        </div>
      ) : null}

      {tab === 'safety' ? (
        <div className='flex flex-col gap-6' data-testid='analytics-safety'>
          <div className='grid gap-4 sm:grid-cols-2 xl:grid-cols-4'>
            {overview.kpis
              .filter(kpi => ['incidents', 'injuries', 'recordables', 'observations'].includes(kpi.key))
              .map(kpi => (
                <StatTile key={kpi.key} label={kpi.label} value={kpi.value} detail={kpi.detail} href={kpi.href} tone={kpi.tone} testId={kpi.key} />
              ))}
          </div>
          <div className='grid gap-4 lg:grid-cols-2'>
            {overview.incidentTrend ? <MonthBars title='Incidents by month' series={overview.incidentTrend} /> : null}
            {overview.injuryTrend ? <MonthBars title='Injuries by month' series={overview.injuryTrend} tone='danger' /> : null}
            {overview.incidentStatuses ? <BarList title='Incidents by status' items={overview.incidentStatuses} testId='incident-statuses' /> : null}
            {overview.observationTypes ? <BarList title='Observations by type' items={overview.observationTypes} /> : null}
          </div>
          {overview.locations ? <ScoreTable title='Location scores' rows={overview.locations} testId='location-scores' /> : null}
        </div>
      ) : null}

      {tab === 'operations' ? (
        <div className='flex flex-col gap-6' data-testid='analytics-operations'>
          <div className='grid gap-4 sm:grid-cols-2 xl:grid-cols-4'>
            {overview.kpis
              .filter(kpi => ['inspections', 'actions', 'training', 'forms', 'jsas'].includes(kpi.key))
              .map(kpi => (
                <StatTile key={kpi.key} label={kpi.label} value={kpi.value} detail={kpi.detail} href={kpi.href} tone={kpi.tone} testId={kpi.key} />
              ))}
            {overview.loto ? <StatTile label='LOTO procedures past review' value={String(overview.loto.reviewOverdue)} detail={`${overview.loto.approved} approved${overview.loto.noReviewDate ? `, ${overview.loto.noReviewDate} with no review date` : ''}`} href='/loto?status=approved' tone={overview.loto.reviewOverdue || overview.loto.noReviewDate ? 'warning' : undefined} testId='loto' /> : null}
          </div>
          <div className='grid gap-4 lg:grid-cols-2'>
            <BarList title='Activity by module' description='Records in the period, in the modules you can see.' items={overview.activity} testId='activity-by-module' />
            {overview.inspectionTrend ? <MonthBars title='Inspections by month' series={overview.inspectionTrend} /> : null}
            {overview.observationStatuses ? <BarList title='Observations by status' items={overview.observationStatuses} /> : null}
          </div>
        </div>
      ) : null}

      {tab === 'dot' ? (
        <div className='flex flex-col gap-6' data-testid='analytics-dot'>
          {overview.dot ? (
            <div className='grid gap-4 sm:grid-cols-2 xl:grid-cols-4'>
              <StatTile
                label='Driver file compliance'
                value={overview.dot.compliance === null ? '—' : `${overview.dot.compliance}%`}
                detail={`${overview.dot.files} driver files`}
                href='/dot'
                tone={overview.dot.compliance === null ? undefined : overview.dot.compliance < 80 ? 'danger' : overview.dot.compliance < 100 ? 'warning' : 'success'}
                testId='dot-compliance'
              />
              <StatTile label='Company drivers' value={String(overview.dot.drivers)} href='/dot/company-drivers' testId='dot-drivers' />
              <StatTile label='Open DOT records' value={String(overview.dot.openRecords)} href='/dot/records' testId='dot-open' />
              <StatTile label='DOT records overdue' value={String(overview.dot.overdueRecords)} href='/dot/records' tone={overview.dot.overdueRecords ? 'danger' : undefined} testId='dot-overdue' />
            </div>
          ) : (
            <Card>
              <CardContent className='text-textSecondary p-6 text-center text-sm'>
                {location ? 'DOT compliance is company-wide: choose All locations to see it.' : "You don't have access to DOT Compliance."}
              </CardContent>
            </Card>
          )}
        </div>
      ) : null}

      {tab === 'hotspots' ? (
        <div className='flex flex-col gap-6' data-testid='analytics-hotspots'>
          {hotspots && hotspots.sources.length ? (
            <BodyMapCard data={hotspots} initialPeriod='12m' title='Injury hotspots' />
          ) : (
            <Card>
              <CardContent className='text-textSecondary p-6 text-center text-sm'>Injury hotspots need access to Incidents, OSHA or Workers&apos; Comp.</CardContent>
            </Card>
          )}
          {overview.incidentStatuses ? <BarList title='Incidents by status' items={overview.incidentStatuses} /> : null}
        </div>
      ) : null}
    </div>
  )
}

export default AnalyticsPage
