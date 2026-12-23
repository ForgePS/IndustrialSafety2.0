import type { Metadata } from 'next'
import Link from 'next/link'
import { notFound } from 'next/navigation'
import { TbChevronRight, TbQrcode } from 'react-icons/tb'

import FieldServiceStatusForm from '@/components/field/FieldServiceStatusForm'
import { fieldPage } from '@/lib/forgeField'
import { equipmentModuleLinks } from '@/lib/forgeFieldModules'
import { loadFieldEquipment } from '@/lib/forgeFieldPlaces'
import { EQUIPMENT_STATUS_LABELS, fieldProblemPath, serviceChangeFor } from '@/lib/forgeFieldRules'
import { ASSET_STATUS_SOURCE_LABELS } from '@/lib/forgeQrDestination'
import { isUuid, scanPath } from '@/lib/forgeScanRules'

export const metadata: Metadata = { title: 'Equipment' }

const day = (value: string | null | undefined) =>
  value ? new Date(value).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' }) : ''

const Section = ({ title, children, testId }: { title: string; children: React.ReactNode; testId?: string }) => (
  <section className='flex flex-col gap-2' data-testid={testId}>
    <h2 className='text-textPrimary text-lg font-bold'>{title}</h2>
    {children}
  </section>
)

const rowClass = 'hover:bg-actionHover flex min-h-14 items-center gap-3 px-4 py-3'
const listClass = 'bg-backgroundPaper divide-divider border-divider divide-y overflow-hidden rounded-lg border'

/**
 * Field slice F2: one piece of equipment. Its status (red when out of service, with the reason), the service change
 * the person may make, its QR codes' scan menus, approved LOTO procedures, open issues, recent inspections and status
 * history. The full asset record stays on the full site.
 */
