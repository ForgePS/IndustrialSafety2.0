import type { Metadata } from 'next'
import Link from 'next/link'
import { notFound } from 'next/navigation'

import PrintButton from '@/components/common/PrintButton'
import AssessmentEditor from '@/components/machines/AssessmentEditor'
import { OpenCapaButton } from '@/components/machines/MachineActionButtons'
import { AssessmentStatusBadge, RiskBadge } from '@/components/machines/MachineStatusBadge'
import { formatWhen } from '@/components/permits/format'
import {
  capaSummaries,
  companyPersonnel,
  companyTimeZone,
  loadActivity,
  loadAssessment,
  loadAssessmentHazards,
  loadMachine,
  loadMachineSettings,
  loadSafeguards,
  locationNames,
  machineRights,
  personnelNames,
  rightsAt,
  userNameMap
} from '@/lib/forgeMachineAccess'
import { ASSESSMENT_HAZARDS, ENERGY_SOURCES, formatDate, MACHINE_HAZARDS, MACHINE_TYPES, PROBABILITY_LABELS, safeguardHasPl, SEVERITY_LABELS, todayIn } from '@/lib/forgeMachineRules'
import { requireTenantPermission } from '@/lib/forgeTenantAuth'

export const metadata: Metadata = { title: 'Guarding risk assessment' }

const PRINT_CSS = `@page { size: letter landscape; margin: 0.4in; }
@media print {
  body * { visibility: hidden !important; }
  [data-assessment-print], [data-assessment-print] * { visibility: visible !important; }
  [data-assessment-print] { position: absolute; inset: 0 auto auto 0; width: 100%; max-width: none; padding: 0; border: 0; box-shadow: none; color: #111827; background: #fff; font-size: 9pt; }
  [data-print-hide] { display: none !important; }
}
[data-assessment-print] table { width: 100%; border-collapse: collapse; }
[data-assessment-print] th, [data-assessment-print] td { border: 1px solid #9ca3af; padding: 3px 6px; text-align: left; vertical-align: top; }`

const rating = (value: number | null, labels: Record<number, string>) => (value ? `${value} ${labels[value]?.split(':')[0] || ''}` : '')

/**
 * Port slice 21: one guarding risk assessment. A draft is edited here by someone who may assess the machine; a completed
 * (or superseded or canceled) one is read-only and laid out to print. A saved hazard row can open a corrective action.
 */
