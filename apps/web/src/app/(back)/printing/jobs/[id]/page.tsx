import type { Metadata } from 'next'
import Link from 'next/link'
import { notFound } from 'next/navigation'

import JobActions from '@/components/printing/JobActions'
import { JobStatusBadge, PrintingHeader, PrintingTabs } from '@/components/printing/PrintingBits'
import { printingPage } from '@/lib/forgeLabels'
import { isUuid } from '@/lib/forgeLabelRules'
import { canSeeJob, listPrinters, loadJob, peopleNames, printGrant, printingDb, printingRights } from '@/lib/forgePrinting'
import type { JobStatus } from '@/lib/forgePrintingRules'
import { canCancel, isDirectPrinter, STATUS_LABELS, takesJobs } from '@/lib/forgePrintingRules'

export const metadata: Metadata = { title: 'Print job' }

const when = (value: string | null) => (value ? new Date(value).toLocaleString('en-US', { dateStyle: 'medium', timeStyle: 'medium' }) : null)

/** Port slice 32b: one print job: its label, values, what happened to it, and cancel or reprint. */
const JobPage = async ({ params }: { params: Promise<{ id: string }> }) => {
  await printingPage()
  const who = await printingRights()
  const { id } = await params
  const job = who && isUuid(id) ? await loadJob(who.organizationId, id) : null

  if (!who || !job || !canSeeJob(job, who.userId, who.manage)) notFound()

  const [{ data: events }, { data: printer }, printers] = await Promise.all([
    printingDb().from('forge_print_job_events').select('id, event, status, message, source, actor_user_id, created_at').eq('job_id', job.id).order('created_at'),
    job.printer_id ? printingDb().from('forge_printers').select('name, display_name, bridge_id, transport_type, bluetooth_saved_id').eq('id', job.printer_id).maybeSingle() : Promise.resolve({ data: null }),
    printGrant(who) ? listPrinters(who.organizationId, printGrant(who)!, true) : Promise.resolve([])
  ])

  const allowed = printers.filter(takesJobs)
  const people = await peopleNames([job.requested_by || '', ...(events || []).map((event: any) => event.actor_user_id || '')])
  const values = Object.entries(job.field_values || {})

  return (
    <div className='flex flex-col gap-6'>
      <PrintingHeader title={job.label_name} description={(printer ? 'To ' + (printer.display_name || printer.name) + ' · ' : '') + job.copies + (job.copies === 1 ? ' copy' : ' copies')}>
        {job.batch_id ? (
          <Link href={'/printing/batches/' + job.batch_id} className='text-primary text-sm hover:underline' data-job-batch>
            Label {job.batch_index} of its batch
          </Link>
        ) : null}
        <Link href='/printing/jobs' className='text-primary text-sm hover:underline'>
          All print jobs
        </Link>
      </PrintingHeader>
      <PrintingTabs active='jobs' />
      <div className='flex flex-wrap items-center gap-3'>
        <JobStatusBadge status={job.status} label={STATUS_LABELS[job.status as JobStatus] || job.status} />
        {job.error_message ? <span className='text-destructive text-sm'>{job.error_message}</span> : null}
        {job.cancel_reason ? <span className='text-textSecondary text-sm'>Cancelled: {job.cancel_reason}</span> : null}
      </div>
      <div className='grid gap-6 lg:grid-cols-2'>
        <section className='flex flex-col gap-2'>
          <h2 className='text-lg font-semibold'>Label sent</h2>
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src={(process.env.BASEPATH || '') + '/printing/jobs/' + job.id + '/label'}
            alt={'The label sent: ' + job.label_name}
            className='max-w-full self-start border bg-white'
            style={{ width: Math.min(480, job.width_in * 120) + 'px' }}
            data-job-label
          />
          <p className='text-textSecondary text-xs'>
            {job.width_in} × {job.height_in} in at {job.dpi} DPI{job.template_version ? ' · template version ' + job.template_version : ''}
          </p>
        </section>
        <section className='flex flex-col gap-2'>
          <h2 className='text-lg font-semibold'>Values</h2>
          {values.length ? (
            <dl className='grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm'>
              {values.map(([key, value]) => (
                <div key={key} className='contents'>
                  <dt className='text-textSecondary font-mono text-xs'>{key}</dt>
                  <dd className='break-words'>{String(value) || '—'}</dd>
                </div>
              ))}
            </dl>
          ) : (
            <p className='text-textSecondary text-sm'>None.</p>
          )}
          {job.reprint_of_id ? (
            <p className='text-sm'>
              Reprint of{' '}
              <Link href={'/printing/jobs/' + job.reprint_of_id} className='text-primary hover:underline'>
                an earlier job
              </Link>
              {job.reprint_reason ? ': ' + job.reprint_reason : ''}
            </p>
          ) : null}
        </section>
      </div>
      <JobActions
        job={job}
        printers={allowed.map(item => ({ id: item.id, name: item.display_name || item.name, direct: isDirectPrinter(item), savedId: item.bluetooth_saved_id }))}
        canCancel={canCancel(job.status)}
        needsReason={['COMPLETED', 'SENT_TO_PRINTER'].includes(job.status)}
        bluetooth={printer && !job.bridge_id && isDirectPrinter(printer) ? { savedId: printer.bluetooth_saved_id } : null}
      />
      <section className='flex flex-col gap-2'>
        <h2 className='text-lg font-semibold'>What happened</h2>
        <ol className='flex flex-col gap-2 text-sm' data-job-events>
          {(events || []).map((event: any) => (
            <li key={event.id} className='border-l-2 pl-3' data-job-event={event.event}>
              <p className='font-medium'>
                {event.status ? STATUS_LABELS[event.status as JobStatus] || event.status : event.event}
                <span className='text-textSecondary ml-2 text-xs font-normal'>
                  {when(event.created_at)} · {event.source === 'bridge' ? 'Bridge' : event.source === 'system' ? 'Forge' : people.get(event.actor_user_id) || 'Someone'}
                </span>
              </p>
              {event.message ? <p className='text-textSecondary'>{event.message}</p> : null}
            </li>
          ))}
        </ol>
      </section>
    </div>
  )
}

export default JobPage
