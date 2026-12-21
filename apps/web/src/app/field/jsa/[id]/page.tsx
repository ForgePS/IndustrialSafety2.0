import type { Metadata } from 'next'
import Link from 'next/link'
import { notFound } from 'next/navigation'
import { TbChevronLeft, TbHandStop } from 'react-icons/tb'

import FieldSignBlock from '@/components/field/FieldSignBlock'
import FieldStopWork from '@/components/field/FieldStopWork'
import { fieldPage } from '@/lib/forgeField'
import { loadFieldJsaRun, requireFieldModule } from '@/lib/forgeFieldSafety'
import { fieldJsaRunActions, JSA_RUN_STATUS_LABELS } from '@/lib/forgeFieldSafetyRules'

export const metadata: Metadata = { title: 'JSA' }

const when = (value: string | null) => (value ? new Date(value).toLocaleString('en-US', { dateStyle: 'medium', timeStyle: 'short' }) : '')

const BAND_TONE: Record<string, string> = { low: 'bg-green-100 text-green-900', medium: 'bg-amber-100 text-amber-900', high: 'bg-orange-100 text-orange-900', extreme: 'bg-red-100 text-red-900', critical: 'bg-red-100 text-red-900' }

/**
 * Field slice F4: one JSA run on a phone. The steps with their hazards and controls, the PPE, the crew and who has
 * signed, then the person's own signature and stop-work.
 */
