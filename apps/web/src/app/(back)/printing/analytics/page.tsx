import type { Metadata } from 'next'
import Link from 'next/link'
import { Button } from '@repo/ui/components/ui/button'

import { BarList, StatTile } from '@/components/analytics/AnalyticsParts'
import { field, PrintingHeader, PrintingTabs } from '@/components/printing/PrintingBits'
import { todayIn } from '@/lib/forgeChemicalRules'
import { isUuid } from '@/lib/forgeLabelRules'
import { printingPage } from '@/lib/forgeLabels'
import { listPrinters, printingDb, printingRights, visibleJobsQuery } from '@/lib/forgePrinting'
import { printerName } from '@/lib/forgePrintRouting'
import { reportRange, share, spell } from '@/lib/forgePrintRoutingRules'
import { PRINT_MODULES } from '@/lib/forgeRecordLabels'
import { companyTimeZone } from '@/lib/forgeSanitation'

export const metadata: Metadata = { title: 'Print analytics' }

type Report = {
  jobs: number
  completed: number
  failed: number
  cancelled: number
  reprints: number
  labels: number
  queue_seconds: number | null
  print_seconds: number | null
  modules: { module: string | null; count: number }[]
  days: { date: string; jobs: number; labels: number; failed: number }[]
  errors: { code: string | null; count: number }[]
  printers: { id: string | null; name: string | null; jobs: number; completed: number; failed: number; labels: number; print_seconds: number | null }[]
}

const day = (value: string) => new Date(value + 'T00:00:00Z').toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' })
const moduleName = (key: string | null) => (key ? PRINT_MODULES[key] || key : 'Templates and tests')