const AssessmentPage = async ({ params }: { params: Promise<{ assessmentId: string }> }) => {
  const { assessmentId } = await params
  const context = await requireTenantPermission('machines.view')
  const organizationId = context.activeOrganization.id
  const rights = await machineRights(organizationId, context.user.id, context.access)
  const assessment = await loadAssessment(organizationId, assessmentId)

  if (!assessment) notFound()
  const machine = await loadMachine(organizationId, rights, assessment.machine_id)

  if (!machine) notFound()

  const here = rightsAt(rights, machine.asset.location_id)
  const canAssess = here.assess || here.manage
  const draft = assessment.status === 'draft'

  const [hazards, safeguards, settings, people, timeZone, activity, locations] = await Promise.all([
    loadAssessmentHazards(organizationId, assessment.id),
    loadSafeguards(organizationId, [machine.id], { includeArchived: true }),
    loadMachineSettings(organizationId),
    canAssess ? companyPersonnel(organizationId) : Promise.resolve([]),
    companyTimeZone(organizationId),
    loadActivity({ assessmentId: assessment.id }),
    locationNames(organizationId)
  ])

  const [capas, names, users] = await Promise.all([
    capaSummaries(
      organizationId,
      hazards.map(row => row.capa_id)
    ),
    personnelNames(organizationId, [assessment.assessor_personnel_id]),
    userNameMap([assessment.completed_by, assessment.canceled_by, ...activity.map(row => row.actor_user_id)])
  ])

  const today = todayIn(timeZone)

  const guardNames = new Map(
    safeguards.map(guard => [guard.id, guard.description + (safeguardHasPl(guard.safeguard_type) ? ` (${guard.performance_level ? 'PL ' + guard.performance_level : 'no PL'})` : '')])
  )

  const owners = people.map(person => ({ id: person.id, name: person.name }))

  const header = (
    <div data-print-hide>
      <Link href={'/machines/' + machine.id} className='text-primary text-sm hover:underline'>
        ← {machine.asset.name}
      </Link>
      <div className='mt-1 flex flex-wrap items-center gap-3'>
        <h1 className='text-textPrimary text-3xl font-bold'>Guarding risk assessment {assessment.assessment_number}</h1>
        <AssessmentStatusBadge status={assessment.status} />
      </div>
      <p className='text-textSecondary mt-2'>
        {machine.asset.asset_number} {machine.asset.name} · {MACHINE_TYPES[machine.machine_type] || machine.machine_type}
      </p>
    </div>
  )

  if (draft && canAssess && !machine.asset.retired_at) {
    return (
      <div className='flex flex-col gap-6' data-assessment-page={assessment.assessment_number}>
        {header}
        <AssessmentEditor
          key={assessment.updated_at + ':' + hazards.map(row => row.capa_id || '').join(',')}
          machineId={machine.id}
          assessmentId={assessment.id}
          initial={{
            assessed_on: assessment.assessed_on || '',
            assessor_personnel_id: assessment.assessor_personnel_id || '',
            team: assessment.team || '',
            scope: assessment.scope || '',
            summary: assessment.summary || ''
          }}
          hazards={hazards}
          safeguards={safeguards.filter(guard => !guard.archived_at || hazards.some(row => row.safeguard_ids.includes(guard.id))).map(guard => ({ id: guard.id, description: guard.description, hazard: guard.hazard, safeguard_type: guard.safeguard_type, performance_level: guard.performance_level }))}
          machineHazards={machine.hazards}
          mediumNeedsAction={settings.medium_residual_needs_action}
          people={owners}
          today={today}
          capas={Object.fromEntries([...capas.entries()].map(([id, capa]) => [id, { action_number: capa.action_number, status: capa.status }]))}
        />
      </div>
    )
  }

  return (
    <div className='flex flex-col gap-4' data-assessment-page={assessment.assessment_number}>
      <style>{PRINT_CSS}</style>
      {header}
      <div data-print-hide>
        <PrintButton />
      </div>
      {assessment.status === 'canceled' ? (
        <p className='border-warning text-warning rounded-md border p-3 text-sm' data-print-hide>
          Canceled {formatWhen(assessment.canceled_at, timeZone)} by {users.get(assessment.canceled_by) || ''}: {assessment.cancel_reason}
        </p>
      ) : null}
      <article className='bg-background flex w-full flex-col gap-4 rounded-md border p-6 text-sm' data-assessment-print data-assessment-readonly>
        <header className='flex flex-wrap items-start justify-between gap-2 border-b pb-2'>
          <div>
            <p className='text-xs uppercase'>{context.activeOrganization.name}</p>
            <h2 className='text-2xl font-bold'>Machine Guarding Risk Assessment</h2>
            <p className='text-lg font-semibold'>
              {assessment.assessment_number} · {machine.asset.asset_number} {machine.asset.name}
            </p>
            <p className='text-xs'>
              {MACHINE_TYPES[machine.machine_type] || machine.machine_type} · {locations.get(machine.asset.location_id || '') || ''}
            </p>
          </div>
          <p className='text-right text-xs'>
            Printed {formatWhen(new Date(), timeZone)}
            <br />
            ANSI B11.0 / B11.19 · ISO 13849-1 · OSHA 1910.212
          </p>
        </header>
        <section>
          <table>
            <tbody>
              <tr>
                <th className='w-1/4'>Assessed on</th>
                <td>{formatDate(assessment.assessed_on)}</td>
                <th className='w-1/4'>Led by</th>
                <td>{names.get(assessment.assessor_personnel_id) || ''}</td>
              </tr>
              <tr>
                <th>Team</th>
                <td>{assessment.team || ''}</td>
                <th>Status</th>
                <td data-assessment-print-status>
                  {assessment.status === 'completed' ? `Completed ${formatWhen(assessment.completed_at, timeZone)} by ${users.get(assessment.completed_by) || ''}` : assessment.status}
                </td>
              </tr>
              <tr>
                <th>Hazardous energy</th>
                <td>{machine.energy_sources.map(source => ENERGY_SOURCES[source] || source).join(', ') || 'None'}</td>
                <th>Review by</th>
                <td data-assessment-review>{formatDate(assessment.next_review_on)}</td>
              </tr>
              <tr>
                <th>Mechanical hazards</th>
                <td colSpan={3}>{machine.hazards.map(hazard => MACHINE_HAZARDS[hazard] || hazard).join(', ') || 'None'}</td>
              </tr>
              {assessment.scope ? (
                <tr>
                  <th>Scope</th>
                  <td colSpan={3} className='whitespace-pre-wrap'>
                    {assessment.scope}
                  </td>
                </tr>
              ) : null}
              {assessment.summary ? (
                <tr>
                  <th>Summary</th>
                  <td colSpan={3} className='whitespace-pre-wrap'>
                    {assessment.summary}
                  </td>
                </tr>
              ) : null}
            </tbody>
          </table>
        </section>
        <section>
          <table data-hazard-table>
            <thead>
              <tr>
                <th>Task or mode</th>
                <th>Hazard</th>
                <th>Severity</th>
                <th>Probability</th>
                <th>Initial risk</th>
                <th>Safeguards and other controls</th>
                <th>Residual severity / probability</th>
                <th>Risk that remains</th>
                <th>Required PL (ISO 13849-1)</th>
                <th>Recommended action</th>
              </tr>
            </thead>
            <tbody>
              {hazards.map((row, index) => {
                const capa = row.capa_id ? capas.get(row.capa_id) : null

                return (
                  <tr key={row.id} id={'hazard-' + row.id} data-hazard-row={index + 1} data-hazard-task={row.task}>
                    <td>
                      {row.task}
                      {row.description ? <p className='text-xs'>{row.description}</p> : null}
                    </td>
                    <td>{ASSESSMENT_HAZARDS[row.hazard] || row.hazard}</td>
                    <td>{rating(row.severity, SEVERITY_LABELS)}</td>
                    <td>{rating(row.probability, PROBABILITY_LABELS)}</td>
                    <td>
                      <RiskBadge level={row.initial_risk} name='initial' />
                    </td>
                    <td>
                      {(row.safeguard_ids as string[]).map(id => guardNames.get(id) || 'Safeguard').join('; ')}
                      {row.controls ? <p className='text-xs'>{row.controls}</p> : null}
                    </td>
                    <td>
                      {rating(row.residual_severity, SEVERITY_LABELS)} / {rating(row.residual_probability, PROBABILITY_LABELS)}
                    </td>
                    <td>
                      <RiskBadge level={row.residual_risk} name='residual' />
                    </td>
                    <td data-hazard-plr={row.required_pl || ''}>
                      {row.required_pl ? (
                        <>
                          <span className='font-semibold'>PLr {row.required_pl}</span>
                          <p className='text-xs'>
                            {row.pl_severity} {row.pl_frequency} {row.pl_avoidance}
                          </p>
                        </>
                      ) : (
                        '—'
                      )}
                    </td>
                    <td>
                      {row.recommended_action || ''}
                      {row.capa_id ? (
                        <p className='text-xs'>
                          <Link href={'/corrective-actions/' + row.capa_id} className='text-primary hover:underline' data-hazard-capa>
                            {capa ? `${capa.action_number} (${capa.status.replace(/_/g, ' ')})` : 'Corrective action'}
                          </Link>
                        </p>
                      ) : canAssess && assessment.status === 'completed' ? (
                        <div className='mt-1' data-print-hide>
                          <OpenCapaButton subject='hazard' subjectId={row.id} defaultTitle={`${row.task}: ${ASSESSMENT_HAZARDS[row.hazard] || row.hazard}`} people={owners} today={today} />
                        </div>
                      ) : null}
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </section>
        <section>
          <table>
            <tbody>
              <tr>
                <th className='w-1/4'>Assessor signature</th>
                <td className='h-10' />
                <th className='w-1/4'>Date</th>
                <td className='h-10' />
              </tr>
            </tbody>
          </table>
        </section>
      </article>
      {activity.length ? (
        <div className='text-sm' data-print-hide>
          <p className='font-semibold'>History</p>
          <ul className='flex flex-col gap-1' data-assessment-history>
            {activity.map(row => (
              <li key={row.id}>
                <span className='text-textSecondary'>{formatWhen(row.created_at, timeZone)}</span> · {row.actor_name || users.get(row.actor_user_id) || 'System'} · {row.message}
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </div>
  )
}

export default AssessmentPage
