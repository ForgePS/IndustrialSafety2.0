import type { Metadata } from 'next'
import Link from 'next/link'
import { notFound } from 'next/navigation'

import BatchCancelButton from '@/components/printing/BatchCancelButton'
import { BatchStatusBadge, JobStatusBadge, PrintingHeader, PrintingTabs } from '@/components/printing/PrintingBits'
import { printingPage } from '@/lib/forgeLabels'
import { isUuid } from '@/lib/forgeLabelRules'
import type { PrintJob } from '@/lib/forgePrinting'
import { canSeeJob, JOB_COLUMNS, loadBatch, peopleNames, printingDb, printingRights } from '@/lib/forgePrinting'
import type { JobStatus } from '@/lib/forgePrintingRules'
import { canCancel, STATUS_LABELS } from '@/lib/forgePrintingRules'
import { PRINT_MODULES } from '@/lib/forgeRecordLabels'

export const metadata: Metadata = { title: 'Print batch' }

/** Port slice 32c: one print batch: its labels in order, how many printed or failed, and cancelling the rest. */
const BatchPage = async ({ params }: { params: Promise<{ id: string }> }) => {
  await printingPage()
  const who = await printingRights()
  const { id } = await params
  const batch = who && isUuid(id) ? await loadBatch(who.organizationId, id) : null

  if (!who || !batch || !canSeeJob(batch, who.userId, who.manage)) notFound()

  const [{ data }, { data: printer }, people] = await Promise.all([
    printingDb().from('forge_print_jobs').select(JOB_COLUMNS).eq('batch_id', batch.id).order('batch_index'),
    batch.printer_id ? printingDb().from('forge_printers').select('name, display_name').eq('id', batch.printer_id).maybeSingle() : Promise.resolve({ data: null }),
    peopleNames([batch.requested_by || ''])
  ])

  const jobs = (data || []) as PrintJob[]
  const waiting = jobs.filter(job => canCancel(job.status as JobStatus)).length
  const done = batch.completed_jobs + batch.failed_jobs + batch.cancelled_jobs

  return (
    <div className='flex flex-col gap-6'>
      <PrintingHeader
        title={batch.name}
        description={[
          printer ? 'To ' + (printer.display_name || printer.name) : null,
          batch.copies_per_item + (batch.copies_per_item === 1 ? ' copy' : ' copies') + ' of each',
          batch.stop_on_fail ? 'stops at the first failed label' : null
        ]
          .filter(Boolean)
          .join(' · ')}
      >
        <Link href='/printing/jobs' className='text-primary text-sm hover:underline'>
          All print jobs
        </Link>
      </PrintingHeader>
      <PrintingTabs active='jobs' />
      <dl className='grid gap-3 text-sm sm:grid-cols-2 lg:grid-cols-5' data-print-batch={batch.id}>
        <div>
          <dt className='text-textSecondary'>Status</dt>
          <dd>
            <BatchStatusBadge status={batch.status} />
          </dd>
        </div>
        <div>
          <dt className='text-textSecondary'>Printed</dt>
          <dd data-batch-completed>
            {batch.completed_jobs} of {batch.total_jobs}
          </dd>
        </div>
        <div>
          <dt className='text-textSecondary'>Failed</dt>
          <dd data-batch-failed>{batch.failed_jobs}</dd>
        </div>
        <div>
          <dt className='text-textSecondary'>Cancelled</dt>
          <dd data-batch-cancelled>{batch.cancelled_jobs}</dd>
        </div>
        <div>
          <dt className='text-textSecondary'>Sent</dt>
          <dd>
            {new Date(batch.created_at).toLocaleString('en-US', { dateStyle: 'medium', timeStyle: 'short' })}
            {batch.requested_by ? ' by ' + (people.get(batch.requested_by) || 'someone') : ''}
          </dd>
        </div>
      </dl>
      {batch.total_jobs ? (
        <div className='bg-muted h-2 w-full overflow-hidden rounded-full' aria-hidden>
          <div className='bg-primary h-full' style={{ width: Math.round((done / batch.total_jobs) * 100) + '%' }} />
        </div>
      ) : null}
      {waiting ? (
        <div>
          <BatchCancelButton batchId={batch.id} waiting={waiting} />
        </div>
      ) : null}
      <div className='overflow-x-auto rounded-md border'>
        <table className='w-full text-sm' data-print-batch-jobs>
          <thead className='bg-muted/50 text-left'>
            <tr>
              <th className='p-2'>#</th>
              <th className='p-2'>Label</th>
              <th className='p-2'>Status</th>
              <th className='p-2'>Problem</th>
            </tr>
          </thead>
          <tbody>
            {jobs.map(job => (
              <tr key={job.id} className='border-t' data-print-job={job.id}>
                <td className='text-textSecondary p-2'>{job.batch_index}</td>
                <td className='p-2'>
                  <Link href={'/printing/jobs/' + job.id} className='text-primary font-medium hover:underline'>
                    {job.label_name}
                  </Link>
                </td>
                <td className='p-2'>
                  <JobStatusBadge status={job.status} label={STATUS_LABELS[job.status as JobStatus] || job.status} />
                </td>
                <td className='text-textSecondary p-2'>{job.error_message || job.cancel_reason || ''}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {batch.source_module ? <p className='text-textSecondary text-xs'>From {PRINT_MODULES[batch.source_module] || batch.source_module}.</p> : null}
    </div>
  )
}

export default BatchPage
