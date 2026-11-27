import type { Metadata } from 'next'
import Link from 'next/link'
import { notFound } from 'next/navigation'

import PrintButton from '@/components/common/PrintButton'
import { companyTimeZone, listDamage, listRackInspections, loadRack, loadRackInspection, locationNames, rightsAt, userNameMap } from '@/lib/forgeWarehouseAccess'
import { COMPONENT_LABELS, formatDate, MEASUREMENT_KIND_LABELS, RACK_TYPE_LABELS, SEVERITY_SHORT, todayIn, WAREHOUSE_RACK_CHECKLIST } from '@/lib/forgeWarehouseRules'
import type { Component, MeasurementKind, RackType } from '@/lib/forgeWarehouseRules'
import { warehousePage } from '@/lib/forgeWarehouseServer'

export const metadata: Metadata = { title: 'Rack inspection record' }

const PRINT_CSS = `@page { size: letter portrait; margin: 0.5in; }
@media print {
  body * { visibility: hidden !important; }
  [data-rack-print], [data-rack-print] * { visibility: visible !important; }
  [data-rack-print] { position: absolute; inset: 0 auto auto 0; width: 100%; color: #111827; background: #fff; font-size: 10pt; }
  [data-print-hide] { display: none !important; }
}
[data-rack-print] table { width: 100%; border-collapse: collapse; }
[data-rack-print] th, [data-rack-print] td { border: 1px solid #9ca3af; padding: 3px 6px; text-align: left; vertical-align: top; }`

const ANSWER: Record<string, string> = { yes: 'Yes', no: 'No', na: 'N/A' }

/** Port slice 24: one rack inspection laid out for printing: the rack, the checklist answers, the damage found and sign-off lines. */
const RackInspectionPrintPage = async ({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ inspection?: string }> }) => {
  const { id } = await params
  const { inspection: inspectionId } = await searchParams
  const page = await warehousePage()
  const rack = await loadRack(page.organizationId, id)

  if (!rack || !rightsAt(page.rights, rack.location_id).view) notFound()
  const inspection = inspectionId ? await loadRackInspection(page.organizationId, inspectionId) : (await listRackInspections(page.organizationId, rack.id, 1))[0] || null

  if (!inspection || inspection.rack_id !== rack.id) notFound()
  const [damage, locations, timeZone] = await Promise.all([listDamage({ organizationId: page.organizationId, rackIds: [rack.id] }), locationNames(page.organizationId), companyTimeZone(page.organizationId)])
  const found = damage.filter(item => item.inspection_id === inspection.id)
  const names = await userNameMap([inspection.inspector_user_id])

  return (
    <div className='flex flex-col gap-4'>
      <style>{PRINT_CSS}</style>
      <div className='flex flex-wrap items-center gap-3' data-print-hide>
        <Link href={'/warehouse/racks/' + rack.id} className='text-primary text-sm hover:underline'>
          ← {rack.rack_number}
        </Link>
        <PrintButton />
      </div>
      <div data-rack-print className='flex flex-col gap-4'>
        <header>
          <p className='text-sm'>{page.organizationName}</p>
          <h1 className='text-2xl font-bold'>{inspection.kind === 'expert' ? 'Expert' : 'Internal'} rack inspection</h1>
          <p className='text-sm'>
            {rack.rack_number} · {rack.label} · {RACK_TYPE_LABELS[rack.rack_type as RackType] || rack.rack_type} · {locations.get(rack.location_id) || ''}
          </p>
          <p className='text-sm'>
            Inspected {formatDate(inspection.inspected_on)} by {inspection.inspector_name || names.get(inspection.inspector_user_id) || 'Unknown'} · Capacity per beam level{' '}
            {rack.beam_capacity_lb ? `${rack.beam_capacity_lb} lb` : 'not recorded'}
            {rack.bay_capacity_lb ? `, per bay ${rack.bay_capacity_lb} lb` : ''}
          </p>
        </header>
        <section>
          <h2 className='mb-1 font-semibold'>Checklist</h2>
          <table>
            <thead>
              <tr>
                <th>Item</th>
                <th>Reference</th>
                <th>Answer</th>
              </tr>
            </thead>
            <tbody>
              {WAREHOUSE_RACK_CHECKLIST.map(item => (
                <tr key={item.key}>
                  <td>{item.label}</td>
                  <td>{item.cite}</td>
                  <td>{ANSWER[inspection.checklist?.[item.key]] || '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
        <section>
          <h2 className='mb-1 font-semibold'>Damage found ({found.length})</h2>
          {found.length ? (
            <table>
              <thead>
                <tr>
                  <th>Grade</th>
                  <th>Where</th>
                  <th>Part</th>
                  <th>Measured</th>
                  <th>Description</th>
                  <th>Repair by</th>
                </tr>
              </thead>
              <tbody>
                {found.map(item => (
                  <tr key={item.id}>
                    <td>{SEVERITY_SHORT[item.severity]}</td>
                    <td>{[item.bay ? 'Bay ' + item.bay : '', item.level ? 'Level ' + item.level : ''].filter(Boolean).join(', ')}</td>
                    <td>{COMPONENT_LABELS[item.component as Component] || item.component}</td>
                    <td>{item.measurement_kind !== 'none' ? `${MEASUREMENT_KIND_LABELS[item.measurement_kind as MeasurementKind]}: ${item.measurement_mm} mm` : ''}</td>
                    <td>{item.description}</td>
                    <td>{item.severity === 'red' ? 'Offload now' : formatDate(item.repair_due_on)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : (
            <p className='text-sm'>No damage found.</p>
          )}
        </section>
        {inspection.notes ? (
          <section>
            <h2 className='mb-1 font-semibold'>Notes</h2>
            <p className='text-sm whitespace-pre-wrap'>{inspection.notes}</p>
          </section>
        ) : null}
        <section className='mt-6 grid grid-cols-2 gap-8 text-sm'>
          <p className='border-t pt-1'>Inspector signature</p>
          <p className='border-t pt-1'>Date</p>
        </section>
        <p className='text-xs'>Printed {formatDate(todayIn(timeZone))}.</p>
      </div>
    </div>
  )
}

export default RackInspectionPrintPage
