import type { Metadata } from 'next'
import Link from 'next/link'
import { notFound } from 'next/navigation'
import { TbAlertTriangle, TbChevronLeft, TbLock } from 'react-icons/tb'

import FieldLotoStart from '@/components/field/FieldLotoStart'
import FieldSignBlock from '@/components/field/FieldSignBlock'
import LotoAnnotatedImage from '@/components/loto/LotoAnnotatedImage'
import LotoEnergyBadge from '@/components/loto/LotoEnergyBadge'
import { fieldPage } from '@/lib/forgeField'
import { loadFieldLotoProcedure, requireFieldModule } from '@/lib/forgeFieldSafety'
import { effectiveLotoContent, normalizePrecautions, LOCKOUT_STATUS_LABELS, type LockoutStatus } from '@/lib/forgeLotoRules'

export const metadata: Metadata = { title: 'LOTO procedure' }

const STEP_TYPES: Record<string, string> = {
  notify: 'Notify affected employees',
  shutdown: 'Shut down',
  isolate: 'Isolate energy',
  lock_tag: 'Apply locks and tags',
  release_stored: 'Release stored energy',
  verify: 'Verify isolation',
  service: 'Do the work',
  restore: 'Restore to service',
  notify_restore: 'Notify after restoration',
  other: 'Step'
}

const when = (value: string | null) => (value ? new Date(value).toLocaleString('en-US', { dateStyle: 'medium', timeStyle: 'short' }) : '')

/**
 * Field slice F4: one LOTO procedure on a phone. The machine and its photos, energy sources with their isolation
 * points, then the steps in order. Below: sign that you've read this revision, and, for people who run lockouts,
 * start one (or open the one running now).
 */
