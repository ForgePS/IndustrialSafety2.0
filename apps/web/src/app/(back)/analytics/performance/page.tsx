import type { Metadata } from 'next'
import Link from 'next/link'
import { TbArrowLeft, TbDownload, TbReportAnalytics } from 'react-icons/tb'
import { Button } from '@repo/ui/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@repo/ui/components/ui/card'
import { cn } from '@repo/ui/lib/utils'

import PrintButton from '@/components/analytics/PrintButton'
import { appPath } from '@/lib/appPath'
import { TOTAL, analyticsToday, listLocations, loadPerformance, parsePerformanceParams, performanceQuery } from '@/lib/forgeAnalytics'
import { PERF_GROUP_BY, PERF_PRESETS, PERF_SECTIONS, formatMetric } from '@/lib/forgeAnalyticsRules'
import { requireTenantPermission } from '@/lib/forgeTenantAuth'

export const metadata: Metadata = { title: 'Performance Report' }

const field = 'bg-background rounded-md border px-3 py-2 text-sm'

/**
 * Port slice 27: the Performance Report (1.0's Analytics tab of the same name). Settings live in the URL, so a report
 * can be linked to, printed (or saved as a PDF) and exported to Excel or CSV with the same numbers.
 */
const PerformancePage = async ({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) => {
  const context = await requireTenantPermission('analytics.view')
  const raw = await searchParams
  const organizationId = context.activeOrganization.id
  const todayIso = analyticsToday()
  const locations = await listLocations(organizationId)
  const parsed = parsePerformanceParams(raw, todayIso, locations.map(item => item.id))
  const fallback = parsePerformanceParams({}, todayIso, []) as Extract<ReturnType<typeof parsePerformanceParams>, { params: unknown }>
  const params = 'params' in parsed ? parsed.params : fallback.params
  const report = 'params' in parsed ? await loadPerformance({ organizationId, userId: context.user.id, access: context.access, params }) : null
  const query = performanceQuery(params)
  const columns = report ? [...report.groups, { key: TOTAL, label: 'All' }] : []
  const value = (raw.preset === 'custom' ? raw : {}) as Record<string, string | undefined>

  return (
    <div className='flex flex-col gap-6' data-testid='performance-page'>
      <div className='flex flex-wrap items-start justify-between gap-4'>
        <div>
          <Link href='/analytics' className='text-textSecondary hover:text-primary flex items-center gap-1 text-sm print:hidden'>
            <TbArrowLeft /> Safety Intelligence Center
          </Link>
          <h1 className='text-textPrimary mt-2 flex items-center gap-3 text-3xl font-bold'>
            <TbReportAnalytics />
            Performance Report
          </h1>
          <p className='text-textSecondary mt-2'>
            {context.activeOrganization.name}: {PERF_PRESETS[params.preset]}, {params.from} to {params.to}, by {PERF_GROUP_BY[params.groupBy].toLowerCase()}.
          </p>
        </div>
        {report ? (
          <div className='flex flex-wrap gap-2 print:hidden'>
            <Button asChild size='sm' variant='outline'>
              <a href={appPath(`/analytics/performance/export?format=xlsx&${query}`)} data-testid='performance-export-xlsx'>
                <TbDownload />
                Excel
              </a>
            </Button>
            <Button asChild size='sm' variant='outline'>
              <a href={appPath(`/analytics/performance/export?format=csv&${query}`)} data-testid='performance-export-csv'>
                <TbDownload />
                CSV
              </a>
            </Button>
            <PrintButton />
          </div>
        ) : null}
      </div>

      <form method='get' action={appPath('/analytics/performance')} className='print:hidden' data-testid='performance-form'>
        <Card>
          <CardContent className='flex flex-col gap-4 p-4'>
            <div className='grid gap-3 sm:grid-cols-2 lg:grid-cols-5'>
              <label className='flex flex-col gap-1 text-sm'>
                <span className='text-textSecondary'>Period</span>
                <select name='preset' defaultValue={params.preset} className={field}>
                  {Object.entries(PERF_PRESETS).map(([key, label]) => (
                    <option key={key} value={key}>
                      {label}
                    </option>
                  ))}
                </select>
              </label>
              <label className='flex flex-col gap-1 text-sm'>
                <span className='text-textSecondary'>From (custom)</span>
                <input type='date' name='from' defaultValue={value.from || (params.preset === 'custom' ? params.from : '')} className={field} />
              </label>
              <label className='flex flex-col gap-1 text-sm'>
                <span className='text-textSecondary'>To (custom)</span>
                <input type='date' name='to' defaultValue={value.to || (params.preset === 'custom' ? params.to : '')} className={field} />
              </label>
              <label className='flex flex-col gap-1 text-sm'>
                <span className='text-textSecondary'>Break down by</span>
                <select name='groupBy' defaultValue={params.groupBy} className={field}>
                  {Object.entries(PERF_GROUP_BY).map(([key, label]) => (
                    <option key={key} value={key}>
                      {label}
                    </option>
                  ))}
                </select>
              </label>
              <label className='flex flex-col gap-1 text-sm'>
                <span className='text-textSecondary'>Employees per group</span>
                <input type='number' name='employees' min={1} max={25} defaultValue={params.employeeLimit} className={field} />
              </label>
            </div>
            <fieldset className='flex flex-col gap-2'>
              <legend className='text-textSecondary mb-1 text-sm'>Sections</legend>
              <div className='flex flex-wrap gap-x-4 gap-y-2'>
                {PERF_SECTIONS.map(section => (
                  <label key={section.key} className='flex items-center gap-2 text-sm'>
                    <input type='checkbox' name='section' value={section.key} defaultChecked={params.sections.includes(section.key)} />
                    {section.label}
                  </label>
                ))}
              </div>
            </fieldset>
            {locations.length > 1 ? (
              <fieldset className='flex flex-col gap-2'>
                <legend className='text-textSecondary mb-1 text-sm'>Locations (none ticked: all you can see)</legend>
                <div className='flex flex-wrap gap-x-4 gap-y-2'>
                  {locations.map(item => (
                    <label key={item.id} className='flex items-center gap-2 text-sm'>
                      <input type='checkbox' name='location' value={item.id} defaultChecked={params.locationIds.includes(item.id)} />
                      {item.name}
                    </label>
                  ))}
                </div>
              </fieldset>
            ) : null}
            <div className='flex flex-wrap items-end gap-3'>
              <label className='flex flex-col gap-1 text-sm'>
                <span className='text-textSecondary'>Hours worked (optional, for TRIR and DART)</span>
                <input type='text' inputMode='numeric' name='hours' defaultValue={params.hours ? String(params.hours) : ''} placeholder='From Form 300A or estimated' className={cn(field, 'w-64')} />
              </label>
              <Button type='submit' size='sm'>
                Run report
              </Button>
            </div>
          </CardContent>
        </Card>
      </form>

      {'error' in parsed ? (
        <p role='alert' className='text-destructive text-sm' data-testid='performance-error'>
          {parsed.error}
        </p>
      ) : null}

      {report ? (
        <div className='flex flex-col gap-6' data-testid='performance-report'>
          {report.sections.length ? (
            report.sections.map(section => (
              <Card key={section.key} className='break-inside-avoid' data-section={section.key}>
                <CardHeader className='pb-2'>
                  <CardTitle className='text-base'>{section.label}</CardTitle>
                </CardHeader>
                <CardContent>
                  <div className='overflow-x-auto'>
                    <table className='w-full min-w-[480px] text-sm'>
                      <thead>
                        <tr className='text-textSecondary border-b text-left text-xs'>
                          <th scope='col' className='py-2 pr-3 font-medium'>
                            Metric
                          </th>
                          {columns.map(group => (
                            <th key={group.key} scope='col' className={cn('px-2 py-2 text-right font-medium', group.key === TOTAL ? 'text-textPrimary' : '')}>
                              {group.label}
                            </th>
                          ))}
                        </tr>
                      </thead>
                      <tbody>
                        {section.metrics.map(metric => (
                          <tr key={metric.key} className='border-b last:border-0' data-metric={`${section.key}.${metric.key}`}>
                            <th scope='row' className='text-textPrimary py-2 pr-3 text-left font-normal'>
                              {metric.label}
                            </th>
                            {columns.map(group => (
                              <td key={group.key} className={cn('px-2 py-2 text-right tabular-nums', group.key === TOTAL ? 'font-semibold' : '')} data-group={group.key}>
                                {formatMetric(section.values[group.key]?.[metric.key], metric.format)}
                              </td>
                            ))}
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </CardContent>
              </Card>
            ))
          ) : (
            <Card>
              <CardContent className='text-textSecondary p-6 text-center text-sm'>None of the chosen sections are available to you.</CardContent>
            </Card>
          )}

          {report.employees ? (
            <Card className='break-inside-avoid' data-section='employees'>
              <CardHeader className='pb-2'>
                <CardTitle className='text-base'>Employees to support</CardTitle>
                <CardDescription>The lowest employee scores in each group, up to {params.employeeLimit}. Employees at 100 aren&apos;t listed.</CardDescription>
              </CardHeader>
              <CardContent className='grid gap-4 md:grid-cols-2 xl:grid-cols-3'>
                {report.groups.map(group => (
                  <div key={group.key} data-employee-group={group.label}>
                    <h3 className='text-textPrimary text-sm font-semibold'>{group.label}</h3>
                    {report.employees?.[group.key]?.length ? (
                      <ul className='mt-1 flex flex-col gap-1 text-sm'>
                        {report.employees[group.key].map(line => (
                          <li key={line.id} className='flex justify-between gap-2'>
                            <span>
                              <Link href={`/personnel/${line.id}`} className='hover:text-primary'>
                                {line.name}
                              </Link>
                              {line.reasons.length ? <span className='text-textSecondary block text-xs'>{line.reasons.join(', ')}</span> : null}
                            </span>
                            <span className={cn('font-semibold tabular-nums', line.score < 70 ? 'text-destructive' : line.score < 90 ? 'text-warning' : '')}>{line.score}</span>
                          </li>
                        ))}
                      </ul>
                    ) : (
                      <p className='text-textSecondary mt-1 text-sm'>Everyone is at 100.</p>
                    )}
                  </div>
                ))}
              </CardContent>
            </Card>
          ) : null}

          <Card className='break-inside-avoid'>
            <CardHeader className='pb-2'>
              <CardTitle className='text-base'>About this report</CardTitle>
            </CardHeader>
            <CardContent>
              <ul className='text-textSecondary flex list-disc flex-col gap-1 pl-5 text-sm' data-testid='performance-notes'>
                <li>Each section counts only the records you can open in that module.</li>
                {report.notes.map(note => (
                  <li key={note}>{note}</li>
                ))}
                {report.omitted.length ? <li data-testid='performance-omitted'>Left out because you don&apos;t have access: {report.omitted.join(', ')}.</li> : null}
              </ul>
            </CardContent>
          </Card>
        </div>
      ) : null}
    </div>
  )
}

export default PerformancePage