const FieldJsaRun = async ({ params }: { params: Promise<{ id: string }> }) => {
  const session = await fieldPage()

  requireFieldModule(session, '/jsas', ['jsa_jha.view', 'jsa_jha.acknowledge', 'jsa_jha.execute'])

  const { id } = await params
  const data = await loadFieldJsaRun(session, id)

  if (!data) notFound()

  const { run, jsa } = data
  const actions = fieldJsaRunActions({ status: run.status, participant: data.participant, canExecute: data.canExecute })
  const hazardsFor = (stepId: string | null) => jsa.hazards.filter(hazard => (hazard.step_id || null) === stepId)
  const controlsFor = (hazardId: string) => jsa.controls.filter(control => control.hazard_id === hazardId)
  const loose = hazardsFor(null)

  const hazardList = (hazards: typeof jsa.hazards) =>
    hazards.length ? (
      <ul className='mt-2 flex flex-col gap-2'>
        {hazards.map(hazard => {
          const band = String(hazard.residual_band_key || hazard.risk_band_key || '')

          return (
            <li key={hazard.id} className='rounded-md border border-amber-500/40 bg-amber-50 p-2 text-amber-950'>
              <p className='font-semibold'>
                {hazard.hazard_description}
                {band ? <span className={'ml-2 rounded px-1.5 py-0.5 text-[11px] uppercase ' + (BAND_TONE[band] || 'bg-slate-100')}>{band}</span> : null}
              </p>
              {controlsFor(hazard.id).length ? (
                <ul className='mt-1 list-disc pl-5 text-sm'>
                  {controlsFor(hazard.id).map(control => (
                    <li key={control.id}>
                      {control.title}
                      {control.description ? ` — ${control.description}` : ''}
                    </li>
                  ))}
                </ul>
              ) : null}
            </li>
          )
        })}
      </ul>
    ) : null

  return (
    <div className='flex flex-col gap-6'>
      <div>
        <Link href='/field/jsa' className='text-primary inline-flex min-h-11 items-center gap-1 text-sm font-semibold'>
          <TbChevronLeft aria-hidden /> JSAs
        </Link>
        <h1 className='text-textPrimary text-2xl font-extrabold'>{jsa.jsa.title}</h1>
        <p className='text-textSecondary text-sm'>
          {[run.execution_number, JSA_RUN_STATUS_LABELS[run.status] || run.status, (run as any).locations?.name, jsa.jsa.jsa_number].filter(Boolean).join(' · ')}
        </p>
      </div>

      {run.status === 'stopped' ? (
        <p role='alert' className='flex items-start gap-3 rounded-lg bg-red-600 p-4 font-semibold text-white' data-testid='field-jsa-stopped'>
          <TbHandStop className='mt-0.5 shrink-0 text-2xl' aria-hidden />
          <span>Work is stopped{run.stop_reason ? `: ${run.stop_reason}` : '.'} Don&apos;t restart until a supervisor re-briefs the crew.</span>
        </p>
      ) : null}

      {jsa.jsa.description ? <p className='text-textPrimary whitespace-pre-wrap text-sm'>{String(jsa.jsa.description)}</p> : null}

      {jsa.ppeItems.length ? (
        <section className='rounded-lg border border-sky-600/40 bg-sky-50 p-4 text-sky-950'>
          <h2 className='mb-1 font-bold'>PPE</h2>
          <ul className='flex flex-wrap gap-2 text-sm'>
            {jsa.ppeItems.map(item => (
              <li key={item.id} className='rounded-full bg-white px-3 py-1 font-semibold'>
                {item.label}
                {item.required ? '' : ' (if needed)'}
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      <section aria-labelledby='field-jsa-steps'>
        <h2 id='field-jsa-steps' className='text-textPrimary mb-2 text-lg font-bold'>
          Steps, hazards and controls
        </h2>
        <ol className='flex flex-col gap-3'>
          {jsa.steps.map((step, index) => (
            <li key={step.id} className='bg-backgroundPaper border-divider rounded-lg border p-3 text-sm' data-field-jsa-step={index + 1}>
              <p className='text-textPrimary font-bold'>
                {step.step_number || index + 1}. {step.title}
              </p>
              {step.description ? <p className='whitespace-pre-wrap'>{step.description}</p> : null}
              {hazardList(hazardsFor(step.id))}
            </li>
          ))}
        </ol>
        {loose.length ? (
          <div className='bg-backgroundPaper border-divider mt-3 rounded-lg border p-3 text-sm'>
            <p className='text-textPrimary font-bold'>Other hazards</p>
            {hazardList(loose)}
          </div>
        ) : null}
      </section>

      <section aria-labelledby='field-jsa-crew'>
        <h2 id='field-jsa-crew' className='text-textPrimary mb-2 text-lg font-bold'>
          Crew ({data.crew.filter(person => person.signedAt).length} of {data.crew.length} signed)
        </h2>
        <ul className='flex flex-col gap-1 text-sm'>
          {data.crew.map(person => (
            <li key={person.id} className='border-divider flex min-h-11 items-center justify-between gap-3 border-b' data-field-crew={person.name}>
              <span className='text-textPrimary font-semibold'>
                {person.name}
                {person.isMe ? ' (you)' : ''}
                {person.role ? <span className='text-textSecondary font-normal'> · {person.role.replace(/_/g, ' ')}</span> : null}
              </span>
              <span className={person.signedAt ? 'text-green-800' : 'text-textSecondary'}>{person.signedAt ? `Signed ${when(person.signedAt)}` : 'Not signed'}</span>
            </li>
          ))}
        </ul>
      </section>

      {actions.sign ? (
        <section aria-labelledby='field-jsa-sign' className='bg-backgroundPaper border-divider flex flex-col gap-3 rounded-lg border p-4'>
          <h2 id='field-jsa-sign' className='text-textPrimary text-lg font-bold'>
            Sign the JSA
          </h2>
          <FieldSignBlock kind='jsa' id={run.id} statement='I took part in the briefing. I understand the hazards and controls for this job and will wear the PPE listed.' />
        </section>
      ) : actions.signed ? (
        <div className='rounded-lg border border-green-600/40 bg-green-50 p-4 text-sm' data-testid='field-jsa-signed'>
          <p className='font-semibold text-green-800'>You signed this JSA on {when(data.participant?.acknowledgedAt || null)}.</p>
          {data.signatureImage ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={data.signatureImage} alt='Your signature' className='mt-2 h-16 rounded border bg-white' />
          ) : null}
        </div>
      ) : null}

      {actions.stopWork ? <FieldStopWork kind='jsa' id={run.id} /> : null}
    </div>
  )
}

export default FieldJsaRun
