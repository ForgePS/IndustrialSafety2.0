import type { Metadata } from 'next'
import Link from 'next/link'
import { notFound } from 'next/navigation'

import PrintButton from '@/components/common/PrintButton'
import PersonnelLiftSummary from '@/components/cranes/PersonnelLiftSummary'
import { formatWhen } from '@/components/permits/format'
import type { LiftEvaluation } from '@/lib/forgeCraneAccess'
import {
  companyTimeZone,
  craneRights,
  evaluateLiftPlan,
  loadCrane,
  loadCraneChart,
  loadCraneSettings,
  loadLiftPlan,
  loadLiftPlanRigging,
  locationNames,
  personnelNames,
  userNameMap
} from '@/lib/forgeCraneAccess'
import { liftCapacity, tandemNumbers } from '@/lib/forgeCraneLifts'
import { COMMUNICATION, CRANE_TYPES, formatDate, formatLb, HITCHES, LIFT_STATUS_LABELS, RIGGING_TYPES, WEIGHT_SOURCES } from '@/lib/forgeCraneRules'
import { requireTenantPermission } from '@/lib/forgeTenantAuth'

export const metadata: Metadata = { title: 'Print lift plan' }

const PRINT_CSS = `@page { size: letter; margin: 0.5in; }
@media print {
  body * { visibility: hidden !important; }
  [data-lift-print], [data-lift-print] * { visibility: visible !important; }
  [data-lift-print] { position: absolute; inset: 0 auto auto 0; width: 100%; max-width: none; padding: 0; border: 0; box-shadow: none; color: #111827; background: #fff; font-size: 10pt; }
  [data-print-hide] { display: none !important; }
  [data-lift-print] section { break-inside: avoid; }
}
[data-lift-print] table { width: 100%; border-collapse: collapse; }
[data-lift-print] th, [data-lift-print] td { border: 1px solid #9ca3af; padding: 3px 6px; text-align: left; vertical-align: top; }
[data-lift-print] .sig { display: block; min-height: 2em; border-bottom: 1px solid #374151; }`

const n = (value: unknown) => (value === null || value === undefined ? null : Number(value))