const FieldEquipmentPage = async ({ params }: { params: Promise<{ id: string }> }) => {
  const session = await fieldPage()
  const { id } = await params

  if (!isUuid(id)) notFound()

  const equipment = await loadFieldEquipment(session, id)

  if (!equipment) notFound()

  const { asset } = equipment
  const checks = await equipmentModuleLinks(session, asset.id)
  const outOfService = asset.status === 'out_of_service'
  const change = serviceChangeFor(asset.status)

  return (
    <div className='flex flex-col gap-6'>
      <header className={'rounded-lg p-4 text-white ' + (outOfService ? 'bg-red-600' : 'bg-slate-800')} data-testid='field-equipment-header' data-status={asset.status}>
        <p className='text-xs font-semibold uppercase tracking-wide opacity-90'>{[asset.asset_number, asset.asset_type, asset.locations?.name].filter(Boolean).join(' · ')}</p>
        <h1 className='text-2xl font-extrabold'>{asset.name}</h1>
        <p className='mt-2 inline-block rounded bg-white/20 px-2 py-0.5 text-sm font-bold'>
          {outOfService ? 'OUT OF SERVICE — DO NOT USE' : EQUIPMENT_STATUS_LABELS[asset.status] || asset.status}
        </p>
        {equipment.outOfServiceReason ? <p className='mt-2 text-sm font-semibold'>{equipment.outOfServiceReason}</p> : null}
        {[asset.manufacturer, asset.model, asset.serial_number ? `S/N ${asset.serial_number}` : null].some(Boolean) ? (
          <p className='mt-2 text-sm opacity-90'>{[asset.manufacturer, asset.model, asset.serial_number ? `S/N ${asset.serial_number}` : null].filter(Boolean).join(' · ')}</p>
        ) : null}
      </header>

      {equipment.canChangeService && change ? <FieldServiceStatusForm assetId={asset.id} to={change} /> : null}

      {asset.status !== 'retired' && equipment.canReportProblem ? (
        <Link href={fieldProblemPath({ assetId: asset.id })} className='border-primary text-primary flex min-h-12 items-center justify-center rounded-lg border-2 px-4 font-bold' data-testid='field-equipment-problem'>
          Report a problem
        </Link>
      ) : null}

      {checks.length ? (
        <Section title='Checks' testId='field-equipment-checks'>
          <ul className={listClass}>
            {checks.map(check => (
              <li key={check.key}>
                <Link href={check.href} className={rowClass} data-equipment-check={check.key}>
                  <div className='min-w-0 flex-1'>
                    <p className='text-textPrimary font-semibold'>{check.label}</p>
                    <p className='text-textSecondary text-sm'>{check.detail}</p>
                  </div>
                  <TbChevronRight className='text-textSecondary shrink-0 text-xl' aria-hidden />
                </Link>
              </li>
            ))}
          </ul>
        </Section>
      ) : null}

      {equipment.qrCodes.length ? (
        <Section title='Scan menu' testId='field-equipment-qr'>
          <ul className={listClass}>
            {equipment.qrCodes.map(qr => (
              <li key={qr.id}>
                <Link href={scanPath(qr.token)} className={rowClass}>
                  <TbQrcode className='text-textSecondary shrink-0 text-2xl' aria-hidden />
                  <div className='min-w-0 flex-1'>
                    <p className='text-textPrimary font-semibold'>Inspect, report an issue and more</p>
                    <p className='text-textSecondary text-sm'>{[qr.qr_number, qr.name].filter(Boolean).join(' · ')}</p>
                  </div>
                  <TbChevronRight className='text-textSecondary shrink-0 text-xl' aria-hidden />
                </Link>
              </li>
            ))}
          </ul>
        </Section>
      ) : null}

      {equipment.procedures && equipment.procedures.length ? (
        <Section title='Lockout / Tagout' testId='field-equipment-loto'>
          <ul className={listClass}>
            {equipment.procedures.map((procedure: any) => (
              <li key={procedure.id}>
                <Link href={`/loto/${procedure.id}`} className={rowClass}>
                  <div className='min-w-0 flex-1'>
                    <p className='text-textPrimary truncate font-semibold'>{procedure.title}</p>
                    <p className='text-textSecondary text-sm'>{[procedure.procedure_number, procedure.revision_number ? `Rev ${procedure.revision_number}` : null].filter(Boolean).join(' · ')}</p>
                  </div>
                  <TbChevronRight className='text-textSecondary shrink-0 text-xl' aria-hidden />
                </Link>
              </li>
            ))}
          </ul>
        </Section>
      ) : null}

      <Section title='Open issues' testId='field-equipment-issues'>
        {equipment.issues.length ? (
          <ul className={listClass}>
            {equipment.issues.map((issue: any) => (
              <li key={issue.id}>
                <Link href={`/corrective-actions/${issue.action.id}`} className={rowClass}>
                  <div className='min-w-0 flex-1'>
                    <p className='text-textPrimary truncate font-semibold'>{issue.title}</p>
                    <p className='text-textSecondary text-sm'>
                      {[issue.action.action_number, issue.immediate_hazard ? 'Immediate hazard' : `${issue.priority} priority`, `reported ${day(issue.created_at)}`].join(' · ')}
                    </p>
                  </div>
                  <TbChevronRight className='text-textSecondary shrink-0 text-xl' aria-hidden />
                </Link>
              </li>
            ))}
          </ul>
        ) : (
          <p className='text-textSecondary text-sm'>No open issues reported from a scan.</p>
        )}
      </Section>

      {equipment.inspections ? (
        <Section title='Recent inspections' testId='field-equipment-inspections'>
          {equipment.inspections.length ? (
            <ul className={listClass}>
              {equipment.inspections.map((inspection: any) => (
                <li key={inspection.id}>
                  <Link href={`/inspections/${inspection.id}`} className={rowClass}>
                    <div className='min-w-0 flex-1'>
                      <p className='text-textPrimary truncate font-semibold'>{inspection.template_name_snapshot || 'Inspection'}</p>
                      <p className='text-textSecondary text-sm'>{[inspection.inspection_number, day(inspection.inspection_date), inspection.result || inspection.status.replace(/_/g, ' ')].filter(Boolean).join(' · ')}</p>
                    </div>
                    <TbChevronRight className='text-textSecondary shrink-0 text-xl' aria-hidden />
                  </Link>
                </li>
              ))}
            </ul>
          ) : (
            <p className='text-textSecondary text-sm'>No inspections of this equipment yet.</p>
          )}
        </Section>
      ) : null}

      <Section title='Service history' testId='field-equipment-history'>
        {equipment.history.length ? (
          <ul className={listClass}>
            {equipment.history.map((row: any) => (
              <li key={row.id} className='px-4 py-3'>
                <p className='text-textPrimary font-semibold'>
                  {EQUIPMENT_STATUS_LABELS[row.from_status] || row.from_status || 'New'} → {EQUIPMENT_STATUS_LABELS[row.to_status] || row.to_status}
                </p>
                <p className='text-textSecondary text-sm'>
                  {[day(row.changed_at), row.actor_name, ASSET_STATUS_SOURCE_LABELS[row.source] || row.source, row.reason].filter(Boolean).join(' · ')}
                </p>
              </li>
            ))}
          </ul>
        ) : (
          <p className='text-textSecondary text-sm'>No status changes recorded.</p>
        )}
      </Section>

      <Link href={`/assets/${asset.id}`} className='text-primary min-h-11 py-2 text-sm font-semibold'>
        Full equipment record on the full site
      </Link>
    </div>
  )
}

export default FieldEquipmentPage
