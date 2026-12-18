import type { Metadata } from 'next'
import Link from 'next/link'
import { TbChevronRight } from 'react-icons/tb'

import { fieldPage } from '@/lib/forgeField'
import { loadFieldJsaRuns, requireFieldModule } from '@/lib/forgeFieldSafety'
import { JSA_RUN_STATUS_LABELS } from '@/lib/forgeFieldSafetyRules'

export const metadata: Metadata = { title: 'JSAs' }

/**
 * Field slice F4: JSAs on the floor. Open JSA runs the person is on the crew of (those waiting for their signature
 * first), then other open runs their JSA view scope reaches, at the chosen location.
 */
const FieldJsas = async () => {
  const session = await fieldPage()

  requireFieldModule(session, '/jsas', ['jsa_jha.view', 'jsa_jha.acknowledge', 'jsa_jha.execute'])

  const runs = (await loadFieldJsaRuns(session)).filter(run => !session.locationId || !run.locationId || run.locationId === session.locationId)
  const mine = runs.filter(run => run.mine)
  const others = runs.filter(run => !run.mine)

  const list = (items: typeof runs) => (
    <ul className='flex flex-col gap-2'>
      {items.map(run => (
        <li key={run.id}>
          <Link
            href={`/field/jsa/${run.id}`}
            className={
              'flex min-h-16 items-center gap-3 rounded-lg border p-3 ' +
              (run.status === 'stopped' ? 'border-red-600/50 bg-red-50' : run.needsMySignature ? 'border-primary bg-backgroundPaper' : 'bg-backgroundPaper border-divider hover:border-primary')
            }
            data-field-jsa-run={run.number || run.id}
          >
            <div className='min-w-0 flex-1'>
              <p className='text-textPrimary font-bold'>{run.title}</p>
              <p className='text-textSecondary text-xs'>{[run.number, JSA_RUN_STATUS_LABELS[run.status] || run.status, run.locationName].filter(Boolean).join(' · ')}</p>
              {run.status === 'stopped' && run.stopReason ? <p className='text-xs font-semibold text-red-800'>Stopped: {run.stopReason}</p> : null}
            </div>
            {run.needsMySignature ? <span className='bg-primary rounded px-2 py-0.5 text-xs font-bold text-white'>Sign</span> : null}
            <TbChevronRight className='text-textSecondary shrink-0 text-xl' aria-hidden />
          </Link>
        </li>
      ))}
    </ul>
  )

  return (
    <div className='flex flex-col gap-6'>
      <div>
        <h1 className='text-textPrimary text-2xl font-extrabold'>Job Safety Analyses</h1>
        <p className='text-textSecondary text-sm'>Read the JSA for your job, sign before you start, and stop the work if it isn&apos;t safe.</p>
      </div>
      <section aria-labelledby='field-jsa-mine'>
        <h2 id='field-jsa-mine' className='text-textPrimary mb-2 text-lg font-bold'>
          My crew
        </h2>
        {mine.length ? list(mine) : <p className='bg-backgroundPaper border-divider text-textSecondary rounded-lg border p-4 text-sm'>You aren&apos;t on the crew of an open JSA.</p>}
      </section>
      {others.length ? (
        <section aria-labelledby='field-jsa-others'>
          <h2 id='field-jsa-others' className='text-textPrimary mb-2 text-lg font-bold'>
            Other open JSAs
          </h2>
          {list(others)}
        </section>
      ) : null}
    </div>
  )
}

export default FieldJsas
