import Link from 'next/link'
import { notFound } from 'next/navigation'
import type { Metadata } from 'next'

import PrintButton from '@/components/common/PrintButton'
import { CONTROL_TYPE_LABELS, isControlType, sortControlsByHierarchy } from '@/lib/forgeJsaGenerator'
import { loadExecution, loadJsa } from '@/lib/forgeJsa'
import { getEffectiveLookup } from '@/lib/forgeLookups'
import { getRiskMatrix } from '@/lib/forgeRiskMatrix'
import { requireTenantPermission } from '@/lib/forgeTenantAuth'
import { riskBandClass } from '../../riskBand'

export const metadata: Metadata = { title: 'Print JSA' }

// Print only the sheet: hide the app shell and controls, keep table rows together.
const PRINT_CSS = `@media print {
  @page { size: letter landscape; margin: 0.4in; }
  body * { visibility: hidden !important; }
  [data-jsa-print], [data-jsa-print] * { visibility: visible !important; }
  [data-jsa-print] { position: absolute; inset: 0 auto auto 0; width: 100%; padding: 0; font-size: 10.5px; }
  [data-print-hide] { display: none !important; }
  tr, .jsa-keep { break-inside: avoid; }
  thead { display: table-header-group; }
}`

const formatDate = (value: unknown) => {
  if (!value) return ''
  const date = new Date(String(value))

  
return Number.isNaN(date.getTime()) ? '' : date.toLocaleDateString('en-US', { year: 'numeric', month: 'short', day: 'numeric' })
}

const formatDateTime = (value: unknown) => {
  if (!value) return ''
  const date = new Date(String(value))

  
return Number.isNaN(date.getTime()) ? '' : date.toLocaleString('en-US', { dateStyle: 'medium', timeStyle: 'short' })
}

const personName = (person: any) =>
  person ? [person.first_name, person.last_name].filter(Boolean).join(' ') + (person.employee_number ? ' (' + person.employee_number + ')' : '') : ''

