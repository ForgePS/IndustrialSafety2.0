'use client'

import { useMemo, useState, useTransition } from 'react'

import { useRouter } from 'next/navigation'
import { Badge } from '@repo/ui/components/ui/badge'
import { Button } from '@repo/ui/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@repo/ui/components/ui/card'
import { toast } from '@repo/ui/utils/toast'

import type { LiftChartOption, LiftCraneOption, LiftRiggingOption } from '@/app/(back)/cranes/lifts/data'
import { saveLiftPlan } from '@/app/(back)/cranes/lifts/actions'
import type { CrewIndex } from '@/lib/forgeCraneCrewRules'
import { crewStandingFor } from '@/lib/forgeCraneCrewRules'
import type { CraneSettings, LiftPlanFields, LiftRiggingLine } from '@/lib/forgeCraneRules'
import {
  chartCapacity,
  chartDeductionsTotal,
  COMMUNICATION,
  craneGroup,
  DUE_LABELS,
  formatDate,
  formatLb,
  HITCHES,
  inspectionDue,
  liftMath,
  liftPlanProblems,
  PERSONNEL_LIFT_MAX_PERCENT,
  personnelNumbers,
  QUALIFICATION_STANDING_LABELS,
  qualificationTone,
  RIGGING_CATEGORY_LABELS,
  RIGGING_TYPES,
  WEIGHT_SOURCES
} from '@/lib/forgeCraneRules'

const field = 'bg-background w-full rounded-md border px-3 py-2 text-sm'

export type LiftFormValues = {
  title: string
  lift_date: string
  load_description: string
  load_weight_lb: string
  weight_source: string
  rigging_weight_lb: string
  deductions_lb: string
  crane_id: string
  radius_ft: string
  boom_length_ft: string
  capacity_at_radius_lb: string
  crane_configuration: string
  ground_conditions: string
  wind_limit_mph: string
  exclusion_zone: string
  communication: string
  steps: string
  hazards: string
  power_line_distance_ft: string
  power_line_measures: string
  other_critical_reason: string
  multi_crane: boolean
  personnel_lift: boolean
  over_occupied: boolean
  blind_lift: boolean
  operator_personnel_id: string
  rigger_personnel_id: string
  signal_personnel_id: string
  director_personnel_id: string
  load_chart_id: string
  tandem: boolean
  secondary_crane_id: string
  secondary_load_chart_id: string
  secondary_radius_ft: string
  secondary_boom_length_ft: string
  secondary_capacity_at_radius_lb: string
  secondary_deductions_lb: string
  primary_share_percent: string
  secondary_operator_personnel_id: string
  personnel_justification: string
  platform_description: string
  platform_rated_capacity_lb: string
  platform_weight_lb: string
  platform_max_occupants: string
  platform_occupants: string
  occupant_weight_lb: string
  platform_gear_weight_lb: string
  proof_test_on: string
  proof_test_load_lb: string
}

export type LiftFormLine = { rigging_item_id: string; hitch: string; sling_angle_deg: string; share: 'leg' | 'full' }

type CrewRoleKey = 'operator_personnel_id' | 'rigger_personnel_id' | 'signal_personnel_id' | 'director_personnel_id'

const CREW: { key: CrewRoleKey; label: string; role: 'operator' | 'rigger' | 'signal_person' | null; hint: string }[] = [
  { key: 'operator_personnel_id', label: 'Crane operator', role: 'operator', hint: 'Qualified for this type of crane.' },
  { key: 'rigger_personnel_id', label: 'Rigger', role: 'rigger', hint: 'A qualified rigger.' },
  { key: 'signal_personnel_id', label: 'Signal person', role: 'signal_person', hint: 'Needed for a blind lift; not the operator.' },
  { key: 'director_personnel_id', label: 'Lift director', role: null, hint: 'Needed for a critical lift.' }
]

/** What a chart says at a radius, in words (for the read-only capacity field). */
const chartReading = (chart: LiftChartOption | null, radius: string, interpolate: boolean) => {
  if (!chart) return null
  const cut = chartDeductionsTotal(chart)
  const reading = chartCapacity(chart.points, radius, { interpolate, deductions: cut })

  if (reading.capacity !== null)
    return {
      capacity: reading.capacity,
      note: `From "${chart.name}" at ${Number(radius)} ft${interpolate ? ' (interpolated)' : ''}${cut > 0 ? `: ${formatLb(reading.listed ?? 0)} listed less ${formatLb(cut)} of chart deductions` : ''}.`
    }
  if (reading.listed !== null && cut > 0) return { capacity: null, note: `The chart's deductions (${formatLb(cut)}) leave no capacity at this radius.` }
  if (reading.off === 'beyond') return { capacity: null, note: `The radius is beyond this chart (up to ${reading.max} ft).` }
  if (reading.off === 'inside') return { capacity: null, note: `The radius is inside this chart's minimum radius (${reading.min} ft).` }

  return { capacity: null, note: 'Enter the radius to read the chart.' }
}

const chartLabel = (chart: LiftChartOption) =>
  [chart.name, chart.boom_length_ft !== null ? `${chart.boom_length_ft} ft boom` : null, chart.archived_at ? 'archived' : null].filter(Boolean).join(' · ')

const round1 = (value: number) => Math.round(value * 10) / 10

const FLAGS: { key: 'multi_crane' | 'personnel_lift' | 'over_occupied' | 'blind_lift'; label: string }[] = [
  { key: 'multi_crane', label: 'More than one crane' },
  { key: 'personnel_lift', label: 'Lifts personnel' },
  { key: 'over_occupied', label: 'Over occupied areas' },
  { key: 'blind_lift', label: "Blind lift (the operator can't see the load)" }
]