const FieldLotoProcedure = async ({ params }: { params: Promise<{ id: string }> }) => {
  const session = await fieldPage()
  const grant = requireFieldModule(session, '/loto', ['loto.view'])
  const { id } = await params
  const data = await loadFieldLotoProcedure(session, grant, id)

  if (!data) notFound()

  const { procedure } = data
  const content = effectiveLotoContent(procedure)
  const precautions = normalizePrecautions(procedure.precautions)
  const equipmentPhotos = data.photos.filter(photo => !photo.energy_source_id && photo.url)
  const photosFor = (sourceId: string) => data.photos.filter(photo => photo.energy_source_id === sourceId && photo.url)
  const approved = procedure.status === 'approved'

  return (
    <div className='flex flex-col gap-6'>
      <div>
        <Link href='/field/loto' className='text-primary inline-flex min-h-11 items-center gap-1 text-sm font-semibold'>
          <TbChevronLeft aria-hidden /> LOTO
        </Link>
        <h1 className='text-textPrimary text-2xl font-extrabold'>{procedure.forge_assets?.name || procedure.title}</h1>
        <p className='text-textSecondary text-sm'>
          {[procedure.forge_assets?.asset_number, procedure.procedure_number, `Rev ${procedure.revision_number || 1}`, procedure.forge_assets?.locations?.name].filter(Boolean).join(' · ')}
        </p>
        {!approved ? (
          <p className='mt-2 rounded-md bg-amber-50 p-3 text-sm font-semibold text-amber-900'>This procedure is not approved. Don&apos;t use it to lock out until it is.</p>
        ) : null}
      </div>

      {data.openLockout ? (
        <Link href={`/field/loto/lockouts/${data.openLockout.id}`} className='flex min-h-16 items-center gap-3 rounded-lg bg-red-600 p-4 text-white' data-testid='field-loto-open-lockout'>
          <TbLock className='shrink-0 text-3xl' aria-hidden />
          <div className='min-w-0 flex-1'>
            <p className='text-xs font-semibold uppercase tracking-wide'>Locked out · {LOCKOUT_STATUS_LABELS[data.openLockout.status as LockoutStatus] || data.openLockout.status}</p>
            <p className='font-bold'>{data.openLockout.number}: open the lockout</p>
          </div>
        </Link>
      ) : null}

      {equipmentPhotos.length ? (
        <section aria-label='Equipment photos' className='flex snap-x gap-3 overflow-x-auto pb-1'>
          {equipmentPhotos.map(photo => (
            <figure key={photo.id} className='w-[85%] shrink-0 snap-start sm:w-[60%]'>
              <LotoAnnotatedImage src={photo.url!} alt={photo.caption || 'Equipment'} annotations={photo.annotations} className='rounded-lg border' />
              {photo.caption ? <figcaption className='text-textSecondary mt-1 text-xs'>{photo.caption}</figcaption> : null}
            </figure>
          ))}
        </section>
      ) : null}

      {procedure.required_ppe || precautions.length || procedure.special_precautions ? (
        <section className='rounded-lg border border-amber-500/50 bg-amber-50 p-4 text-amber-950'>
          <h2 className='mb-2 flex items-center gap-2 font-bold'>
            <TbAlertTriangle aria-hidden /> Before you start
          </h2>
          {procedure.required_ppe ? <p className='text-sm'><strong>PPE:</strong> {procedure.required_ppe}</p> : null}
          {procedure.special_precautions ? <p className='mt-1 whitespace-pre-wrap text-sm'>{procedure.special_precautions}</p> : null}
          {precautions.length ? (
            <ul className='mt-2 list-disc pl-5 text-sm'>
              {precautions.map(item => (
                <li key={item.key}>{item.text}</li>
              ))}
            </ul>
          ) : null}
        </section>
      ) : null}

      <section aria-labelledby='field-loto-energy'>
        <h2 id='field-loto-energy' className='text-textPrimary mb-2 text-lg font-bold'>
          Energy sources ({data.energySources.length})
        </h2>
        <ol className='flex flex-col gap-3'>
          {data.energySources.map(source => (
            <li key={source.id} className='bg-backgroundPaper border-divider rounded-lg border p-3' data-field-energy={source.energy_code || source.source_name}>
              <div className='flex items-start gap-3'>
                <LotoEnergyBadge code={source.energy_code} energyType={source.energy_type} />
                <div className='min-w-0 flex-1 text-sm'>
                  <p className='text-textPrimary font-bold'>{source.source_name}{source.magnitude ? ` · ${source.magnitude}` : ''}</p>
                  <p><strong>Isolate at:</strong> {source.isolation_location}</p>
                  {source.isolation_device ? <p><strong>Device:</strong> {source.isolation_device}</p> : null}
                  {source.lockout_device ? <p><strong>Lock with:</strong> {source.lockout_device}</p> : null}
                  {source.stored_energy_method ? <p><strong>Stored energy:</strong> {source.stored_energy_method}</p> : null}
                  <p><strong>Verify:</strong> {source.verification_method}</p>
                </div>
              </div>
              {photosFor(source.id).map(photo => (
                <LotoAnnotatedImage key={photo.id} src={photo.url!} alt={photo.caption || source.source_name} annotations={photo.annotations} className='mt-3 rounded-md border' />
              ))}
            </li>
          ))}
        </ol>
      </section>

      <section aria-labelledby='field-loto-steps'>
        <h2 id='field-loto-steps' className='text-textPrimary mb-2 text-lg font-bold'>
          Steps
        </h2>
        <ol className='flex flex-col gap-3'>
          {data.steps.map((step, index) => (
            <li key={step.id} className='bg-backgroundPaper border-divider flex gap-3 rounded-lg border p-3' data-field-step={index + 1}>
              <span className='bg-primary flex size-9 shrink-0 items-center justify-center rounded-full text-base font-bold text-white'>{index + 1}</span>
              <div className='min-w-0 flex-1 text-sm'>
                <p className='text-textSecondary text-[11px] font-semibold uppercase tracking-wide'>{STEP_TYPES[step.step_type] || step.step_type}</p>
                <p className='text-textPrimary font-bold'>{step.title}</p>
                <p className='whitespace-pre-wrap'>{step.instructions}</p>
                {step.warning_text ? <p className='mt-1 rounded bg-red-50 p-2 font-semibold text-red-800'>{step.warning_text}</p> : null}
                {step.verification_instructions ? <p className='mt-1'><strong>Check:</strong> {step.verification_instructions}</p> : null}
              </div>
            </li>
          ))}
        </ol>
      </section>

      <details className='bg-backgroundPaper border-divider rounded-lg border p-3 text-sm'>
        <summary className='text-textPrimary min-h-11 cursor-pointer font-bold leading-[2.75rem]'>Shutdown, restore and restoration checks</summary>
        <h3 className='mt-2 font-semibold'>Shutdown sequence</h3>
        <ol className='list-decimal pl-5'>
          {content.shutdownSequence.map((item, index) => (
            <li key={index}>{item.description}</li>
          ))}
        </ol>
        <h3 className='mt-2 font-semibold'>Restore sequence</h3>
        <ol className='list-decimal pl-5'>
          {content.restoreSequence.map((item, index) => (
            <li key={index}>{item.description}</li>
          ))}
        </ol>
        <h3 className='mt-2 font-semibold'>Before return to service</h3>
        <ul className='list-disc pl-5'>
          {content.restorationChecks.map(item => (
            <li key={item.key}>{item.label}</li>
          ))}
        </ul>
      </details>

      {approved ? (
        <section aria-labelledby='field-loto-sign' className='bg-backgroundPaper border-divider flex flex-col gap-3 rounded-lg border p-4'>
          <h2 id='field-loto-sign' className='text-textPrimary text-lg font-bold'>
            Your sign-off
          </h2>
          {data.signedAt ? (
            <div data-testid='field-loto-signed'>
              <p className='text-sm font-semibold text-green-800'>You signed Rev {procedure.revision_number || 1} on {when(data.signedAt)}.</p>
              {data.signatureImage ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img src={data.signatureImage} alt='Your signature' className='mt-2 h-16 rounded border bg-white' />
              ) : null}
            </div>
          ) : (
            <>
              {data.previousRevisionSigned ? <p className='text-sm font-semibold text-amber-800'>The procedure has changed since you last signed it. Read it again and sign this revision.</p> : null}
              <FieldSignBlock kind='loto' id={procedure.id} statement='I have read this lockout/tagout procedure and understand how to isolate and verify each energy source on this machine.' />
            </>
          )}
          {data.policyForm ? (
            <Link href={`/forms/fill/${data.policyForm.id}`} className='text-primary min-h-11 text-sm font-semibold leading-[2.75rem]'>
              Sign the company LOTO policy ({data.policyForm.title})
            </Link>
          ) : null}
        </section>
      ) : null}

      {approved && data.canExecute && !data.openLockout ? (
        <section aria-label='Start a lockout'>
          <FieldLotoStart procedureId={procedure.id} personnel={data.holders.options} trainingRequired={data.holders.trainingRequired} reviewOverdue={data.reviewOverdue} />
        </section>
      ) : null}

      {data.recentLockouts.length ? (
        <section aria-labelledby='field-loto-history'>
          <h2 id='field-loto-history' className='text-textPrimary mb-2 text-lg font-bold'>
            Recent lockouts
          </h2>
          <ul className='flex flex-col gap-1 text-sm'>
            {data.recentLockouts.map((row: any) => (
              <li key={row.id}>
                <Link href={`/field/loto/lockouts/${row.id}`} className='text-primary min-h-11 leading-[2.75rem]'>
                  {row.lockout_number || 'Lockout'} · {LOCKOUT_STATUS_LABELS[row.status as LockoutStatus] || row.status} · {when(row.completed_at || row.canceled_at || row.started_at)}
                </Link>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
    </div>
  )
}

export default FieldLotoProcedure
