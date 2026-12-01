import type { Metadata } from 'next'
import Link from 'next/link'
import { notFound } from 'next/navigation'

import PrintButton from '@/components/common/PrintButton'
import { rightsAt } from '@/lib/forgeManufacturingAccess'
import {
  CONTROL_LEVEL_LABELS,
  formatDate,
  HAZARD_CATEGORY_LABELS,
  LINE_STATUS_LABELS,
  LINE_TYPE_LABELS,
  MFG_STARTUP_CHECKLIST,
  RISK_BAND_LABELS,
  riskBand,
  sortControls,
  todayIn
} from '@/lib/forgeManufacturingRules'
import type { ControlLevel, HazardCategory, LineStatus, LineType } from '@/lib/forgeManufacturingRules'
import { companyTimeZone, lineCourses, lineJsas, lineMachines, listHazards, loadLine, locationNames, lotoForAssets, mfgPage } from '@/lib/forgeManufacturingServer'

export const metadata: Metadata = { title: 'Line safety sheet' }

const PRINT_CSS = `@page { size: letter portrait; margin: 0.5in; }
@media print {
  body * { visibility: hidden !important; }
  [data-line-print], [data-line-print] * { visibility: visible !important; }
  [data-line-print] { position: absolute; inset: 0 auto auto 0; width: 100%; color: #111827; background: #fff; font-size: 10pt; }
  [data-print-hide] { display: none !important; }
}
[data-line-print] table { width: 100%; border-collapse: collapse; }
[data-line-print] th, [data-line-print] td { border: 1px solid #9ca3af; padding: 3px 6px; text-align: left; vertical-align: top; }`

/**
 * Port slice 25: the line safety sheet to post at the line: its machines with their LOTO procedures, the open hazards
 * and their controls, the training the crew needs, the JSAs and the startup checklist.
 */
const LinePrintPage = async ({ params }: { params: Promise<{ id: string }> }) => {
  const { id } = await params
  const page = await mfgPage()
  const line = await loadLine(page.organizationId, id)

  if (!line || !rightsAt(page.rights, line.location_id).view) notFound()

  const [machines, hazards, courses, jsas, locations, timeZone] = await Promise.all([
    lineMachines(page.organizationId, [line.id]),
    listHazards({ organizationId: page.organizationId, lineIds: [line.id] }),
    lineCourses(page.organizationId, line.id),
    lineJsas(page.organizationId, line.id),
    locationNames(page.organizationId),
    companyTimeZone(page.organizationId)
  ])

  const loto = await lotoForAssets(
    page.organizationId,
    machines.map(item => item.asset_id)
  )

  const machineName = new Map(machines.map(item => [item.asset_id, item.asset ? `${item.asset.asset_number} ${item.asset.name}` : 'Machine']))

  return (
    <div className='flex flex-col gap-4'>
      <style>{PRINT_CSS}</style>
      <div className='flex flex-wrap items-center gap-3' data-print-hide>
        <Link href={'/manufacturing/lines/' + line.id} className='text-primary text-sm hover:underline'>
          ← {line.line_number}
        </Link>
        <PrintButton />
      </div>
      <div data-line-print className='flex flex-col gap-4'>
        <header>
          <p className='text-sm'>{page.organizationName}</p>
          <h1 className='text-2xl font-bold'>Line safety sheet: {line.name}</h1>
          <p className='text-sm'>
            {line.line_number} · {LINE_TYPE_LABELS[line.line_type as LineType] || line.line_type} · {locations.get(line.location_id) || ''} · {LINE_STATUS_LABELS[line.status as LineStatus] || line.status} ·
            printed {formatDate(todayIn(timeZone))}
          </p>
          {line.status === 'safety_hold' ? <p className='text-sm font-bold'>SAFETY HOLD: {line.hold_reason}</p> : null}
        </header>

        <section>
          <h2 className='text-lg font-semibold'>Machines and lockout procedures</h2>
          <table>
            <thead>
              <tr>
                <th>#</th>
                <th>Machine</th>
                <th>Station</th>
                <th>LOTO procedures</th>
              </tr>
            </thead>
            <tbody>
              {machines.map((item, index) => (
                <tr key={item.asset_id}>
                  <td>{index + 1}</td>
                  <td>{machineName.get(item.asset_id)}</td>
                  <td>{item.station || ''}</td>
                  <td>
                    {loto
                      .filter(procedure => procedure.asset_id === item.asset_id)
                      .map(procedure => `${procedure.procedure_number} ${procedure.title}`)
                      .join('; ') || 'None'}
                  </td>
                </tr>
              ))}
              {!machines.length ? (
                <tr>
                  <td colSpan={4}>No machines recorded.</td>
                </tr>
              ) : null}
            </tbody>
          </table>
        </section>

        <section>
          <h2 className='text-lg font-semibold'>Hazards and controls</h2>
          <table>
            <thead>
              <tr>
                <th>Hazard</th>
                <th>Where</th>
                <th>Risk</th>
                <th>Controls</th>
              </tr>
            </thead>
            <tbody>
              {hazards.map(hazard => {
                const band = riskBand(hazard.severity, hazard.likelihood)
                const residual = riskBand(hazard.residual_severity, hazard.residual_likelihood)

                return (
                  <tr key={hazard.id}>
                    <td>
                      {hazard.hazard_number} {HAZARD_CATEGORY_LABELS[hazard.category as HazardCategory] || hazard.category}: {hazard.description}
                    </td>
                    <td>{[hazard.station, hazard.asset_id ? machineName.get(hazard.asset_id) : null].filter(Boolean).join(' · ')}</td>
                    <td>
                      {band ? RISK_BAND_LABELS[band] : ''}
                      {residual ? `, ${RISK_BAND_LABELS[residual].toLowerCase()} after controls` : ''}
                    </td>
                    <td>
                      {sortControls(hazard.controls)
                        .map(control => `${CONTROL_LEVEL_LABELS[control.level as ControlLevel] || control.level}: ${control.text}`)
                        .join('; ')}
                    </td>
                  </tr>
                )
              })}
              {!hazards.length ? (
                <tr>
                  <td colSpan={4}>No open hazards recorded.</td>
                </tr>
              ) : null}
            </tbody>
          </table>
        </section>

        <section className='grid grid-cols-2 gap-4'>
          <div>
            <h2 className='text-lg font-semibold'>Training the crew needs</h2>
            <ul className='list-disc pl-5 text-sm'>
              {courses.length ? courses.map(course => <li key={course.id}>{course.title}</li>) : <li>None set</li>}
            </ul>
          </div>
          <div>
            <h2 className='text-lg font-semibold'>Job safety analyses</h2>
            <ul className='list-disc pl-5 text-sm'>
              {jsas.length
                ? jsas.map(jsa => (
                    <li key={jsa.id}>
                      {jsa.number} {jsa.title}
                    </li>
                  ))
                : <li>None linked</li>}
            </ul>
          </div>
        </section>

        <section>
          <h2 className='text-lg font-semibold'>Before every shift</h2>
          <ol className='list-decimal pl-5 text-sm'>
            {MFG_STARTUP_CHECKLIST.map(item => (
              <li key={item.key}>
                {item.label}
                {item.critical ? ' (if not, the line stays stopped)' : ''}
              </li>
            ))}
          </ol>
          <p className='mt-2 text-sm'>Anyone may stop the line for safety. Report every safety stop with the QR code on the line or in Forge.</p>
        </section>
      </div>
    </div>
  )
}

export default LinePrintPage