const PrintJsaPage = async ({
  params,
  searchParams
}: {
  params: Promise<{ id: string }>
  searchParams: Promise<{ execution?: string }>
}) => {
  const context = await requireTenantPermission('jsa_jha.view')
  const [{ id }, query] = await Promise.all([params, searchParams])
  const organizationId = context.activeOrganization.id

  const [detail, statusLookup, categoryLookup] = await Promise.all([
    loadJsa({ organizationId, jsaId: id, userId: context.user.id, permission: context.permission }),
    getEffectiveLookup({ organizationId, lookupKey: 'jsa_jha.status' }),
    getEffectiveLookup({ organizationId, lookupKey: 'jsa_jha.hazard_category' })
  ])

  if (!detail) notFound()

  const record = detail.jsa as any
  const matrix = record.risk_matrix_id ? await getRiskMatrix(record.risk_matrix_id) : null
  const bandLabel = (key: string | null) => matrix?.bands.find(band => band.band_key === key)?.label || key || ''

  const levelLabel = (rows: Array<{ level_key: string; label: string }> | undefined, key: string | null) =>
    rows?.find(row => row.level_key === key)?.label || key || ''

  const statusLabel = statusLookup.options.find(option => option.key === record.status)?.label || record.status
  const categoryLabel = (key: string | null) => categoryLookup.options.find(option => option.key === key)?.label || key || ''

  // Optional: fill the sign-off table from one execution of this JSA (crew + acknowledgments).
  const executionId =
    query.execution && detail.executions.some(execution => execution.id === query.execution) ? query.execution : null

  const execution = executionId
    ? await loadExecution({ organizationId, executionId, userId: context.user.id, permission: context.permission })
    : null

  const crew = execution?.participants || []
  const blankRows = Math.max(0, 10 - crew.length)
  const isDraft = record.status !== 'active' && record.status !== 'approved'

  return (
    <div data-jsa-print className='mx-auto flex max-w-6xl flex-col gap-4 text-sm'>
      <style>{PRINT_CSS}</style>

      <div data-print-hide className='flex flex-wrap items-center gap-3'>
        <PrintButton />
        <Link className='text-primary underline' href={'/jsas/' + record.id}>
          Back to JSA
        </Link>
        {detail.executions.length ? (
          <form className='flex items-center gap-2' action=''>
            <label htmlFor='execution' className='text-textSecondary'>
              Sign-off sheet for
            </label>
            <select
              id='execution'
              name='execution'
              defaultValue={executionId || ''}
              className='border-input bg-card h-[34px] rounded-md border px-2'
            >
              <option value=''>Blank crew sheet</option>
              {detail.executions.map(item => (
                <option key={item.id} value={item.id}>
                  {item.execution_number} ({item.status})
                </option>
              ))}
            </select>
            <button type='submit' className='text-primary underline'>
              Show
            </button>
          </form>
        ) : null}
        <span className='text-textSecondary text-xs'>Use your browser&apos;s print dialog to save as PDF.</span>
      </div>

      {isDraft ? (
        <p className='jsa-keep rounded border border-amber-400 bg-amber-50 px-3 py-2 font-semibold text-amber-900 print:bg-transparent' data-testid='jsa-print-draft'>
          {statusLabel.toUpperCase()}: this JSA has not been approved for use.
        </p>
      ) : null}

      <header className='jsa-keep flex flex-wrap items-start justify-between gap-3 border-b pb-3'>
        <div>
          <p className='text-textSecondary text-xs'>{context.activeOrganization.name} · Job Safety Analysis</p>
          <h1 className='text-xl font-bold' data-testid='jsa-print-title'>
            {record.title}
          </h1>
          {record.description ? <p className='mt-1 max-w-3xl whitespace-pre-wrap'>{record.description}</p> : null}
        </div>
        <div className='text-right text-xs'>
          <p className='font-semibold'>{record.jsa_number}</p>
          <p>
            Version {record.version} · {statusLabel}
          </p>
          <p>Printed {formatDateTime(new Date().toISOString())}</p>
        </div>
      </header>

      <dl className='jsa-keep grid grid-cols-2 gap-x-6 gap-y-1 text-xs md:grid-cols-4'>
        <div>
          <dt className='font-semibold'>Task</dt>
          <dd>{record.task_name || '—'}</dd>
        </div>
        <div>
          <dt className='font-semibold'>Job title / crew</dt>
          <dd>{record.job_title || '—'}</dd>
        </div>
        <div>
          <dt className='font-semibold'>Location</dt>
          <dd>{record.locations?.name || '—'}</dd>
        </div>
        <div>
          <dt className='font-semibold'>Work area</dt>
          <dd>{record.work_area || '—'}</dd>
        </div>
        <div>
          <dt className='font-semibold'>Division</dt>
          <dd>{record.divisions?.name || '—'}</dd>
        </div>
        <div>
          <dt className='font-semibold'>Prepared by</dt>
          <dd>{personName(record.forge_personnel) || '—'}</dd>
        </div>
        <div>
          <dt className='font-semibold'>Approved</dt>
          <dd>{record.approved_at ? formatDate(record.approved_at) : '—'}</dd>
        </div>
        <div>
          <dt className='font-semibold'>Effective / review due</dt>
          <dd>
            {formatDate(record.effective_at) || '—'} / {formatDate(record.review_due_at) || '—'}
          </dd>
        </div>
      </dl>

      <table className='w-full border-collapse text-xs' data-testid='jsa-print-table'>
        <thead>
          <tr className='bg-muted print:bg-transparent'>
            <th className='w-[22%] border p-2 text-left'>Job step</th>
            <th className='w-[30%] border p-2 text-left'>Hazard and initial risk</th>
            <th className='border p-2 text-left'>Controls (most effective first)</th>
            <th className='w-[11%] border p-2 text-left'>Residual risk</th>
          </tr>
        </thead>
        <tbody>
          {detail.steps.flatMap(step => {
            const hazards = detail.hazards.filter(hazard => hazard.step_id === step.id)
            const rows = hazards.length ? hazards : [null]

            
return rows.map((hazard, index) => {
              const controls = hazard
                ? sortControlsByHierarchy(
                    detail.controls
                      .filter(control => control.hazard_id === hazard.id)
                      .map(control => ({ ...control, type: isControlType(control.control_type) ? control.control_type : 'other' }))
                  )
                : []

              
return (
                <tr key={step.id + '-' + (hazard?.id || 'none')} className='align-top'>
                  {index === 0 ? (
                    <td className='border p-2 font-medium' rowSpan={rows.length}>
                      {step.step_number}. {step.title}
                      {step.description ? <p className='text-textSecondary mt-1 font-normal'>{step.description}</p> : null}
                    </td>
                  ) : null}
                  <td className='border p-2'>
                    {hazard ? (
                      <>
                        <p>{hazard.hazard_description}</p>
                        <p className='mt-1 flex flex-wrap items-center gap-1'>
                          {hazard.category_key ? <span className='text-textSecondary'>{categoryLabel(hazard.category_key)} ·</span> : null}
                          <span className={'rounded border px-1 font-semibold ' + riskBandClass(hazard.risk_band_key)}>
                            {bandLabel(hazard.risk_band_key)} {hazard.risk_score ?? ''}
                          </span>
                          <span className='text-textSecondary'>
                            ({levelLabel(matrix?.likelihoodLevels, hazard.likelihood_key)} × {levelLabel(matrix?.severityLevels, hazard.severity_key)})
                          </span>
                        </p>
                      </>
                    ) : (
                      <span className='text-textSecondary'>No hazards recorded</span>
                    )}
                  </td>
                  <td className='border p-2'>
                    {controls.length ? (
                      <ul className='space-y-0.5'>
                        {controls.map(control => (
                          <li key={control.id}>
                            <span className='font-semibold'>{CONTROL_TYPE_LABELS[control.type]}:</span> {control.title}
                          </li>
                        ))}
                      </ul>
                    ) : (
                      <span className='text-textSecondary'>—</span>
                    )}
                  </td>
                  <td className='border p-2'>
                    {hazard?.residual_band_key ? (
                      <span className={'rounded border px-1 font-semibold ' + riskBandClass(hazard.residual_band_key)}>
                        {bandLabel(hazard.residual_band_key)} {hazard.residual_score ?? ''}
                      </span>
                    ) : (
                      <span className='text-textSecondary'>Not rated</span>
                    )}
                  </td>
                </tr>
              )
            })
          })}
        </tbody>
      </table>

      <section className='jsa-keep grid gap-4 md:grid-cols-2'>
        <div>
          <h2 className='font-semibold'>Required PPE</h2>
          {detail.ppeItems.length ? (
            <ul className='mt-1 grid grid-cols-2 gap-x-4 text-xs' data-testid='jsa-print-ppe'>
              {detail.ppeItems.map(item => (
                <li key={item.id}>
                  ☐ {item.label}
                  {item.required ? '' : ' (if needed)'}
                </li>
              ))}
            </ul>
          ) : (
            <p className='text-textSecondary text-xs'>None listed.</p>
          )}
        </div>
        <div>
          <h2 className='font-semibold'>Required training</h2>
          {detail.trainingRequirements.length ? (
            <ul className='mt-1 text-xs'>
              {detail.trainingRequirements.map(item => (
                <li key={item.id}>
                  ☐ {(item as any).forge_training_courses?.title || 'Course'}
                  {(item as any).forge_training_courses?.course_code ? ' (' + (item as any).forge_training_courses.course_code + ')' : ''}
                </li>
              ))}
            </ul>
          ) : (
            <p className='text-textSecondary text-xs'>None listed.</p>
          )}
        </div>
      </section>

      <section className='jsa-keep'>
        <h2 className='font-semibold'>
          Crew acknowledgment
          {execution ? ' · ' + execution.execution.execution_number + ' ' + formatDate(execution.execution.started_at || execution.execution.created_at) : ''}
        </h2>
        <p className='text-textSecondary text-xs'>
          By signing, I confirm this JSA was reviewed with me before work started, I understand the hazards and controls, and I will
          stop work if conditions change.
        </p>
        <table className='mt-2 w-full border-collapse text-xs' data-testid='jsa-print-signoff'>
          <thead>
            <tr>
              <th className='w-[32%] border p-2 text-left'>Name</th>
              <th className='w-[12%] border p-2 text-left'>Role</th>
              <th className='border p-2 text-left'>Signature</th>
              <th className='w-[20%] border p-2 text-left'>Date / time</th>
            </tr>
          </thead>
          <tbody>
            {crew.map(participant => (
              <tr key={participant.id} className='h-8'>
                <td className='border p-2'>{personName((participant as any).forge_personnel)}</td>
                <td className='border p-2 capitalize'>{participant.role}</td>
                <td className='border p-2'>
                  {participant.acknowledged_at ? <span className='text-textSecondary'>Acknowledged electronically in Forge</span> : null}
                </td>
                <td className='border p-2'>{formatDateTime(participant.acknowledged_at)}</td>
              </tr>
            ))}
            {Array.from({ length: blankRows }).map((_, index) => (
              <tr key={'blank-' + index} className='h-8'>
                <td className='border p-2' />
                <td className='border p-2' />
                <td className='border p-2' />
                <td className='border p-2' />
              </tr>
            ))}
          </tbody>
        </table>
      </section>

      <section className='jsa-keep grid grid-cols-1 gap-6 pt-2 text-xs sm:grid-cols-2'>
        <div className='border-t pt-1'>Supervisor name, signature and date</div>
        <div className='border-t pt-1'>Reviewed by (safety), signature and date</div>
      </section>

      <footer className='text-textSecondary border-t pt-2 text-[10px]'>
        Printed from Forge Industrial Safety. Printed copies are uncontrolled; check Forge for the current version before use.
      </footer>
    </div>
  )
}

export default PrintJsaPage
