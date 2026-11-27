import type { Metadata } from 'next'
import Link from 'next/link'
import { notFound } from 'next/navigation'
import { Badge } from '@repo/ui/components/ui/badge'
import { Button } from '@repo/ui/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@repo/ui/components/ui/card'

import CraneIncidentLinks from '@/components/cranes/CraneIncidentLinks'
import CraneTabs from '@/components/cranes/CraneTabs'
import LiftPlanActions from '@/components/cranes/LiftPlanActions'
import PersonnelLiftSteps from '@/components/cranes/PersonnelLiftSteps'
import PersonnelLiftSummary from '@/components/cranes/PersonnelLiftSummary'
import { formatWhen } from '@/components/permits/format'
import type { LiftEvaluation } from '@/lib/forgeCraneAccess'
import {
  companyTimeZone,
  craneRights,
  evaluateLiftPlan,
  loadActivity,
  loadCrane,
  loadCraneChart,
  loadCraneSettings,
  loadLiftPlan,
  loadLiftPlanRigging,
  locationNames,
  personnelNames,
  qualificationIndex,
  rightsAt,
  userNameMap
} from '@/lib/forgeCraneAccess'
import { crewIndexObject, crewStandingFor } from '@/lib/forgeCraneCrew'
import { liftCapacity, liftPlanRights, tandemNumbers } from '@/lib/forgeCraneLifts'
import {
  COMMUNICATION,
  CRANE_TYPES,
  formatDate,
  formatLb,
  HITCHES,
  LIFT_STATUS_LABELS,
  liftActions,
  QUALIFICATION_STANDING_LABELS,
  qualificationTone,
  RIGGING_TYPES,
  todayIn,
  WEIGHT_SOURCES
} from '@/lib/forgeCraneRules'
import { requireTenantPermission } from '@/lib/forgeTenantAuth'

export const metadata: Metadata = { title: 'Lift plan' }

const ACTIVITY_LABELS: Record<string, string> = {
  created: 'Started',
  submitted: 'Submitted',
  approved: 'Approved',
  returned: 'Sent back',
  completed: 'Completed',
  canceled: 'Canceled',
  incident_linked: 'Incident linked',
  incident_unlinked: 'Incident unlinked',
  personnel: 'Personnel lift'
}

const STATUS_TONE: Record<string, 'default' | 'secondary' | 'destructive' | 'outline'> = {
  draft: 'outline',
  submitted: 'secondary',
  approved: 'default',
  completed: 'default',
  canceled: 'destructive'
}

const Detail = ({ label, children }: { label: string; children: React.ReactNode }) => (
  <div>
    <dt className='text-textSecondary text-xs font-semibold uppercase'>{label}</dt>
    <dd className='mt-1 whitespace-pre-wrap text-sm'>{children || <span className='text-textSecondary'>None</span>}</dd>
  </div>
)

const n = (value: unknown) => (value === null || value === undefined ? null : Number(value))

