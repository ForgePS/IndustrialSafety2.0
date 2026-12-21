import type { Metadata } from 'next'
import Link from 'next/link'

import { BatchStatusBadge, JobStatusBadge, PrintingHeader, PrintingTabs } from '@/components/printing/PrintingBits'
import { printingPage } from '@/lib/forgeLabels'
import type { PrintBatch, PrintJob } from '@/lib/forgePrinting'
import { peopleNames, printingDb, printingRights, visibleBatchesQuery, visibleJobsQuery } from '@/lib/forgePrinting'
import type { JobStatus } from '@/lib/forgePrintingRules'
import { FINAL_STATUSES, STATUS_LABELS } from '@/lib/forgePrintingRules'

export const metadata: Metadata = { title: 'Print jobs' }

const FILTERS = [
  { key: 'open', label: 'Waiting and printing' },
  { key: 'failed', label: 'Failed' },
  { key: 'all', label: 'All' }
]

/** Port slice 32b: the print queue and history: the person's own jobs, and every job where they manage printers. */
const JobsPage = async ({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) => {
  await printingPage()
  const who = await printingRights()
  const params = await searchParams
  const filter = FILTERS.some(item => item.key === params.show) ? String(params.show) : 'all'

  if (!who) return null
  let query = visibleJobsQuery(who.organizationId, who.userId, who.manage)

  if (filter === 'open') query = query.not('status', 'in', '(' + FINAL_STATUSES.join(',') + ')')
  if (filter === 'failed') query = query.in('status', ['FAILED', 'EXPIRED', 'PRINT_RESULT_UNKNOWN'])
  const { data } = await query.order('queued_at', { ascending: false }).limit(200)
  const jobs = (data || []) as PrintJob[]

  // Slice 32c: recent batches (several records' labels sent at once) above the jobs.
  const { data: batchRows } = filter === 'all' ? await visibleBatchesQuery(who.organizationId, who.userId, who.manage).order('created_at', { ascending: false }).limit(10) : { data: [] }
  const batches = (batchRows || []) as PrintBatch[]
  const printerIds = [...new Set(jobs.map(job => job.printer_id).filter(Boolean))] as string[]

  const [{ data: printers }, people] = await Promise.all([
    printerIds.length ? printingDb().from('forge_printers').select('id, name, display_name').in('id', printerIds) : Promise.resolve({ data: [] }),
    peopleNames(jobs.map(job => job.requested_by || ''))
  ])

  const printerName = new Map<string, string>((printers || []).map((row: any) => [row.id, row.display_name || row.name]))

  return (
    <div className='flex flex-col gap-6'>
      <PrintingHeader
        title='Print jobs'
        description={who.manage ? 'Labels sent to printers at your locations, newest first.' : 'Labels you sent to printers, newest first.'}
      />
      <PrintingTabs active='jobs' />
      <nav className='flex flex-wrap gap-2 text-sm' aria-label='Show'>
        {FILTERS.map(item => (
          <Link
            key={item.key}
            href={item.key === 'all' ? '/printing/jobs' : '/printing/jobs?show=' + item.key}
            aria-current={filter === item.key ? 'page' : undefined}
            className={'rounded-full border px-3 py-1 ' + (filter === item.key ? 'border-primary bg-primary/10 text-primary' : 'hover:bg-muted')}
          >
            {item.label}
          </Link>
        ))}
      </nav>
      {batches.length ? (
        <section className='flex flex-col gap-2' data-print-batches>
          <h2 className='text-sm font-semibold'>Recent batches</h2>
          <ul className='divide-y rounded-md border text-sm'>
            {batches.map(batch => (
              <li key={batch.id} className='flex flex-wrap items-center justify-between gap-2 p-2'>
                <Link href={'/printing/batches/' + batch.id} className='text-primary font-medium hover:underline'>
                  {batch.name}
                </Link>
                <span className='flex items-center gap-2'>
                  <span className='text-textSecondary text-xs'>
                    {batch.completed_jobs} of {batch.total_jobs} printed{batch.failed_jobs ? `, ${batch.failed_jobs} failed` : ''}
                  </span>
                  <BatchStatusBadge status={batch.status} />
                </span>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
      {jobs.length ? (
        <div className='overflow-x-auto rounded-md border'>
          <table className='w-full text-sm' data-print-jobs>
            <thead className='bg-muted/50 text-left'>
              <tr>
                <th className='p-2'>Label</th>
                <th className='p-2'>Printer</th>
                <th className='p-2'>Status</th>
                <th className='p-2'>Copies</th>
                <th className='p-2'>Sent by</th>
                <th className='p-2'>Sent</th>
              </tr>
            </thead>
            <tbody>
              {jobs.map(job => (
                <tr key={job.id} className='border-t' data-print-job={job.id}>
                  <td className='p-2'>
                    <Link href={'/printing/jobs/' + job.id} className='text-primary font-medium hover:underline'>
                      {job.label_name}
                    </Link>
                    {job.is_test ? <span className='text-textSecondary ml-2 text-xs'>Test</span> : null}
                    {job.reprint_of_id ? <span className='text-textSecondary ml-2 text-xs'>Reprint</span> : null}
                  </td>
                  <td className='p-2'>{job.printer_id ? printerName.get(job.printer_id) || 'Removed printer' : '—'}</td>
                  <td className='p-2'>
                    <JobStatusBadge status={job.status} label={STATUS_LABELS[job.status as JobStatus] || job.status} />
                  </td>
                  <td className='p-2'>{job.copies}</td>
                  <td className='p-2'>{job.requested_by ? people.get(job.requested_by) || 'Someone' : '—'}</td>
                  <td className='p-2'>{new Date(job.queued_at).toLocaleString('en-US', { dateStyle: 'medium', timeStyle: 'short' })}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <p className='text-textSecondary text-sm'>No print jobs{filter === 'all' ? ' yet' : ' here'}.</p>
      )}
    </div>
  )
}

export default JobsPage