/**
 * Port slice 20: write or change a draft lift plan: the lift, the crane, the rigging, the crew, the conditions and the
 * steps. The panel on the right works the numbers out as you type (liftMath / liftPlanProblems): gross load, % of the
 * crane's capacity at the radius, standard or critical and why, and each rigging line's rated capacity against its share
 * of the load. Drafts save with gaps; the database checks everything again (crane status, inspections and crew
 * qualifications too) when the plan is submitted.
 */
const LiftPlanForm = ({
  planId,
  initial,
  initialLines,
  cranes,
  secondaryCranes,
  charts,
  rigging,
  people,
  crew,
  settings,
  today
}: {
  planId: string | null
  initial: LiftFormValues
  initialLines: LiftFormLine[]
  cranes: LiftCraneOption[]
  secondaryCranes: LiftCraneOption[]
  charts: LiftChartOption[]
  rigging: LiftRiggingOption[]
  people: { id: string; name: string; employeeNumber: string | null }[]
  crew: CrewIndex
  settings: CraneSettings
  today: string
}) => {
  const router = useRouter()
  const [pending, startTransition] = useTransition()
  const [values, setValues] = useState<LiftFormValues>(initial)
  const [lines, setLines] = useState<LiftFormLine[]>(initialLines)
  const [adding, setAdding] = useState('')
  const [error, setError] = useState<{ message: string; detail?: string[] } | null>(null)

  const set = (key: keyof LiftFormValues) => (event: { target: { value: string } }) => setValues(current => ({ ...current, [key]: event.target.value }))
  const flag = (key: keyof LiftFormValues) => (event: { target: { checked: boolean } }) => setValues(current => ({ ...current, [key]: event.target.checked }))

  // Choosing another crane drops the chart chosen for the old one.
  const setCrane = (key: 'crane_id' | 'secondary_crane_id') => (event: { target: { value: string } }) =>
    setValues(current => ({ ...current, [key]: event.target.value, [key === 'crane_id' ? 'load_chart_id' : 'secondary_load_chart_id']: '' }))

  const crane = cranes.find(item => item.id === values.crane_id) || null
  const secondaryCrane = (values.tandem && secondaryCranes.find(item => item.id === values.secondary_crane_id)) || null
  const chartsFor = (craneId: string, selected: string) => charts.filter(chart => chart.crane_id === craneId && (!chart.archived_at || chart.id === selected))
  const primaryCharts = crane ? chartsFor(crane.id, values.load_chart_id) : []
  const secondaryCharts = secondaryCrane ? chartsFor(secondaryCrane.id, values.secondary_load_chart_id) : []
  const primaryChart = primaryCharts.find(chart => chart.id === values.load_chart_id) || null
  const secondaryChart = secondaryCharts.find(chart => chart.id === values.secondary_load_chart_id) || null
  const interpolate = Boolean(settings.chart_interpolation)
  const primaryReading = chartReading(primaryChart, values.radius_ft, interpolate)
  const secondaryReading = chartReading(secondaryChart, values.secondary_radius_ft, interpolate)
  const share = Number(values.primary_share_percent) || 50

  // The plan as the rules see it: a tandem lift is a multi-crane lift; without the toggle the second crane is ignored.
  const plan: LiftPlanFields & { crane_id: string } = useMemo(
    () => ({
      ...values,
      multi_crane: values.multi_crane || values.tandem,
      load_chart_id: primaryChart ? primaryChart.id : '',
      secondary_crane_id: values.tandem ? values.secondary_crane_id : '',
      secondary_load_chart_id: values.tandem && secondaryChart ? secondaryChart.id : '',
      secondary_operator_personnel_id: values.tandem ? values.secondary_operator_personnel_id : ''
    }),
    [values, primaryChart, secondaryChart]
  )

  const liftCharts = useMemo(() => ({ primary: primaryChart, secondary: secondaryChart }), [primaryChart, secondaryChart])
  const riggingById = useMemo(() => new Map(rigging.map(item => [item.id, item])), [rigging])
  const on = values.lift_date || today

  const mathLines: LiftRiggingLine[] = useMemo(
    () =>
      lines
        .map(line => {
          const item = riggingById.get(line.rigging_item_id)

          if (!item) return null
          const sling = item.category === 'sling'

          return {
            rigging_item_id: item.id,
            tag_number: item.tag_number,
            item_type: item.item_type,
            wll_lb: item.wll_lb,
            hitch: sling ? line.hitch || 'vertical' : 'none',
            sling_angle_deg: sling ? (line.sling_angle_deg === '' ? 90 : Number(line.sling_angle_deg)) : null,
            share: item.category === 'below_hook' ? 'full' : line.share
          } as LiftRiggingLine
        })
        .filter((line): line is LiftRiggingLine => Boolean(line)),
    [lines, riggingById]
  )

  const math = useMemo(() => liftMath(plan, mathLines, settings, liftCharts), [plan, mathLines, settings, liftCharts])
  const personnel = useMemo(() => personnelNumbers(plan), [plan])
  const problems = useMemo(() => liftPlanProblems(plan, mathLines, settings, crane, secondaryCrane, liftCharts), [plan, mathLines, settings, crane, secondaryCrane, liftCharts])

  // What the page can also see from the records it has (the database repeats these on submit).
  const checks = useMemo(() => {
    const found: string[] = []

    for (const [item, label] of [
      [crane, 'crane'],
      [secondaryCrane, 'second crane']
    ] as const) {
      if (!item) continue
      if (item.status === 'out_of_service') found.push(`The ${label} is out of service.`)
      else if (item.status !== 'active') found.push(`The ${label} is not in service.`)
      const due = inspectionDue(item.periodic_inspected_on, settings.periodic_months, on)

      if (due.standing === 'none') found.push(`The ${label} has no periodic (annual) inspection on record.`)
      else if (due.standing === 'overdue') found.push(`The ${label}'s periodic inspection is overdue (last done ${formatDate(item.periodic_inspected_on)}).`)
    }

    for (const line of mathLines) {
      const item = riggingById.get(line.rigging_item_id)

      if (!item) continue
      if (item.status !== 'in_service') found.push(`${item.tag_number} is ${item.status === 'destroyed' ? 'destroyed' : 'removed from service'}.`)
      const due = inspectionDue(item.last_inspected_on, settings.rigging_inspection_months, on)

      if (due.standing === 'none') found.push(`${item.tag_number} has no inspection on record.`)
      else if (due.standing === 'overdue') found.push(`${item.tag_number}'s inspection is overdue (last done ${formatDate(item.last_inspected_on)}).`)
    }

    if (settings.require_qualified_crew) {
      for (const member of CREW) {
        if (!member.role || !values[member.key]) continue
        if (member.role === 'signal_person' && values.signal_personnel_id === values.operator_personnel_id) continue
        const result = crewStandingFor(crew, values[member.key], member.role, { on, noticeDays: settings.expiry_notice_days, craneType: crane?.crane_type })
        const name = people.find(person => person.id === values[member.key])?.name || 'This person'

        if (result.standing === 'none') found.push(`${name} is not a qualified ${member.label.toLowerCase()}.`)
        else if (!['active', 'expiring'].includes(result.standing)) found.push(`${name}'s ${member.label.toLowerCase()} qualification: ${QUALIFICATION_STANDING_LABELS[result.standing].toLowerCase()}.`)
        else if (result.wrongType) found.push(`${name} is not qualified to operate a ${crane?.typeLabel.toLowerCase()}.`)
      }

      if (secondaryCrane && values.secondary_operator_personnel_id && values.secondary_operator_personnel_id !== values.operator_personnel_id) {
        const result = crewStandingFor(crew, values.secondary_operator_personnel_id, 'operator', { on, noticeDays: settings.expiry_notice_days, craneType: secondaryCrane.crane_type })
        const name = people.find(person => person.id === values.secondary_operator_personnel_id)?.name || 'This person'

        if (result.standing === 'none') found.push(`Second crane: ${name} is not a qualified crane operator.`)
        else if (!['active', 'expiring'].includes(result.standing)) found.push(`Second crane: ${name}'s crane operator qualification: ${QUALIFICATION_STANDING_LABELS[result.standing].toLowerCase()}.`)
        else if (result.wrongType) found.push(`Second crane: ${name} is not qualified to operate a ${secondaryCrane.typeLabel.toLowerCase()}.`)
      }
    }

    return found
  }, [crane, secondaryCrane, mathLines, riggingById, settings, on, values, crew, people])

  const secondaryOperator = secondaryCrane
    ? crewStandingFor(crew, values.secondary_operator_personnel_id, 'operator', { on, noticeDays: settings.expiry_notice_days, craneType: secondaryCrane.crane_type })
    : null

  const available = rigging.filter(item => item.status === 'in_service' && !lines.some(line => line.rigging_item_id === item.id))

  const addLine = () => {
    const item = riggingById.get(adding)

    if (!item) return
    setLines(current => [...current, { rigging_item_id: item.id, hitch: item.category === 'sling' ? 'vertical' : 'none', sling_angle_deg: item.category === 'sling' ? '90' : '', share: item.category === 'below_hook' ? 'full' : 'leg' }])
    setAdding('')
  }

  const setLine = (id: string, patch: Partial<LiftFormLine>) => setLines(current => current.map(line => (line.rigging_item_id === id ? { ...line, ...patch } : line)))

  const percentWidth = math.percent === null ? 0 : Math.min(100, Math.max(0, math.percent))
  const barTone = math.percent === null ? 'bg-muted' : math.percent > 100 ? 'bg-error' : math.percent >= settings.critical_lift_percent ? 'bg-warning' : 'bg-primary'

  const save = () => {
    setError(null)
    startTransition(async () => {
      const capacityText = (reading: ReturnType<typeof chartReading>) => (reading?.capacity === null || reading?.capacity === undefined ? '' : String(reading.capacity))

      const result = await saveLiftPlan(
        planId,
        {
          ...values,
          load_chart_id: primaryChart ? primaryChart.id : '',
          capacity_at_radius_lb: primaryChart ? capacityText(primaryReading) : values.capacity_at_radius_lb,
          secondary_load_chart_id: secondaryChart ? secondaryChart.id : '',
          secondary_capacity_at_radius_lb: secondaryChart ? capacityText(secondaryReading) : values.secondary_capacity_at_radius_lb
        },
        lines.map(line => ({ ...line }))
      )

      if (result.error) {
        setError({ message: result.error, detail: result.detail })

        return void toast('error', result.error)
      }

      toast('success', result.message || 'Saved.')
      router.push(`/cranes/lifts/${result.id}`)
      router.refresh()
    })
  }

  const section = 'flex flex-col gap-4'

  return (
    <form
      className='grid gap-6 lg:grid-cols-[minmax(0,1fr)_22rem]'
      data-lift-form
      noValidate
      onSubmit={event => {
        event.preventDefault()
        save()
      }}
    >
      <div className='flex min-w-0 flex-col gap-6'>
        <fieldset disabled={pending} className={section} data-lift-section='lift'>
          <legend className='mb-2 text-lg font-semibold'>Lift</legend>
          <label className='flex flex-col gap-1 text-sm font-medium'>
            Title
            <input name='title' maxLength={300} value={values.title} onChange={set('title')} placeholder='For example: set the new chiller on the roof' className={field} />
          </label>
          <div className='grid gap-4 md:grid-cols-2'>
            <label className='flex flex-col gap-1 text-sm font-medium'>
              Lift date
              <input type='date' name='lift_date' min={today} value={values.lift_date} onChange={set('lift_date')} className={field} />
            </label>
            <label className='flex flex-col gap-1 text-sm font-medium'>
              Load weight (lb)
              <input type='number' name='load_weight_lb' min={0} step='any' value={values.personnel_lift && personnel.load !== null ? String(personnel.load) : values.load_weight_lb} onChange={set('load_weight_lb')} readOnly={values.personnel_lift && personnel.load !== null} className={field} />
            </label>
            <label className='flex flex-col gap-1 text-sm font-medium'>
              How the weight is known
              <select name='weight_source' value={values.weight_source} onChange={set('weight_source')} className={field}>
                <option value=''>Choose</option>
                {Object.entries(WEIGHT_SOURCES).map(([value, label]) => (
                  <option key={value} value={value}>
                    {label}
                  </option>
                ))}
              </select>
            </label>
          </div>
          <label className='flex flex-col gap-1 text-sm font-medium'>
            Load
            <textarea name='load_description' rows={2} maxLength={2000} value={values.load_description} onChange={set('load_description')} placeholder='What is lifted, its size and pick points' className={field} />
          </label>
        </fieldset>

        <fieldset disabled={pending} className={section} data-lift-section='crane'>
          <legend className='mb-2 text-lg font-semibold'>Crane</legend>
          <label className='flex flex-col gap-1 text-sm font-medium'>
            Crane
            <select name='crane_id' value={values.crane_id} onChange={setCrane('crane_id')} className={field}>
              <option value=''>Choose a crane</option>
              {cranes.map(item => (
                <option key={item.id} value={item.id}>
                  {item.label} · {item.typeLabel} · {formatLb(item.rated_capacity_lb)}
                  {item.status !== 'active' ? ' · out of service' : ''}
                </option>
              ))}
            </select>
          </label>
          {crane ? (
            <p className='text-textSecondary text-sm' data-crane-summary>
              {crane.typeLabel}, rated {formatLb(crane.rated_capacity_lb)}
              {crane.max_radius_ft ? `, maximum radius ${crane.max_radius_ft} ft` : ''}. Periodic inspection:{' '}
              {DUE_LABELS[inspectionDue(crane.periodic_inspected_on, settings.periodic_months, on, settings.expiry_notice_days).standing].toLowerCase()}
              {crane.periodic_inspected_on ? ` (last done ${formatDate(crane.periodic_inspected_on)})` : ''}.
            </p>
          ) : null}
          {crane ? (
            <label className='flex flex-col gap-1 text-sm font-medium'>
              Load chart
              <select name='load_chart_id' value={primaryChart ? primaryChart.id : ''} onChange={set('load_chart_id')} className={field}>
                <option value=''>None – enter the capacity by hand</option>
                {primaryCharts.map(chart => (
                  <option key={chart.id} value={chart.id}>
                    {chartLabel(chart)}
                  </option>
                ))}
              </select>
            </label>
          ) : null}
          <div className='grid gap-4 md:grid-cols-2'>
            <label className='flex flex-col gap-1 text-sm font-medium'>
              Radius (ft){crane && ['mobile', 'tower'].includes(craneGroup(crane.crane_type)) ? '' : ' (optional)'}
              <input type='number' name='radius_ft' min={0} step='any' value={values.radius_ft} onChange={set('radius_ft')} className={field} />
            </label>
            <label className='flex flex-col gap-1 text-sm font-medium'>
              Boom length (ft)
              <input type='number' name='boom_length_ft' min={0} step='any' value={values.boom_length_ft} onChange={set('boom_length_ft')} className={field} />
            </label>
            <label className='flex flex-col gap-1 text-sm font-medium'>
              Capacity at this radius (lb, from the load chart)
              {primaryChart ? (
                <>
                  <input type='number' name='capacity_at_radius_lb' readOnly value={primaryReading?.capacity ?? ''} className={field + ' bg-muted'} data-chart-capacity={primaryReading?.capacity ?? ''} />
                  <span className={'text-xs font-normal ' + (primaryReading?.capacity === null ? 'text-error' : 'text-textSecondary')} data-chart-reading>
                    {primaryReading?.note}
                  </span>
                </>
              ) : (
                <input type='number' name='capacity_at_radius_lb' min={0} step='any' value={values.capacity_at_radius_lb} onChange={set('capacity_at_radius_lb')} className={field} />
              )}
            </label>
            <label className='flex flex-col gap-1 text-sm font-medium'>
              Deductions (lb: hook block, stowed jib...)
              <input type='number' name='deductions_lb' min={0} step='any' value={values.deductions_lb} onChange={set('deductions_lb')} className={field} />
            </label>
            <label className='flex flex-col gap-1 text-sm font-medium'>
              Rigging weight (lb)
              <input type='number' name='rigging_weight_lb' min={0} step='any' value={values.rigging_weight_lb} onChange={set('rigging_weight_lb')} className={field} />
            </label>
          </div>
          <label className='flex flex-col gap-1 text-sm font-medium'>
            Configuration
            <textarea name='crane_configuration' rows={2} maxLength={1000} value={values.crane_configuration} onChange={set('crane_configuration')} placeholder='Outriggers, counterweight, boom and jib' className={field} />
          </label>
          <label className='flex items-center gap-2 text-sm font-medium'>
            <input type='checkbox' name='tandem' checked={values.tandem} onChange={flag('tandem')} data-tandem-toggle />
            Two-crane (tandem) lift
          </label>
        </fieldset>

        {values.tandem ? (
          <fieldset disabled={pending} className={section} data-lift-section='second-crane'>
            <legend className='mb-2 text-lg font-semibold'>Second crane</legend>
            <label className='flex flex-col gap-1 text-sm font-medium'>
              Second crane
              <select name='secondary_crane_id' value={values.secondary_crane_id} onChange={setCrane('secondary_crane_id')} className={field}>
                <option value=''>Choose a crane</option>
                {secondaryCranes
                  .filter(item => item.id !== values.crane_id)
                  .map(item => (
                    <option key={item.id} value={item.id}>
                      {item.label} · {item.typeLabel} · {formatLb(item.rated_capacity_lb)}
                      {item.status !== 'active' ? ' · out of service' : ''}
                    </option>
                  ))}
              </select>
            </label>
            {secondaryCrane ? (
              <>
                <p className='text-textSecondary text-sm' data-secondary-crane-summary>
                  {secondaryCrane.typeLabel}, rated {formatLb(secondaryCrane.rated_capacity_lb)}
                  {secondaryCrane.max_radius_ft ? `, maximum radius ${secondaryCrane.max_radius_ft} ft` : ''}.
                </p>
                <label className='flex flex-col gap-1 text-sm font-medium'>
                  Second crane&apos;s load chart
                  <select name='secondary_load_chart_id' value={secondaryChart ? secondaryChart.id : ''} onChange={set('secondary_load_chart_id')} className={field}>
                    <option value=''>None – enter the capacity by hand</option>
                    {secondaryCharts.map(chart => (
                      <option key={chart.id} value={chart.id}>
                        {chartLabel(chart)}
                      </option>
                    ))}
                  </select>
                </label>
              </>
            ) : null}
            <div className='grid gap-4 md:grid-cols-2'>
              <label className='flex flex-col gap-1 text-sm font-medium'>
                Second crane&apos;s radius (ft){secondaryCrane && ['mobile', 'tower'].includes(craneGroup(secondaryCrane.crane_type)) ? '' : ' (optional)'}
                <input type='number' name='secondary_radius_ft' min={0} step='any' value={values.secondary_radius_ft} onChange={set('secondary_radius_ft')} className={field} />
              </label>
              <label className='flex flex-col gap-1 text-sm font-medium'>
                Second crane&apos;s boom length (ft)
                <input type='number' name='secondary_boom_length_ft' min={0} step='any' value={values.secondary_boom_length_ft} onChange={set('secondary_boom_length_ft')} className={field} />
              </label>
              <label className='flex flex-col gap-1 text-sm font-medium'>
                Second crane&apos;s capacity at its radius (lb)
                {secondaryChart ? (
                  <>
                    <input
                      type='number'
                      name='secondary_capacity_at_radius_lb'
                      readOnly
                      value={secondaryReading?.capacity ?? ''}
                      className={field + ' bg-muted'}
                      data-secondary-chart-capacity={secondaryReading?.capacity ?? ''}
                    />
                    <span className={'text-xs font-normal ' + (secondaryReading?.capacity === null ? 'text-error' : 'text-textSecondary')} data-secondary-chart-reading>
                      {secondaryReading?.note}
                    </span>
                  </>
                ) : (
                  <input
                    type='number'
                    name='secondary_capacity_at_radius_lb'
                    min={0}
                    step='any'
                    value={values.secondary_capacity_at_radius_lb}
                    onChange={set('secondary_capacity_at_radius_lb')}
                    className={field}
                  />
                )}
              </label>
              <label className='flex flex-col gap-1 text-sm font-medium'>
                Second crane&apos;s deductions (lb)
                <input type='number' name='secondary_deductions_lb' min={0} step='any' value={values.secondary_deductions_lb} onChange={set('secondary_deductions_lb')} className={field} />
              </label>
              <label className='flex flex-col gap-1 text-sm font-medium'>
                First crane&apos;s share of the load (%)
                <input type='number' name='primary_share_percent' min={1} max={99} step='any' value={values.primary_share_percent} onChange={set('primary_share_percent')} className={field} />
                <span className='text-textSecondary text-xs font-normal' data-secondary-share={round1(100 - share)}>
                  The second crane carries {round1(100 - share)}%. Each crane may carry at most {settings.tandem_max_percent}% of its capacity.
                </span>
              </label>
              <label className='flex flex-col gap-1 text-sm font-medium' data-crew-picker='secondary_operator_personnel_id'>
                Second crane&apos;s operator
                <select name='secondary_operator_personnel_id' value={values.secondary_operator_personnel_id} onChange={set('secondary_operator_personnel_id')} className={field}>
                  <option value=''>Choose a person</option>
                  {people.map(person => (
                    <option key={person.id} value={person.id}>
                      {person.name}
                      {person.employeeNumber ? ` (${person.employeeNumber})` : ''}
                    </option>
                  ))}
                </select>
                <span className='text-textSecondary flex flex-wrap items-center gap-2 text-xs font-normal'>
                  {values.secondary_operator_personnel_id && secondaryOperator ? (
                    <Badge variant={secondaryOperator.wrongType ? 'destructive' : qualificationTone(secondaryOperator.standing)} data-crew-standing={secondaryOperator.wrongType ? 'wrong_type' : secondaryOperator.standing}>
                      {secondaryOperator.wrongType ? 'Not for this crane type' : QUALIFICATION_STANDING_LABELS[secondaryOperator.standing]}
                    </Badge>
                  ) : null}
                  Not the first crane&apos;s operator.
                </span>
              </label>
            </div>
          </fieldset>
        ) : null}

        <fieldset disabled={pending} className={section} data-lift-section='rigging'>
          <legend className='mb-2 text-lg font-semibold'>Rigging</legend>
          <div className='flex flex-wrap items-end gap-2'>
            <label className='flex min-w-64 flex-1 flex-col gap-1 text-sm font-medium'>
              Add rigging in service
              <select name='add_rigging' value={adding} onChange={event => setAdding(event.target.value)} className={field}>
                <option value=''>Choose an item</option>
                {available.map(item => (
                  <option key={item.id} value={item.id}>
                    {item.tag_number} · {RIGGING_TYPES[item.item_type]?.label || item.item_type} · {formatLb(item.wll_lb)}
                  </option>
                ))}
              </select>
            </label>
            <Button type='button' variant='outline' onClick={addLine} disabled={!adding} data-add-rigging>
              Add
            </Button>
          </div>
          {lines.length ? (
            <div className='overflow-x-auto'>
              <table className='w-full border-collapse text-sm' data-rigging-lines>
                <thead>
                  <tr className='border-b text-left'>
                    <th className='px-2 py-1 font-semibold'>Item</th>
                    <th className='px-2 py-1 font-semibold'>How it is used</th>
                    <th className='px-2 py-1 font-semibold'>Rated</th>
                    <th className='px-2 py-1 font-semibold'>Its share</th>
                    <th className='px-2 py-1' />
                  </tr>
                </thead>
                <tbody>
                  {lines.map(line => {
                    const item = riggingById.get(line.rigging_item_id)
                    const live = math.lines.find(row => row.rigging_item_id === line.rigging_item_id)

                    if (!item) return null

                    return (
                      <tr key={line.rigging_item_id} className='border-b align-top last:border-0' data-rigging-line={item.tag_number}>
                        <td className='px-2 py-2'>
                          <span className='font-medium'>{item.tag_number}</span>
                          <span className='text-textSecondary block text-xs'>
                            {RIGGING_TYPES[item.item_type]?.label || item.item_type} · WLL {formatLb(item.wll_lb)}
                          </span>
                        </td>
                        <td className='px-2 py-2'>
                          {item.category === 'sling' ? (
                            <div className='flex flex-wrap gap-2'>
                              <select aria-label={`Hitch for ${item.tag_number}`} name='hitch' value={line.hitch} onChange={event => setLine(item.id, { hitch: event.target.value })} className='bg-background rounded-md border px-2 py-1 text-sm'>
                                {['vertical', 'choker', 'basket'].map(hitch => (
                                  <option key={hitch} value={hitch}>
                                    {HITCHES[hitch]}
                                  </option>
                                ))}
                              </select>
                              <label className='flex items-center gap-1 text-xs'>
                                Angle
                                <input
                                  type='number'
                                  name='sling_angle_deg'
                                  min={1}
                                  max={90}
                                  value={line.sling_angle_deg}
                                  onChange={event => setLine(item.id, { sling_angle_deg: event.target.value })}
                                  className='bg-background w-16 rounded-md border px-2 py-1 text-sm'
                                />
                                °
                              </label>
                            </div>
                          ) : item.category === 'hardware' ? (
                            <select aria-label={`Share for ${item.tag_number}`} name='share' value={line.share} onChange={event => setLine(item.id, { share: event.target.value as 'leg' | 'full' })} className='bg-background rounded-md border px-2 py-1 text-sm'>
                              <option value='leg'>On one leg</option>
                              <option value='full'>Carries the full load</option>
                            </select>
                          ) : (
                            <span className='text-textSecondary text-xs'>{RIGGING_CATEGORY_LABELS.below_hook}: carries the full load</span>
                          )}
                        </td>
                        <td className='px-2 py-2' data-line-rated={live?.effective ?? ''}>
                          {live ? formatLb(live.effective) : ''}
                        </td>
                        <td className='px-2 py-2' data-line-required={live?.required ?? ''}>
                          {live && math.gross !== null ? formatLb(live.required) : ''}
                          {live && math.gross !== null ? (
                            <Badge variant={live.ok ? 'default' : 'destructive'} className='ml-2' data-line-ok={live.ok ? 'yes' : 'no'}>
                              {live.ok ? 'OK' : 'Not enough'}
                            </Badge>
                          ) : null}
                        </td>
                        <td className='px-2 py-2 text-right'>
                          <Button type='button' variant='ghost' size='sm' onClick={() => setLines(current => current.filter(row => row.rigging_item_id !== item.id))} data-remove-rigging>
                            Remove
                          </Button>
                        </td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </div>
          ) : (
            <p className='text-textSecondary text-sm'>No rigging listed yet.</p>
          )}
        </fieldset>

        <fieldset disabled={pending} className={section} data-lift-section='crew'>
          <legend className='mb-2 text-lg font-semibold'>Crew</legend>
          <div className='grid gap-4 md:grid-cols-2'>
            {CREW.map(member => {
              const value = values[member.key]
              const result = member.role ? crewStandingFor(crew, value, member.role, { on, noticeDays: settings.expiry_notice_days, craneType: crane?.crane_type }) : null

              return (
                <label key={member.key} className='flex flex-col gap-1 text-sm font-medium' data-crew-picker={member.key}>
                  {member.label}
                  <select name={member.key} value={value} onChange={set(member.key)} className={field}>
                    <option value=''>Choose a person</option>
                    {people.map(person => (
                      <option key={person.id} value={person.id}>
                        {person.name}
                        {person.employeeNumber ? ` (${person.employeeNumber})` : ''}
                      </option>
                    ))}
                  </select>
                  <span className='text-textSecondary flex flex-wrap items-center gap-2 text-xs font-normal'>
                    {value && result ? (
                      <Badge variant={result.wrongType ? 'destructive' : qualificationTone(result.standing)} data-crew-standing={result.wrongType ? 'wrong_type' : result.standing}>
                        {result.wrongType ? 'Not for this crane type' : QUALIFICATION_STANDING_LABELS[result.standing]}
                      </Badge>
                    ) : null}
                    {member.hint}
                  </span>
                </label>
              )
            })}
          </div>
        </fieldset>

        <fieldset disabled={pending} className={section} data-lift-section='conditions'>
          <legend className='mb-2 text-lg font-semibold'>Conditions</legend>
          <div className='grid gap-4 md:grid-cols-2'>
            <label className='flex flex-col gap-1 text-sm font-medium'>
              Ground conditions
              <input name='ground_conditions' maxLength={1000} value={values.ground_conditions} onChange={set('ground_conditions')} placeholder='Firm, level; cribbing under the outriggers' className={field} />
            </label>
            <label className='flex flex-col gap-1 text-sm font-medium'>
              Wind limit (mph)
              <input type='number' name='wind_limit_mph' min={1} max={100} value={values.wind_limit_mph} onChange={set('wind_limit_mph')} className={field} />
            </label>
            <label className='flex flex-col gap-1 text-sm font-medium'>
              Exclusion zone
              <input name='exclusion_zone' maxLength={1000} value={values.exclusion_zone} onChange={set('exclusion_zone')} placeholder='Barricades, spotters, area closed' className={field} />
            </label>
            <label className='flex flex-col gap-1 text-sm font-medium'>
              Communication
              <select name='communication' value={values.communication} onChange={set('communication')} className={field}>
                <option value=''>Choose</option>
                {Object.entries(COMMUNICATION).map(([value, label]) => (
                  <option key={value} value={value}>
                    {label}
                  </option>
                ))}
              </select>
            </label>
            <label className='flex flex-col gap-1 text-sm font-medium'>
              Distance to power lines (ft, blank if none nearby)
              <input type='number' name='power_line_distance_ft' min={0} step='any' value={values.power_line_distance_ft} onChange={set('power_line_distance_ft')} className={field} />
            </label>
          </div>
          {math.nearPowerLines ? (
            <label className='flex flex-col gap-1 text-sm font-medium'>
              Power line precautions (OSHA 1926.1408)
              <textarea
                name='power_line_measures'
                rows={2}
                maxLength={2000}
                value={values.power_line_measures}
                onChange={set('power_line_measures')}
                placeholder='De-energized and grounded, a dedicated spotter, a proximity alarm or a range limiter'
                className={field}
              />
            </label>
          ) : null}
          <div className='grid gap-2 md:grid-cols-2'>
            {FLAGS.map(item => (
              <label key={item.key} className='flex items-center gap-2 text-sm'>
                <input
                  type='checkbox'
                  name={item.key}
                  checked={item.key === 'multi_crane' ? values.multi_crane || values.tandem : values[item.key]}
                  disabled={item.key === 'multi_crane' && values.tandem}
                  onChange={flag(item.key)}
                />
                {item.label}
              </label>
            ))}
          </div>
          <label className='flex flex-col gap-1 text-sm font-medium'>
            Other reason this is a critical lift (optional)
            <input name='other_critical_reason' maxLength={500} value={values.other_critical_reason} onChange={set('other_critical_reason')} className={field} />
          </label>
        </fieldset>

        {values.personnel_lift ? (
          <fieldset disabled={pending} className={section} data-lift-section='personnel'>
            <legend className='mb-2 text-lg font-semibold'>Lifting personnel (OSHA 1926.1431)</legend>
            <p className='text-textSecondary text-sm'>
              A crane may hoist people only when conventional means of reaching the work area would be more hazardous or are not possible. The lift&apos;s load is the loaded
              platform (platform, people and gear), and the loaded platform with its rigging may use at most {PERSONNEL_LIFT_MAX_PERCENT}% of the crane&apos;s capacity at the
              radius. The pre-lift meeting and the trial lift are recorded on the day, once the plan is approved.
            </p>
            <label className='flex flex-col gap-1 text-sm font-medium'>
              Why a crane and platform (not a ladder, scaffold or aerial lift)
              <textarea name='personnel_justification' rows={3} maxLength={2000} value={values.personnel_justification} onChange={set('personnel_justification')} className={field} />
            </label>
            <label className='flex flex-col gap-1 text-sm font-medium'>
              Personnel platform
              <input name='platform_description' maxLength={500} value={values.platform_description} onChange={set('platform_description')} placeholder='Make, model, serial or tag' className={field} />
            </label>
            <div className='grid gap-3 md:grid-cols-2'>
              {(
                [
                  ['platform_rated_capacity_lb', 'Platform rated capacity (lb)'],
                  ['platform_weight_lb', 'Empty platform weight (lb)'],
                  ['platform_max_occupants', 'Most people it is rated for'],
                  ['platform_occupants', 'People riding this lift'],
                  ['occupant_weight_lb', 'Weight of the people (lb)'],
                  ['platform_gear_weight_lb', 'Tools and materials (lb)'],
                  ['proof_test_load_lb', 'Proof test load (lb)']
                ] as const
              ).map(([key, label]) => (
                <label key={key} className='flex flex-col gap-1 text-sm font-medium'>
                  {label}
                  <input
                    type='number'
                    name={key}
                    min={0}
                    step={key === 'platform_max_occupants' || key === 'platform_occupants' ? 1 : 'any'}
                    value={values[key]}
                    onChange={set(key)}
                    className={field}
                  />
                </label>
              ))}
              <label className='flex flex-col gap-1 text-sm font-medium'>
                Proof test date
                <input type='date' name='proof_test_on' max={today} value={values.proof_test_on} onChange={set('proof_test_on')} className={field} />
              </label>
            </div>
            <p className='text-sm' data-personnel-numbers={personnel.load ?? ''}>
              Loaded platform: {personnel.load === null ? '—' : formatLb(personnel.load)}
              {personnel.proofNeeded !== null ? ` · proof test needed: at least ${formatLb(personnel.proofNeeded)} (125% of rated), held 5 minutes` : ''}
            </p>
          </fieldset>
        ) : null}

        <fieldset disabled={pending} className={section} data-lift-section='steps'>
          <legend className='mb-2 text-lg font-semibold'>Steps and hazards</legend>
          <label className='flex flex-col gap-1 text-sm font-medium'>
            Lift steps
            <textarea name='steps' rows={5} maxLength={8000} value={values.steps} onChange={set('steps')} placeholder='One step per line: rig, test lift, swing, set, unhook' className={field} />
          </label>
          <label className='flex flex-col gap-1 text-sm font-medium'>
            Hazards and controls
            <textarea name='hazards' rows={3} maxLength={4000} value={values.hazards} onChange={set('hazards')} className={field} />
          </label>
        </fieldset>

        {error ? (
          <div className='border-error text-error rounded-md border p-3 text-sm' data-lift-error>
            <p className='font-semibold'>{error.message}</p>
            {error.detail && error.detail.length > 1 ? (
              <ul className='mt-1 list-disc pl-5' data-lift-error-detail>
                {error.detail.map(line => (
                  <li key={line}>{line}</li>
                ))}
              </ul>
            ) : null}
          </div>
        ) : null}

        <div className='flex gap-2'>
          <Button type='submit' disabled={pending} data-lift-save>
            {pending ? 'Saving...' : 'Save draft'}
          </Button>
          <Button type='button' variant='outline' disabled={pending} onClick={() => router.back()}>
            Cancel
          </Button>
        </div>
      </div>

      <div className='lg:sticky lg:top-4 lg:self-start'>
        <Card data-live-panel>
          <CardHeader>
            <CardTitle className='text-lg'>The numbers</CardTitle>
          </CardHeader>
          <CardContent className='flex flex-col gap-4 text-sm'>
            <div className='grid grid-cols-2 gap-2'>
              <div>
                <p className='text-textSecondary text-xs uppercase'>Gross load</p>
                <p className='text-lg font-semibold' data-live-gross={math.gross ?? ''}>
                  {math.gross === null ? '—' : formatLb(math.gross)}
                </p>
              </div>
              <div>
                <p className='text-textSecondary text-xs uppercase'>Of capacity</p>
                <p className='text-lg font-semibold' data-live-percent={math.percent ?? ''}>
                  {math.percent === null ? '—' : `${math.percent}%`}
                </p>
                {values.personnel_lift ? (
                  <p className='text-textSecondary text-xs' data-live-personnel-limit>
                    Personnel lift: at most {PERSONNEL_LIFT_MAX_PERCENT}%
                  </p>
                ) : null}
              </div>
            </div>
            <div className='bg-muted h-3 w-full overflow-hidden rounded-full' aria-hidden>
              <div className={'h-full ' + barTone} style={{ width: `${percentWidth}%` }} />
            </div>
            <p className='text-textSecondary text-xs'>Load + rigging + deductions, against the capacity at the radius. Critical from {settings.critical_lift_percent}%.</p>
            {math.tandem ? (
              <div className='flex flex-col gap-2' data-live-tandem data-live-tandem-limit={settings.tandem_max_percent}>
                <p className='font-semibold'>Tandem lift: each crane at most {settings.tandem_max_percent}% of its capacity</p>
                {[
                  { key: 'primary', label: 'First crane', share: math.share, load: math.primaryGross, capacity: math.capacity, percent: math.percent },
                  { key: 'secondary', label: 'Second crane', share: math.share === null ? null : round1(100 - math.share), load: math.secondaryGross, capacity: math.secondaryCapacity, percent: math.secondaryPercent }
                ].map(side => (
                  <div
                    key={side.key}
                    className='rounded-md border p-2'
                    data-live-crane={side.key}
                    data-live-crane-share={side.share ?? ''}
                    data-live-crane-load={side.load ?? ''}
                    data-live-crane-percent={side.percent ?? ''}
                  >
                    <p className='font-medium'>
                      {side.label}: {side.share ?? '—'}% of the load
                    </p>
                    <p className='text-textSecondary text-xs'>
                      {side.load === null ? '—' : formatLb(side.load)} of {side.capacity ? formatLb(side.capacity) : '—'} ·{' '}
                      <span className={side.percent !== null && side.percent > settings.tandem_max_percent ? 'text-error font-semibold' : ''}>{side.percent === null ? '—' : `${side.percent}%`}</span>
                    </p>
                  </div>
                ))}
              </div>
            ) : null}
            <div>
              <Badge variant={math.category === 'critical' ? 'destructive' : 'default'} data-live-category={math.category}>
                {math.category === 'critical' ? 'Critical lift' : 'Standard lift'}
              </Badge>
              {math.criticalReasons.length ? (
                <ul className='mt-2 list-disc pl-5' data-live-reasons>
                  {math.criticalReasons.map(reason => (
                    <li key={reason}>{reason}</li>
                  ))}
                </ul>
              ) : null}
            </div>
            {problems.length ? (
              <div>
                <p className='font-semibold'>Before it can be submitted</p>
                <ul className='text-error mt-1 list-disc pl-5' data-live-problems>
                  {problems.map(problem => (
                    <li key={problem}>{problem}</li>
                  ))}
                </ul>
              </div>
            ) : (
              <p className='font-semibold' data-live-ready>
                Nothing missing on the form.
              </p>
            )}
            {checks.length ? (
              <div>
                <p className='font-semibold'>Crane, rigging and crew</p>
                <ul className='text-error mt-1 list-disc pl-5' data-live-checks>
                  {checks.map(check => (
                    <li key={check}>{check}</li>
                  ))}
                </ul>
              </div>
            ) : null}
          </CardContent>
        </Card>
      </div>
    </form>
  )
}

export default LiftPlanForm
