import type { Metadata } from 'next'
import Link from 'next/link'
import { notFound } from 'next/navigation'

import PrintButton from '@/components/common/PrintButton'
import { formatWhen } from '@/components/permits/format'
import { companyTimeZone, loadInspection, loadMachine, locationNames, machineRights, rightsAt, userNameMap } from '@/lib/forgeMachineAccess'
import { formatDate, INSPECTION_KIND_LABELS, MACHINE_TYPES } from '@/lib/forgeMachineRules'
import { requireTenantPermission } from '@/lib/forgeTenantAuth'

export const metadata: Metadata = { title: 'Machine inspection' }

const PRINT_CSS = `@page { size: letter; margin: 0.5in; }
@media print {
  body * { visibility: hidden !important; }
  [data-inspection-print], [data-inspection-print] * { visibility: visible !important; }
  [data-inspection-print] { position: absolute; inset: 0 auto auto 0; width: 100%; max-width: none; padding: 0; border: 0; box-shadow: none; color: #111827; background: #fff; font-size: 10pt; }
  [data-print-hide] { display: none !important; }
  [data-inspection-print] section { break-inside: avoid; }
}
[data-inspection-print] table { width: 100%; border-collapse: collapse; }
[data-inspection-print] th, [data-inspection-print] td { border: 1px solid #9ca3af; padding: 3px 6px; text-align: left; vertical-align: top; }`

const ANSWERS: Record<string, string> = { ok: 'OK', defect: 'DEFECT', na: 'N/A' }

/** Port slice 21: one machine inspection (checklist and safeguards as answered), read-only, laid out to print. */
const InspectionViewPage = async ({ params }: { params: Promise<{ inspectionId: string }> }) => {
  const { inspectionId } = await params
  const context = await requireTenantPermission('machines.view')
  const organizationId = context.activeOrganization.id
  const rights = await machineRights(organizationId, context.user.id, context.access)
  const inspection = await loadInspection(organizationId, inspectionId)

  if (!inspection) notFound()
  const machine = await loadMachine(organizationId, rights, inspection.machine_id)

  if (!machine && !rightsAt(rights, inspection.location_id).view) notFound()

  const [timeZone, locations, users] = await Promise.all([companyTimeZone(organizationId), locationNames(organizationId), userNameMap([inspection.performed_by_user_id])])

  const answers = (Array.isArray(inspection.answers) ? inspection.answers : []) as { item_id?: string; safeguard_id?: string; label: string; critical: boolean; answer: string; note: string | null }[]

  const checklist = answers.filter(answer => !answer.safeguard_id)
  const guards = answers.filter(answer => answer.safeguard_id)
  const defects = answers.filter(answer => answer.answer === 'defect')
  const pass = inspection.result === 'pass'
  const thing = inspection.kind === 'periodic' ? 'Periodic inspection' : 'Pre-use inspection'

  const table = (rows: typeof answers, name: string) => (
    <table data-inspection-answers={name}>
      <thead>
        <tr>
          <th>{name === 'safeguards' ? 'Safeguard' : 'Item'}</th>
          <th className='w-20'>Answer</th>
          <th className='w-1/3'>Note</th>
        </tr>
      </thead>
      <tbody>
        {rows.map(answer => (
          <tr key={answer.item_id || answer.safeguard_id} data-inspection-answer={answer.label}>
            <td>
              {answer.label}
              {answer.critical ? ' (critical)' : ''}
            </td>
            <td className={answer.answer === 'defect' ? 'text-error font-semibold' : ''}>{ANSWERS[answer.answer] || answer.answer}</td>
            <td>{answer.note || ''}</td>
          </tr>
        ))}
      </tbody>
    </table>
  )

  return (
    <div className='flex flex-col gap-4'>
      <style>{PRINT_CSS}</style>
      <div className='flex flex-wrap items-center gap-3' data-print-hide>
        <Link href={machine ? '/machines/' + machine.id : '/machines/inspections'} className='text-primary text-sm hover:underline'>
          ← {machine ? machine.asset.name : 'Inspections'}
        </Link>
        <PrintButton />
      </div>
      <div
        className={'rounded-md border-2 p-4 ' + (pass ? 'border-success text-success bg-success/10' : 'border-error text-error bg-error/10')}
        data-print-hide
        data-inspection-outcome={pass ? 'pass' : inspection.took_out_of_service ? 'out-of-service' : 'fail'}
      >
        <p className='text-lg font-bold'>
          {pass
            ? `${thing} passed.`
            : inspection.took_out_of_service
              ? `${thing} failed. The machine was taken out of service. Do not use it.`
              : `${thing} found ${defects.length} defect${defects.length === 1 ? '' : 's'}.`}
        </p>
      </div>
      <article className='bg-background mx-auto flex w-full max-w-4xl flex-col gap-4 rounded-md border p-6 text-sm' data-inspection-print>
        <header className='flex flex-wrap items-start justify-between gap-2 border-b pb-2'>
          <div>
            <p className='text-xs uppercase'>{context.activeOrganization.name}</p>
            <h1 className='text-2xl font-bold'>Machine {INSPECTION_KIND_LABELS[inspection.kind as 'pre_use' | 'periodic'] || 'Inspection'}</h1>
            <p className='text-lg font-semibold'>{machine ? `${machine.asset.asset_number} ${machine.asset.name}` : 'Machine'}</p>
            {machine ? <p className='text-xs'>{MACHINE_TYPES[machine.machine_type] || machine.machine_type}</p> : null}
          </div>
          <p className='text-right text-xs'>
            Printed {formatWhen(new Date(), timeZone)}
            <br />
            OSHA 1910.212{machine?.machine_type === 'mechanical_power_press' ? ' / 1910.217(e)' : ''}
          </p>
        </header>
        <section>
          <table>
            <tbody>
              <tr>
                <th className='w-1/3'>Inspected on</th>
                <td data-inspection-date>{formatDate(inspection.inspected_on)}</td>
              </tr>
              <tr>
                <th>Inspector</th>
                <td data-inspection-inspector>{inspection.inspector_name}</td>
              </tr>
              <tr>
                <th>Recorded</th>
                <td>
                  {users.get(inspection.performed_by_user_id) || ''} {formatWhen(inspection.performed_at, timeZone)}
                  {inspection.source === 'qr_scan' ? ' (QR scan)' : ''}
                </td>
              </tr>
              <tr>
                <th>Location</th>
                <td>{locations.get(inspection.location_id || '') || ''}</td>
              </tr>
              <tr>
                <th>Result</th>
                <td data-inspection-print-result className='font-semibold'>
                  {pass ? 'PASS' : 'FAIL'}
                  {inspection.took_out_of_service ? ': taken out of service' : ''}
                </td>
              </tr>
            </tbody>
          </table>
        </section>
        <section>{table(checklist, 'checklist')}</section>
        {guards.length ? <section>{table(guards, 'safeguards')}</section> : null}
        {inspection.notes ? (
          <section>
            <h2 className='mb-1 font-semibold'>Notes</h2>
            <p className='whitespace-pre-wrap'>{inspection.notes}</p>
          </section>
        ) : null}
        <section>
          <table>
            <tbody>
              <tr>
                <th className='w-1/3'>Inspector signature</th>
                <td className='h-10' />
              </tr>
            </tbody>
          </table>
        </section>
      </article>
    </div>
  )
}

export default InspectionViewPage