/** Port slice 32d: what printed, what failed and how each printer does, at the person's locations (1.0's analytics). */
const AnalyticsPage = async ({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) => {
  await printingPage()
  const [who, query] = await Promise.all([printingRights(), searchParams])

  if (!who?.manage)
    return (
      <div className='flex flex-col gap-6'>
        <PrintingHeader title='Print analytics' />
        <PrintingTabs active='analytics' />
        <p className='text-textSecondary text-sm'>Print analytics are for people who manage printers.</p>
      </div>
    )

  const zone = await companyTimeZone(who.organizationId)
  const range = reportRange(query.from, query.to, todayIn(zone))
  const moduleKey = typeof query.module === 'string' && Object.hasOwn(PRINT_MODULES, query.module) ? query.module : null
  const printerId = isUuid(query.printer) ? query.printer : null
  let failures = visibleJobsQuery(who.organizationId, who.userId, who.manage).eq('status', 'FAILED')

  if (moduleKey) failures = failures.eq('source_module', moduleKey)
  if (printerId) failures = failures.eq('printer_id', printerId)

  const [{ data, error }, printers, { data: recent }] = await Promise.all([
    printingDb().rpc('forge_print_analytics', {
      p_organization_id: who.organizationId,
      p_from: range.from,
      p_to: range.to,
      p_time_zone: zone,
      p_locations: who.manage.locations,
      p_module: moduleKey,
      p_printer_id: printerId
    }),
    listPrinters(who.organizationId, who.manage),
    failures.order('failed_at', { ascending: false }).limit(10)
  ])

  if (error) throw new Error('Unable to load print analytics.')
  const report = data as Report
  const names = new Map(printers.map(printer => [printer.id, printerName(printer)]))

  return (
    <div className='flex flex-col gap-6'>
      <PrintingHeader title='Print analytics' description={`${day(range.from)} to ${day(range.to)}`} />
      <PrintingTabs active='analytics' />
      <form className='flex flex-wrap items-end gap-3 print:hidden' data-analytics-filters>
        <label className='flex flex-col gap-1 text-sm'>
          From
          <input className={field} type='date' name='from' defaultValue={range.from} />
        </label>
        <label className='flex flex-col gap-1 text-sm'>
          To
          <input className={field} type='date' name='to' defaultValue={range.to} />
        </label>
        <label className='flex flex-col gap-1 text-sm'>
          Module
          <select className={field} name='module' defaultValue={moduleKey || ''}>
            <option value=''>All</option>
            {Object.entries(PRINT_MODULES).map(([key, name]) => (
              <option key={key} value={key}>
                {name}
              </option>
            ))}
          </select>
        </label>
        <label className='flex flex-col gap-1 text-sm'>
          Printer
          <select className={field} name='printer' defaultValue={printerId || ''}>
            <option value=''>All</option>
            {printers.map(printer => (
              <option key={printer.id} value={printer.id}>
                {printerName(printer)}
              </option>
            ))}
          </select>
        </label>
        <Button type='submit' size='sm' variant='outline'>
          Show
        </Button>
      </form>
      <div className='grid gap-3 sm:grid-cols-2 lg:grid-cols-4'>
        <StatTile label='Labels printed' value={report.labels.toLocaleString('en-US')} detail={`from ${report.completed.toLocaleString('en-US')} finished jobs`} testId='labels' />
        <StatTile label='Print jobs' value={report.jobs.toLocaleString('en-US')} detail={`${report.reprints} reprints, ${report.cancelled} cancelled`} testId='jobs' />
        <StatTile label='Failed' value={share(report.failed, report.jobs)} detail={`${report.failed} of ${report.jobs} jobs`} tone={report.failed ? 'danger' : undefined} testId='failed' />
        <StatTile label='Average wait' value={spell(report.queue_seconds)} detail={`then ${spell(report.print_seconds)} to print`} testId='wait' />
      </div>
      <div className='grid gap-4 lg:grid-cols-2'>
        <BarList title='Jobs by module' items={report.modules.map(item => ({ label: moduleName(item.module), count: item.count }))} empty='Nothing printed in this period.' testId='modules' />
        <BarList title='Why jobs failed' items={report.errors.map(item => ({ label: item.code || 'No reason given', count: item.count }))} empty='No job failed in this period.' testId='errors' />
      </div>
      <section className='flex flex-col gap-2'>
        <h2 className='text-lg font-semibold'>Printers</h2>
        {report.printers.length ? (
          <div className='overflow-x-auto'>
            <table className='w-full min-w-[560px] text-sm' data-analytics-printers>
              <thead>
                <tr className='text-textSecondary border-b text-left text-xs'>
                  {['Printer', 'Jobs', 'Labels', 'Failed', 'Average print'].map(name => (
                    <th key={name} scope='col' className='py-2 pr-3 font-medium'>
                      {name}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {report.printers.map(row => (
                  <tr key={row.id || 'none'} className='border-b' data-analytics-printer={row.name || 'removed'}>
                    <th scope='row' className='py-2 pr-3 text-left font-medium'>
                      {row.name || 'Removed printer'}
                    </th>
                    <td className='py-2 pr-3 tabular-nums'>{row.jobs}</td>
                    <td className='py-2 pr-3 tabular-nums'>{row.labels}</td>
                    <td className='py-2 pr-3 tabular-nums'>
                      {row.failed} ({share(row.failed, row.jobs)})
                    </td>
                    <td className='py-2 pr-3 tabular-nums'>{spell(row.print_seconds)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <p className='text-textSecondary text-sm'>Nothing printed in this period.</p>
        )}
      </section>
      <div className='grid gap-4 lg:grid-cols-2'>
        <BarList
          title='Labels printed by day'
          description='Days with print jobs, newest first'
          items={[...report.days].reverse().map(item => ({ label: day(item.date), count: item.labels }))}
          empty='Nothing printed in this period.'
          testId='days'
        />
        <section className='flex flex-col gap-2'>
          <h2 className='text-lg font-semibold'>Latest failed jobs</h2>
          {recent?.length ? (
            <ul className='flex flex-col gap-2 text-sm' data-analytics-failures>
              {recent.map((job: any) => (
                <li key={job.id} className='border-l-2 pl-3'>
                  <Link href={'/printing/jobs/' + job.id} className='text-primary hover:underline'>
                    {job.label_name}
                  </Link>
                  <p className='text-textSecondary text-xs'>{[names.get(job.printer_id), job.error_message || job.error_code || 'No reason given'].filter(Boolean).join(' · ')}</p>
                </li>
              ))}
            </ul>
          ) : (
            <p className='text-textSecondary text-sm'>None.</p>
          )}
        </section>
      </div>
    </div>
  )
}

export default AnalyticsPage