/** Port slice 20: one lift plan: the database's verdict, the numbers, crew standings, rigging, the next steps, incidents and history. */
const LiftPlanPage = async ({ params }: { params: Promise<{ id: string }> }) => {
  const { id } = await params
  const context = await requireTenantPermission('cranes.view')
  const organizationId = context.activeOrganization.id
  const rights = await craneRights(organizationId, context.user.id, context.access)
  const plan = await loadLiftPlan(organizationId, rights, id)

  if (!plan) notFound()

  const open = ['draft', 'submitted', 'approved'].includes(plan.status)
  const actions = liftActions(plan, liftPlanRights(rights, plan))
  const here = rightsAt(rights, plan.location_id)

  const [crane, secondaryCrane, chart, secondaryChart, lines, evaluation, settings, timeZone, index, activity, locations] = await Promise.all([
    plan.crane_id ? loadCrane(organizationId, rights, plan.crane_id) : Promise.resolve(null),
    plan.secondary_crane_id ? loadCrane(organizationId, rights, plan.secondary_crane_id) : Promise.resolve(null),
    plan.load_chart_id ? loadCraneChart(organizationId, plan.load_chart_id) : Promise.resolve(null),
    plan.secondary_load_chart_id ? loadCraneChart(organizationId, plan.secondary_load_chart_id) : Promise.resolve(null),
    loadLiftPlanRigging(organizationId, plan.id),
    open ? evaluateLiftPlan(organizationId, plan.id) : Promise.resolve(null as LiftEvaluation | null),
    loadCraneSettings(organizationId),
    companyTimeZone(organizationId),
    qualificationIndex(organizationId),
    loadActivity({ liftPlanId: plan.id }),
    locationNames(organizationId)
  ])

  const today = todayIn(timeZone)
  const crew = crewIndexObject(index)

  const [people, users] = await Promise.all([
    personnelNames(organizationId, [plan.operator_personnel_id, plan.rigger_personnel_id, plan.signal_personnel_id, plan.director_personnel_id, plan.secondary_operator_personnel_id]),
    userNameMap([plan.planned_by, plan.submitted_by, plan.approved_by, plan.returned_by, plan.completed_by, plan.canceled_by, plan.prelift_meeting_by, plan.trial_lift_by, ...activity.map(row => row.actor_user_id)])
  ])

  const user = (value: string | null | undefined) => (value ? users.get(value) || 'Unknown user' : '')

  const numbers = evaluation
    ? { gross: n(evaluation.gross_load_lb), percent: n(evaluation.percent_capacity), category: evaluation.category, reasons: evaluation.critical_reasons || [] }
    : { gross: n(plan.gross_load_lb), percent: n(plan.percent_capacity), category: plan.category, reasons: (plan.critical_reasons || []) as string[] }

  const rated = new Map((evaluation?.rigging || []).map(row => [row.rigging_item_id, row]))
  const on = plan.lift_date || today

  const capacity = liftCapacity(plan, evaluation)
  const tandem = tandemNumbers(plan, evaluation, settings)

  const crewRows: { label: string; key: string; id: string | null; role: 'operator' | 'rigger' | 'signal_person' | null; craneType?: string }[] = [
    { label: tandem ? 'First crane operator' : 'Crane operator', key: 'operator', id: plan.operator_personnel_id, role: 'operator', craneType: crane?.crane_type },
    ...(tandem ? [{ label: 'Second crane operator', key: 'secondary_operator', id: plan.secondary_operator_personnel_id, role: 'operator' as const, craneType: secondaryCrane?.crane_type }] : []),
    { label: 'Rigger', key: 'rigger', id: plan.rigger_personnel_id, role: 'rigger' },
    { label: 'Signal person', key: 'signal_person', id: plan.signal_personnel_id, role: 'signal_person' },
    { label: 'Lift director', key: 'director', id: plan.director_personnel_id, role: null }
  ]

  const chartText = (used: typeof chart, radius: unknown, reading: number | null) =>
    used ? `${used.name}${used.archived_at ? ' (archived)' : ''}: ${reading === null ? 'off the chart' : formatLb(reading)}${radius ? ` at ${Number(radius)} ft` : ''}` : ''

  return (
    <div className='flex flex-col gap-6' data-lift-page={plan.plan_number}>
      <div className='flex flex-wrap items-start justify-between gap-4'>
        <div>
          <Link href='/cranes/lifts' className='text-primary text-sm hover:underline'>
            ← Lift plans
          </Link>
          <h1 className='text-textPrimary mt-1 text-3xl font-bold'>
            {plan.plan_number}: {plan.title}
          </h1>
          <div className='mt-2 flex flex-wrap items-center gap-3 text-sm'>
            <Badge variant={STATUS_TONE[plan.status] || 'outline'} data-lift-status={plan.status}>
              {LIFT_STATUS_LABELS[plan.status] || plan.status}
            </Badge>
            {numbers.category ? (
              <Badge variant={numbers.category === 'critical' ? 'destructive' : 'default'} data-lift-category={numbers.category}>
                {numbers.category === 'critical' ? 'Critical lift' : 'Standard lift'}
              </Badge>
            ) : null}
            <span className='text-textSecondary'>
              {plan.lift_date ? formatDate(plan.lift_date) : 'No date yet'} · {locations.get(plan.location_id || '') || 'No location yet'}
            </span>
          </div>
        </div>
        <Button asChild variant='outline'>
          <Link href={`/cranes/lifts/${plan.id}/print`} data-lift-print>
            Print
          </Link>
        </Button>
      </div>
      <CraneTabs active='lifts' canManage={Boolean(rights.manage)} />

      {plan.status === 'draft' && plan.return_reason ? (
        <p className='border-warning text-warning rounded-md border p-3 text-sm' data-lift-returned>
          Sent back {formatWhen(plan.returned_at, timeZone)}
          {plan.returned_by ? ` by ${user(plan.returned_by)}` : ''}: {plan.return_reason}
        </p>
      ) : null}
      {plan.status === 'canceled' ? (
        <p className='border-error text-error rounded-md border p-3 text-sm font-semibold' data-lift-canceled>
          Canceled {formatWhen(plan.canceled_at, timeZone)}
          {plan.canceled_by ? ` by ${user(plan.canceled_by)}` : ''}: {plan.cancel_reason}
        </p>
      ) : null}
      {plan.status === 'completed' ? (
        <p className='border-primary rounded-md border p-3 text-sm' data-lift-completed>
          Completed {formatWhen(plan.completed_at, timeZone)}
          {plan.completed_by ? ` by ${user(plan.completed_by)}` : ''}
          {plan.completion_notes ? `: ${plan.completion_notes}` : ''}
        </p>
      ) : null}

      {actions.length ? (
        <Card>
          <CardHeader>
            <CardTitle>Next steps</CardTitle>
          </CardHeader>
          <CardContent>
            <LiftPlanActions planId={plan.id} actions={actions} />
          </CardContent>
        </Card>
      ) : null}

      <div className='grid gap-6 lg:grid-cols-2'>
        <Card>
          <CardHeader>
            <CardTitle>The numbers</CardTitle>
          </CardHeader>
          <CardContent className='flex flex-col gap-3 text-sm'>
            <div className='grid grid-cols-3 gap-2'>
              <div>
                <p className='text-textSecondary text-xs uppercase'>Gross load</p>
                <p className='text-lg font-semibold' data-lift-gross={numbers.gross ?? ''}>
                  {numbers.gross === null ? '—' : formatLb(numbers.gross)}
                </p>
              </div>
              <div>
                <p className='text-textSecondary text-xs uppercase'>Capacity at radius</p>
                <p className='text-lg font-semibold' data-lift-capacity={capacity ?? ''}>
                  {capacity ? formatLb(capacity) : '—'}
                </p>
              </div>
              <div>
                <p className='text-textSecondary text-xs uppercase'>Of capacity</p>
                <p className='text-lg font-semibold' data-lift-percent={numbers.percent ?? ''}>
                  {numbers.percent === null ? '—' : `${numbers.percent}%`}
                </p>
              </div>
            </div>
            {chart ? (
              <p data-lift-chart={chart.name}>
                Capacity read from the load chart {chartText(chart, plan.radius_ft, capacity)}
              </p>
            ) : null}
            {numbers.reasons.length ? (
              <div>
                <p className='font-semibold'>Why it is a critical lift</p>
                <ul className='list-disc pl-5' data-lift-reasons>
                  {numbers.reasons.map(reason => (
                    <li key={reason}>{reason}</li>
                  ))}
                </ul>
              </div>
            ) : null}
          </CardContent>
        </Card>

        {evaluation ? (
          <Card>
            <CardHeader>
              <CardTitle>Can it go ahead?</CardTitle>
            </CardHeader>
            <CardContent className='text-sm'>
              {evaluation.problems.length ? (
                <>
                  <p className='font-semibold'>Not yet. {evaluation.problems.length === 1 ? 'One thing needs' : `${evaluation.problems.length} things need`} fixing:</p>
                  <ul className='text-error mt-1 list-disc pl-5' data-lift-verdict='problems'>
                    {evaluation.problems.map(problem => (
                      <li key={problem}>{problem}</li>
                    ))}
                  </ul>
                </>
              ) : (
                <p className='font-semibold' data-lift-verdict='ready'>
                  Yes. The crane, rigging, crew and details all check out.
                </p>
              )}
            </CardContent>
          </Card>
        ) : null}
      </div>

      {plan.personnel_lift ? (
        <Card data-lift-personnel>
          <CardHeader>
            <CardTitle>Lifting personnel (OSHA 1926.1431)</CardTitle>
          </CardHeader>
          <CardContent className='flex flex-col gap-4'>
            <PersonnelLiftSummary plan={plan} user={user} />
            {plan.status === 'approved' && actions.includes('complete') ? <PersonnelLiftSteps planId={plan.id} today={today} /> : null}
          </CardContent>
        </Card>
      ) : null}

      {tandem ? (
        <Card data-lift-tandem data-lift-tandem-limit={tandem.limit}>
          <CardHeader>
            <CardTitle>Tandem lift</CardTitle>
          </CardHeader>
          <CardContent className='flex flex-col gap-3 text-sm'>
            <p className='text-textSecondary'>Each crane may carry at most {tandem.limit}% of its capacity at its radius.</p>
            <div className='overflow-x-auto'>
              <table className='w-full border-collapse text-sm'>
                <thead>
                  <tr className='border-b text-left'>
                    <th className='px-2 py-1 font-semibold'>Crane</th>
                    <th className='px-2 py-1 font-semibold'>Share</th>
                    <th className='px-2 py-1 font-semibold'>Load</th>
                    <th className='px-2 py-1 font-semibold'>Capacity</th>
                    <th className='px-2 py-1 font-semibold'>Of capacity</th>
                    <th className='px-2 py-1 font-semibold'>Operator</th>
                  </tr>
                </thead>
                <tbody>
                  {[
                    { key: 'primary', item: crane, side: tandem.primary, used: chart, radius: plan.radius_ft, operator: plan.operator_personnel_id },
                    { key: 'secondary', item: secondaryCrane, side: tandem.secondary, used: secondaryChart, radius: plan.secondary_radius_ft, operator: plan.secondary_operator_personnel_id }
                  ].map(row => (
                    <tr
                      key={row.key}
                      className='border-b align-top last:border-0'
                      data-lift-tandem-crane={row.key}
                      data-share={row.side.share}
                      data-load={row.side.load ?? ''}
                      data-percent={row.side.percent ?? ''}
                    >
                      <td className='px-2 py-2'>
                        {row.item ? (
                          <Link href={`/cranes/${row.item.id}`} className='text-primary hover:underline'>
                            {row.item.asset.asset_number} {row.item.asset.name}
                          </Link>
                        ) : (
                          <span className='text-textSecondary'>Not shown</span>
                        )}
                        <span className='text-textSecondary block text-xs'>
                          {[row.radius ? `${Number(row.radius)} ft radius` : null, row.used ? `chart: ${row.used.name}` : 'capacity entered by hand'].filter(Boolean).join(' · ')}
                        </span>
                      </td>
                      <td className='px-2 py-2'>{row.side.share}%</td>
                      <td className='px-2 py-2'>{row.side.load === null ? '—' : formatLb(row.side.load)}</td>
                      <td className='px-2 py-2'>{row.side.capacity ? formatLb(row.side.capacity) : '—'}</td>
                      <td className={'px-2 py-2' + (row.side.percent !== null && row.side.percent > tandem.limit ? ' text-error font-semibold' : '')}>
                        {row.side.percent === null ? '—' : `${row.side.percent}%`}
                      </td>
                      <td className='px-2 py-2'>{row.operator ? people.get(row.operator) || 'Unknown' : <span className='text-textSecondary'>Not named</span>}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </CardContent>
        </Card>
      ) : null}

      <Card>
        <CardHeader>
          <CardTitle>Lift and crane</CardTitle>
        </CardHeader>
        <CardContent>
          <dl className='grid gap-4 md:grid-cols-3'>
            <Detail label='Load'>{plan.load_description}</Detail>
            <Detail label='Load weight'>{plan.load_weight_lb ? `${formatLb(plan.load_weight_lb)}${plan.weight_source ? ` (${WEIGHT_SOURCES[plan.weight_source] || plan.weight_source})` : ''}` : ''}</Detail>
            <Detail label='Rigging and deductions'>
              {plan.rigging_weight_lb || plan.deductions_lb ? `Rigging ${formatLb(plan.rigging_weight_lb || 0)}, deductions ${formatLb(plan.deductions_lb || 0)}` : ''}
            </Detail>
            <Detail label='Crane'>
              {crane ? (
                <Link href={`/cranes/${crane.id}`} className='text-primary hover:underline' data-lift-crane>
                  {crane.asset.asset_number} {crane.asset.name}
                </Link>
              ) : (
                ''
              )}
              {crane ? <span className='text-textSecondary block'>{`${CRANE_TYPES[crane.crane_type] || crane.crane_type}, rated ${formatLb(crane.rated_capacity_lb)}`}</span> : null}
            </Detail>
            <Detail label='Radius and boom'>
              {plan.radius_ft || plan.boom_length_ft ? [plan.radius_ft ? `${Number(plan.radius_ft)} ft radius` : null, plan.boom_length_ft ? `${Number(plan.boom_length_ft)} ft boom` : null].filter(Boolean).join(', ') : ''}
            </Detail>
            <Detail label='Load chart'>
              <span data-lift-chart-used={chart?.name || ''}>{chartText(chart, plan.radius_ft, capacity) || (plan.crane_id ? 'None. Capacity entered by hand.' : '')}</span>
            </Detail>
            <Detail label='Configuration'>{plan.crane_configuration}</Detail>
            {tandem ? (
              <>
                <Detail label='Second crane'>
                  {secondaryCrane ? (
                    <Link href={`/cranes/${secondaryCrane.id}`} className='text-primary hover:underline' data-lift-secondary-crane>
                      {secondaryCrane.asset.asset_number} {secondaryCrane.asset.name}
                    </Link>
                  ) : (
                    ''
                  )}
                  {secondaryCrane ? <span className='text-textSecondary block'>{`${CRANE_TYPES[secondaryCrane.crane_type] || secondaryCrane.crane_type}, rated ${formatLb(secondaryCrane.rated_capacity_lb)}`}</span> : null}
                </Detail>
                <Detail label='Second crane radius and boom'>
                  {[plan.secondary_radius_ft ? `${Number(plan.secondary_radius_ft)} ft radius` : null, plan.secondary_boom_length_ft ? `${Number(plan.secondary_boom_length_ft)} ft boom` : null]
                    .filter(Boolean)
                    .join(', ')}
                  {plan.secondary_deductions_lb ? `, deductions ${formatLb(plan.secondary_deductions_lb)}` : ''}
                </Detail>
                <Detail label='Second crane load chart'>
                  {chartText(secondaryChart, plan.secondary_radius_ft, tandem.secondary.capacity) || 'None. Capacity entered by hand.'}
                </Detail>
              </>
            ) : null}
          </dl>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Crew</CardTitle>
        </CardHeader>
        <CardContent className='overflow-x-auto p-0'>
          <table className='w-full border-collapse text-sm' data-lift-crew>
            <tbody>
              {crewRows.map(row => {
                const result = row.role ? crewStandingFor(crew, row.id, row.role, { on, noticeDays: settings.expiry_notice_days, craneType: row.craneType }) : null

                return (
                  <tr key={row.key} className='border-b last:border-0' data-lift-crew-row={row.key}>
                    <th className='w-48 px-4 py-2 text-left font-semibold'>{row.label}</th>
                    <td className='px-4 py-2'>{row.id ? people.get(row.id) || 'Unknown' : <span className='text-textSecondary'>Not named</span>}</td>
                    <td className='px-4 py-2'>
                      {row.id && result ? (
                        <span className='flex items-center gap-2'>
                          <Badge variant={result.wrongType ? 'destructive' : qualificationTone(result.standing)} data-crew-standing={result.wrongType ? 'wrong_type' : result.standing}>
                            {result.wrongType ? 'Not for this crane type' : QUALIFICATION_STANDING_LABELS[result.standing]}
                          </Badge>
                          {result.qualificationId ? (
                            <Link href={`/cranes/crew/${result.qualificationId}`} className='text-primary text-xs hover:underline'>
                              Qualification
                            </Link>
                          ) : null}
                        </span>
                      ) : null}
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Rigging</CardTitle>
        </CardHeader>
        <CardContent className='overflow-x-auto p-0'>
          {lines.length ? (
            <table className='w-full border-collapse text-sm' data-lift-rigging>
              <thead>
                <tr className='border-b text-left'>
                  <th className='px-4 py-2 font-semibold'>Tag</th>
                  <th className='px-4 py-2 font-semibold'>Type</th>
                  <th className='px-4 py-2 font-semibold'>WLL</th>
                  <th className='px-4 py-2 font-semibold'>Use</th>
                  <th className='px-4 py-2 font-semibold'>Rated as used</th>
                  <th className='px-4 py-2 font-semibold'>Its share</th>
                </tr>
              </thead>
              <tbody>
                {lines.map(line => {
                  const check = rated.get(line.rigging_item_id)
                  const short = check && plan.load_weight_lb ? Number(check.effective_wll_lb) < Number(check.required_lb) : false

                  return (
                    <tr key={line.id} className='border-b last:border-0' data-lift-rigging-row={line.item.tag_number}>
                      <td className='px-4 py-2'>
                        <Link href={`/cranes/rigging/${line.rigging_item_id}`} className='text-primary hover:underline'>
                          {line.item.tag_number}
                        </Link>
                      </td>
                      <td className='px-4 py-2'>{RIGGING_TYPES[line.item.item_type]?.label || line.item.item_type}</td>
                      <td className='px-4 py-2'>{formatLb(line.item.wll_lb)}</td>
                      <td className='px-4 py-2'>
                        {line.item.category === 'sling'
                          ? `${HITCHES[line.hitch] || line.hitch} at ${line.sling_angle_deg ?? 90}°`
                          : line.share === 'full' || line.item.category === 'below_hook'
                            ? 'Full load'
                            : 'One leg'}
                      </td>
                      <td className='px-4 py-2'>{check ? formatLb(check.effective_wll_lb) : ''}</td>
                      <td className='px-4 py-2'>
                        {check && plan.load_weight_lb ? formatLb(check.required_lb) : ''}
                        {check && plan.load_weight_lb ? (
                          <Badge variant={short ? 'destructive' : 'default'} className='ml-2'>
                            {short ? 'Not enough' : 'OK'}
                          </Badge>
                        ) : null}
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          ) : (
            <p className='text-textSecondary p-4 text-sm'>No rigging listed.</p>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Conditions, steps and hazards</CardTitle>
        </CardHeader>
        <CardContent>
          <dl className='grid gap-4 md:grid-cols-3'>
            <Detail label='Ground'>{plan.ground_conditions}</Detail>
            <Detail label='Wind limit'>{plan.wind_limit_mph ? `${plan.wind_limit_mph} mph` : ''}</Detail>
            <Detail label='Exclusion zone'>{plan.exclusion_zone}</Detail>
            <Detail label='Communication'>{plan.communication ? COMMUNICATION[plan.communication] || plan.communication : ''}</Detail>
            <Detail label='Power lines'>
              {plan.power_line_distance_ft === null || plan.power_line_distance_ft === undefined ? '' : `${Number(plan.power_line_distance_ft)} ft away`}
              {plan.power_line_measures ? `. ${plan.power_line_measures}` : ''}
            </Detail>
            <Detail label='Critical factors'>
              {[plan.multi_crane && 'More than one crane', plan.personnel_lift && 'Lifts personnel', plan.over_occupied && 'Over occupied areas', plan.blind_lift && 'Blind lift', plan.other_critical_reason]
                .filter(Boolean)
                .join(', ')}
            </Detail>
            <div className='md:col-span-3'>
              <Detail label='Steps'>{plan.steps}</Detail>
            </div>
            <div className='md:col-span-3'>
              <Detail label='Hazards and controls'>{plan.hazards}</Detail>
            </div>
          </dl>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Sign-off</CardTitle>
        </CardHeader>
        <CardContent>
          <dl className='grid gap-4 md:grid-cols-3'>
            <Detail label='Planned by'>{user(plan.planned_by)}</Detail>
            <Detail label='Submitted'>{plan.submitted_at ? `${user(plan.submitted_by)}, ${formatWhen(plan.submitted_at, timeZone)}` : ''}</Detail>
            <Detail label='Approved'>
              <span data-lift-approved-by={plan.approved_by || ''}>{plan.approved_at ? `${user(plan.approved_by)}, ${formatWhen(plan.approved_at, timeZone)}` : ''}</span>
            </Detail>
          </dl>
        </CardContent>
      </Card>

      <CraneIncidentLinks organizationId={organizationId} subject={{ column: 'lift_plan_id', id: plan.id }} canEdit={here.manage || here.approve || here.qualify} title='Incidents' />

      <Card>
        <CardHeader>
          <CardTitle>History</CardTitle>
        </CardHeader>
        <CardContent>
          {activity.length ? (
            <ul className='flex flex-col gap-1 text-sm' data-lift-history>
              {activity.map(row => (
                <li key={row.id}>
                  <span className='text-textSecondary'>{formatWhen(row.created_at, timeZone)}</span> · {row.actor_name || user(row.actor_user_id) || 'System'} ·{' '}
                  <span className='font-medium'>{ACTIVITY_LABELS[row.action] || row.action.replace(/_/g, ' ')}</span>
                  {row.message ? `: ${row.message}` : ''}
                </li>
              ))}
            </ul>
          ) : (
            <p className='text-textSecondary text-sm'>Nothing yet.</p>
          )}
        </CardContent>
      </Card>
    </div>
  )
}

export default LiftPlanPage