/** Port slice 20: a clean lift plan for the pre-lift meeting: the lift, crane, numbers, rigging, crew, conditions, steps and signature lines. */
const LiftPlanPrintPage = async ({ params }: { params: Promise<{ id: string }> }) => {
  const { id } = await params
  const context = await requireTenantPermission('cranes.view')
  const organizationId = context.activeOrganization.id
  const rights = await craneRights(organizationId, context.user.id, context.access)
  const plan = await loadLiftPlan(organizationId, rights, id)

  if (!plan) notFound()

  const open = ['draft', 'submitted', 'approved'].includes(plan.status)

  const [crane, secondaryCrane, chart, secondaryChart, settings, lines, evaluation, timeZone, locations] = await Promise.all([
    plan.crane_id ? loadCrane(organizationId, rights, plan.crane_id) : Promise.resolve(null),
    plan.secondary_crane_id ? loadCrane(organizationId, rights, plan.secondary_crane_id) : Promise.resolve(null),
    plan.load_chart_id ? loadCraneChart(organizationId, plan.load_chart_id) : Promise.resolve(null),
    plan.secondary_load_chart_id ? loadCraneChart(organizationId, plan.secondary_load_chart_id) : Promise.resolve(null),
    loadCraneSettings(organizationId),
    loadLiftPlanRigging(organizationId, plan.id),
    open ? evaluateLiftPlan(organizationId, plan.id) : Promise.resolve(null as LiftEvaluation | null),
    companyTimeZone(organizationId),
    locationNames(organizationId)
  ])

  const [people, users] = await Promise.all([
    personnelNames(organizationId, [plan.operator_personnel_id, plan.rigger_personnel_id, plan.signal_personnel_id, plan.director_personnel_id, plan.secondary_operator_personnel_id]),
    userNameMap([plan.planned_by, plan.approved_by, plan.prelift_meeting_by, plan.trial_lift_by])
  ])

  const gross = evaluation ? n(evaluation.gross_load_lb) : n(plan.gross_load_lb)
  const percent = evaluation ? n(evaluation.percent_capacity) : n(plan.percent_capacity)
  const category = evaluation ? evaluation.category : plan.category
  const reasons = (evaluation ? evaluation.critical_reasons : plan.critical_reasons) || []
  const rated = new Map((evaluation?.rigging || []).map(row => [row.rigging_item_id, row]))
  const name = (value: string | null) => (value ? people.get(value) || '' : '')
  const capacity = liftCapacity(plan, evaluation)
  const tandem = tandemNumbers(plan, evaluation, settings)
  const craneText = (item: typeof crane) => (item ? `${item.asset.asset_number} ${item.asset.name}, ${CRANE_TYPES[item.crane_type] || item.crane_type}, rated ${formatLb(item.rated_capacity_lb)}` : '')

  const rows = [
    { label: 'Status', value: LIFT_STATUS_LABELS[plan.status] || plan.status },
    { label: 'Lift date', value: formatDate(plan.lift_date) },
    { label: 'Location', value: locations.get(plan.location_id || '') || '' },
    { label: 'Load', value: plan.load_description || '' },
    { label: 'Load weight', value: plan.load_weight_lb ? `${formatLb(plan.load_weight_lb)}${plan.weight_source ? ` (${WEIGHT_SOURCES[plan.weight_source] || plan.weight_source})` : ''}` : '' },
    { label: 'Rigging weight', value: plan.rigging_weight_lb ? formatLb(plan.rigging_weight_lb) : '' },
    { label: 'Deductions', value: plan.deductions_lb ? formatLb(plan.deductions_lb) : '' },
    { label: tandem ? 'First crane' : 'Crane', value: craneText(crane) },
    { label: 'Radius / boom', value: [plan.radius_ft ? `${Number(plan.radius_ft)} ft radius` : null, plan.boom_length_ft ? `${Number(plan.boom_length_ft)} ft boom` : null].filter(Boolean).join(', ') },
    { label: 'Load chart', value: chart ? `${chart.name}${chart.archived_at ? ' (archived)' : ''}` : plan.crane_id ? 'None. Capacity entered by hand.' : '' },
    { label: 'Capacity at radius', value: capacity ? `${formatLb(capacity)}${chart ? ' (from the load chart)' : ''}` : '' },
    { label: 'Gross load', value: gross === null ? '' : formatLb(gross) },
    { label: '% of capacity', value: percent === null ? '' : `${percent}%` },
    { label: 'Category', value: category ? `${category === 'critical' ? 'Critical' : 'Standard'} lift${reasons.length ? `: ${reasons.join('; ')}` : ''}` : '' },
    { label: 'Configuration', value: plan.crane_configuration || '' },
    { label: 'Ground', value: plan.ground_conditions || '' },
    { label: 'Wind limit', value: plan.wind_limit_mph ? `${plan.wind_limit_mph} mph` : '' },
    { label: 'Exclusion zone', value: plan.exclusion_zone || '' },
    { label: 'Communication', value: plan.communication ? COMMUNICATION[plan.communication] || plan.communication : '' },
    {
      label: 'Power lines',
      value: plan.power_line_distance_ft === null || plan.power_line_distance_ft === undefined ? 'None nearby' : `${Number(plan.power_line_distance_ft)} ft${plan.power_line_measures ? `. ${plan.power_line_measures}` : ''}`
    }
  ]

  if (tandem) {
    rows.splice(
      rows.findIndex(row => row.label === 'Category'),
      0,
      { label: 'Second crane', value: craneText(secondaryCrane) },
      {
        label: 'Second crane radius / boom',
        value: [plan.secondary_radius_ft ? `${Number(plan.secondary_radius_ft)} ft radius` : null, plan.secondary_boom_length_ft ? `${Number(plan.secondary_boom_length_ft)} ft boom` : null].filter(Boolean).join(', ')
      },
      { label: 'Second crane load chart', value: secondaryChart ? secondaryChart.name : 'None. Capacity entered by hand.' },
      ...[
        { label: 'First crane', side: tandem.primary },
        { label: 'Second crane', side: tandem.secondary }
      ].map(({ label, side }) => ({
        label: `${label} share`,
        value: `${side.share}% of the load: ${side.load === null ? '?' : formatLb(side.load)} of ${side.capacity ? formatLb(side.capacity) : '?'} (${side.percent === null ? '?' : `${side.percent}%`})`
      })),
      { label: 'Tandem limit', value: `Each crane at most ${tandem.limit}% of its capacity` }
    )
  }

  const signers = [
    { role: 'Planner', name: users.get(plan.planned_by || '') || '' },
    { role: 'Approver', name: plan.approved_by ? users.get(plan.approved_by) || '' : '' },
    { role: 'Lift director', name: name(plan.director_personnel_id) },
    { role: tandem ? 'First crane operator' : 'Crane operator', name: name(plan.operator_personnel_id) },
    ...(tandem ? [{ role: 'Second crane operator', name: name(plan.secondary_operator_personnel_id) }] : []),
    { role: 'Rigger', name: name(plan.rigger_personnel_id) },
    { role: 'Signal person', name: name(plan.signal_personnel_id) }
  ]

  return (
    <div className='flex flex-col gap-4'>
      <style>{PRINT_CSS}</style>
      <div className='flex items-center gap-3' data-print-hide>
        <Link href={`/cranes/lifts/${plan.id}`} className='text-primary text-sm hover:underline'>
          ← Back to the lift plan
        </Link>
        <PrintButton />
      </div>
      <article className='bg-background mx-auto flex w-full max-w-4xl flex-col gap-4 rounded-md border p-6 text-sm' data-lift-print>
        <header className='flex flex-wrap items-start justify-between gap-2 border-b pb-2'>
          <div>
            <p className='text-xs uppercase'>{context.activeOrganization.name}</p>
            <h1 className='text-2xl font-bold'>Lift Plan</h1>
            <p className='text-lg font-semibold' data-print-title>
              {plan.plan_number}: {plan.title}
            </p>
          </div>
          <p className='text-right text-xs'>
            Printed {formatWhen(new Date(), timeZone)}
            {plan.approved_at ? (
              <>
                <br />
                Approved {formatWhen(plan.approved_at, timeZone)}
              </>
            ) : null}
          </p>
        </header>

        {evaluation && evaluation.problems.length ? (
          <section className='border p-2 font-semibold' data-print-problems>
            Not ready: {evaluation.problems.join(' ')}
          </section>
        ) : null}

        <section>
          <table>
            <tbody>
              {rows.map(row => (
                <tr key={row.label} data-print-row={row.label}>
                  <th className='w-1/3'>{row.label}</th>
                  <td className='whitespace-pre-wrap'>{row.value}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>

        <section>
          <h2 className='mb-1 font-semibold'>Rigging</h2>
          {lines.length ? (
            <table data-print-rigging>
              <thead>
                <tr>
                  <th>Tag</th>
                  <th>Type</th>
                  <th>WLL</th>
                  <th>Use</th>
                  <th>Rated as used</th>
                  <th>Its share</th>
                </tr>
              </thead>
              <tbody>
                {lines.map(line => {
                  const check = rated.get(line.rigging_item_id)

                  return (
                    <tr key={line.id}>
                      <td>{line.item.tag_number}</td>
                      <td>{RIGGING_TYPES[line.item.item_type]?.label || line.item.item_type}</td>
                      <td>{formatLb(line.item.wll_lb)}</td>
                      <td>
                        {line.item.category === 'sling'
                          ? `${HITCHES[line.hitch] || line.hitch} at ${line.sling_angle_deg ?? 90}°`
                          : line.share === 'full' || line.item.category === 'below_hook'
                            ? 'Full load'
                            : 'One leg'}
                      </td>
                      <td>{check ? formatLb(check.effective_wll_lb) : ''}</td>
                      <td>{check && plan.load_weight_lb ? formatLb(check.required_lb) : ''}</td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          ) : (
            <p>No rigging listed.</p>
          )}
        </section>

        {plan.personnel_lift ? (
          <section data-print-personnel>
            <h2 className='mb-1 font-semibold'>Lifting personnel (OSHA 1926.1431)</h2>
            <PersonnelLiftSummary plan={plan} user={value => (value ? users.get(value) || '' : '')} />
          </section>
        ) : null}

        <section>
          <h2 className='mb-1 font-semibold'>Steps</h2>
          <p className='whitespace-pre-wrap'>{plan.steps || 'None written.'}</p>
        </section>
        <section>
          <h2 className='mb-1 font-semibold'>Hazards and controls</h2>
          <p className='whitespace-pre-wrap'>{plan.hazards || 'None written.'}</p>
        </section>

        <section>
          <h2 className='mb-1 font-semibold'>Pre-lift meeting and sign-off</h2>
          <p className='mb-2 text-xs'>Everyone on the lift has read this plan, knows the signals and the exclusion zone, and has stopped work if anything changed.</p>
          <table data-print-signatures>
            <thead>
              <tr>
                <th className='w-1/4'>Role</th>
                <th className='w-1/3'>Name</th>
                <th>Signature</th>
                <th className='w-1/6'>Date</th>
              </tr>
            </thead>
            <tbody>
              {signers.map(signer => (
                <tr key={signer.role} data-print-signer={signer.role}>
                  <td>{signer.role}</td>
                  <td>{signer.name}</td>
                  <td>
                    <span className='sig' />
                  </td>
                  <td>
                    <span className='sig' />
                  </td>
                </tr>
              ))}
              {[1, 2, 3].map(index => (
                <tr key={'extra-' + index}>
                  <td>Crew</td>
                  <td>
                    <span className='sig' />
                  </td>
                  <td>
                    <span className='sig' />
                  </td>
                  <td>
                    <span className='sig' />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      </article>
    </div>
  )
}

export default LiftPlanPrintPage
