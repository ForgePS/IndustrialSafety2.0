import { createServiceRoleClient } from '@repo/supabase/server'

import {
  ANALYTICS_PERIOD_KEYS,
  ANALYTICS_PERIODS,
  CAPA_DONE,
  CAPA_OPEN,
  HOURS_SOURCE_NOTES,
  INCIDENT_OPEN,
  INSPECTION_DONE,
  NO_GROUP_LABEL,
  OBSERVATION_OPEN,
  PERF_GROUP_BY,
  PERF_SECTIONS,
  allocateHours,
  computeSafetyIndex,
  countBy,
  employeeReasons,
  employeeScore,
  groupScore,
  inRange,
  insightsFor,
  isHighRiskBand,
  isPositiveObservation,
  isUnsafeObservation,
  isoDay,
  monthlyCounts,
  percent,
  parseEmployeeLimit,
  parseGroupBy,
  parseHours,
  parsePeriod,
  parseSections,
  perfRange,
  periodStart,
  rates,
  safetyGrade,
  type AnalyticsPeriod,
  type EmployeeFacts,
  type HoursSource,
  type ImpactObservation,
  type Insight,
  type MetricDefinition,
  type PerfGroupBy,
  type PerfPreset
} from '@/lib/forgeAnalyticsRules'
import { getBodyMapCardData } from '@/lib/forgeBodyMap'
import type { BodyMapCardData } from '@/lib/forgeBodyMap'
import { getScopedCorrectiveActions } from '@/lib/forgeCorrectiveActions'
import { type DisciplineRow, scopedDisciplineRows } from '@/lib/forgeDiscipline'
import { disciplineImpact } from '@/lib/forgeDisciplineRules'
import { addDaysIso, lastMonths } from '@/lib/forgeDashboardRules'
import { getScopedCompanyDrivers, getScopedDotRecords, getScopedDriverFiles } from '@/lib/forgeDot'
import { dotDueOverdueLabel } from '@/lib/forgeDotRules'
import type { EffectivePermission } from '@/lib/forgeEffectiveAccess'
import { fetchAllRows, inChunks } from '@/lib/forgeFetchAll'
import { fetchInChunks } from '@/lib/forgeInChunks'
import { formSubmissionScopeFilter } from '@/lib/forgeFormAccess'
import { getScopedIncidents } from '@/lib/forgeIncidents'
import { getScopedInspections } from '@/lib/forgeInspections'
import { getScopedLotoProcedures } from '@/lib/forgeLoto'
import { lotoReviewOverdue, lotoReviewUnscheduled } from '@/lib/forgeLotoRules'
import { listObservations } from '@/lib/forgeObservations'
import { getScopedOshaCases } from '@/lib/forgeOsha'
import { getScopedPersonnel } from '@/lib/forgePersonnel'
import { getTenantScopeAssignments } from '@/lib/forgeScope'
import { getTrainingOverview } from '@/lib/forgeTraining'
import { trainingTodayIso } from '@/lib/forgeTrainingLms'
import { getScopedWcCases } from '@/lib/forgeWorkersComp'

/**
 * Port slice 27: Analytics. Every module is read through its own scoped loader with the viewer's own permission for
 * it, so a number never includes a record the viewer couldn't open there, and a module they can't see is left out
 * (not shown as zero). A module that fails to load is logged and left out; it never breaks the page.
 */

const db = () => createServiceRoleClient() as any

export type AnalyticsAccess = { effective: EffectivePermission[] }

const grant = (access: AnalyticsAccess, key: string) => access.effective.find(item => item.permissionKey === key && item.allowed) || null

export const canAnalytics = (access: AnalyticsAccess, key: string) => Boolean(grant(access, key))

const quietly = async <T>(label: string, load: () => Promise<T>): Promise<T | null> => {
  try {
    return await load()
  } catch (error) {
    console.error(`[analytics] ${label} failed`, (error as Error).message)

    return null
  }
}

// ---------------------------------------------------------------------------
// Rows, as Analytics needs them
// ---------------------------------------------------------------------------

type Placed = { locationId: string | null; divisionId: string | null; personnelId: string | null }

export type IncidentRow = Placed & { id: string; day: string; status: string; injury: boolean; vehicle: boolean; propertyDamage: boolean; type: string | null; people: string[] }
export type ObservationRow = Placed & { day: string; type: string | null; band: string | null; status: string }
export type InspectionRow = Placed & { day: string; status: string }
export type CompletionRow = { personnelId: string; courseId: string; day: string; expires: string }
export type AssignmentRow = { personnelId: string; due: string; status: string }
export type ActionRow = Placed & { created: string; due: string; closed: string; status: string }
export type OshaRow = Placed & { day: string; outcome: string | null; recordable: boolean; daysAway: number; restrictedDays: number }
export type ClaimRow = Placed & { day: string; status: string }
export type DatedRow = { day: string; locationId: string | null; status?: string | null }
export type PersonRow = { id: string; name: string; employeeNumber: string | null; locationId: string | null; divisionId: string | null; departmentId: string | null; active: boolean }

export type Sources = {
  incidents: IncidentRow[] | null
  observations: ObservationRow[] | null
  inspections: InspectionRow[] | null
  training: { completions: CompletionRow[]; assignments: AssignmentRow[]; people: Map<string, PersonRow> } | null
  actions: ActionRow[] | null
  osha: OshaRow[] | null
  claims: ClaimRow[] | null
  forms: DatedRow[] | null
  jsas: DatedRow[] | null
  loto: { approved: number; reviewOverdue: number; noReviewDate: number } | null
  dot: { compliance: number | null; files: number; drivers: number; openRecords: number; overdueRecords: number } | null
  personnel: PersonRow[] | null

  /** Disciplinary actions (slice 29), when the viewer may see discipline. */
  discipline: DisciplineRow[] | null
  activity: { key: string; label: string; href: string; rows: DatedRow[] }[]
}

const personName = (row: any) => [row.preferred_name || row.first_name, row.last_name].filter(Boolean).join(' ') || row.employee_number || 'Employee'

const toPerson = (row: any): PersonRow => ({
  id: row.id,
  name: personName(row),
  employeeNumber: row.employee_number || null,
  locationId: row.location_id || null,
  divisionId: row.division_id || null,
  departmentId: row.department_id || null,
  active: !row.archived_at && (row.employment_status || 'active') === 'active'
})

/** The locations a scope covers: all of them, a list, or null for own/assigned scopes. */
const scopeLocations = async (organizationId: string, userId: string, scope: string | null): Promise<string[] | 'all' | null> => {
  if (scope === 'organization') return 'all'
  if (scope !== 'location' && scope !== 'division') return null
  const { locationIds, divisionIds } = await getTenantScopeAssignments({ organizationId, userId, strict: true })

  if (scope === 'location') return locationIds
  if (!divisionIds.length) return []
  const { data, error } = await db().from('locations').select('id').eq('organization_id', organizationId).in('division_id', divisionIds)

  if (error) throw new Error(error.message)

  return (data || []).map((row: any) => row.id)
}

/**
 * Modules counted under "Activity by module" that have no list loader to reuse. Each is counted with the viewer's
 * permission for that module, at company, location or division scope; a narrower scope leaves the module out.
 */
const ACTIVITY_SOURCES = [
  { key: 'permits', label: 'Permits to work', permission: 'permits.view', table: 'forge_permits', date: 'created_at', href: '/permits' },
  { key: 'forklifts', label: 'Forklift checks', permission: 'forklifts.view', table: 'forge_forklift_checks', date: 'performed_at', href: '/forklifts' },
  { key: 'cranes', label: 'Crane inspections', permission: 'cranes.view', table: 'forge_crane_inspections', date: 'performed_at', href: '/cranes' },
  { key: 'lift_plans', label: 'Lift plans', permission: 'cranes.view', table: 'forge_lift_plans', date: 'created_at', href: '/cranes/lifts' },
  { key: 'machines', label: 'Machine inspections', permission: 'machines.view', table: 'forge_machine_inspections', date: 'performed_at', href: '/machines' },
  { key: 'chemicals', label: 'Chemical exposure samples', permission: 'chemicals.view', table: 'forge_chemical_exposures', date: 'sampled_on', href: '/chemicals' },
  { key: 'contractors', label: 'Contractor visits', permission: 'contractor_safety.view', table: 'forge_contractor_visits', date: 'signed_in_at', href: '/contractors' },
  { key: 'process_safety', label: 'Management of change', permission: 'process_safety.view', table: 'forge_moc_changes', date: 'created_at', href: '/process-safety' },
  { key: 'environmental', label: 'Environmental events', permission: 'environmental.view', table: 'forge_env_events', date: 'occurred_at', href: '/environmental' },
  { key: 'warehouse', label: 'Rack inspections', permission: 'warehouse.view', table: 'forge_warehouse_rack_inspections', date: 'inspected_on', join: 'forge_warehouse_racks', href: '/warehouse' },
  { key: 'manufacturing', label: 'Line safety stops', permission: 'manufacturing.view', table: 'forge_mfg_safety_stops', date: 'occurred_at', join: 'forge_mfg_lines', href: '/manufacturing' }
] as const

type ActivitySource = { table: string; date: string; join?: string; extra?: string }

const datedRows = async ({ organizationId, userId, scope, source, from, to }: { organizationId: string; userId: string; scope: string | null; source: ActivitySource; from: string; to: string }) => {
  const locations = await scopeLocations(organizationId, userId, scope)

  if (locations === null || (locations !== 'all' && !locations.length)) return locations === null ? null : []
  const placeColumn = source.join ? `${source.join}!inner(location_id)` : 'location_id'
  const columns = ['id', source.date, placeColumn, source.extra].filter(Boolean).join(', ')
  const placeFilter = source.join ? `${source.join}.location_id` : 'location_id'
  const rows: any[] = []

  // One query per chunk of locations, so a long location list stays within the URL limit.
  for (const chunk of locations === 'all' ? [null] : inChunks(locations)) {
    rows.push(
      ...(await fetchAllRows(() => {
        let query = db().from(source.table).select(columns).eq('organization_id', organizationId).gte(source.date, from).lt(source.date, addDaysIso(to, 1))

        if (chunk) query = query.in(placeFilter, chunk)

        return query.order('id')
      }, `Unable to load ${source.table}`))
    )
  }

  return rows.map(
    (row): DatedRow => ({
      day: isoDay(row[source.date]),
      locationId: (source.join ? row[source.join]?.location_id : row.location_id) || null,
      status: row.status ?? null
    })
  )
}

/** Every source the viewer can see, from `from` (the earliest date any view needs) to today. */
export const loadSources = async ({ organizationId, userId, access, from, to, todayIso }: { organizationId: string; userId: string; access: AnalyticsAccess; from: string; to: string; todayIso: string }): Promise<Sources> => {
  const scope = (key: string) => {
    const permission = grant(access, key)

    return permission ? { organizationId, userId, permission } : null
  }

  const incidentsScope = scope('incidents.view')
  const observationsScope = scope('observations.view')
  const inspectionsScope = scope('inspections.view')
  const trainingScope = scope('training.view')
  const actionsScope = scope('corrective_actions.view')
  const oshaScope = scope('osha.view')
  const claimsScope = scope('workers_comp.view')
  const lotoScope = scope('loto.view')
  const dotScope = scope('dot.view')
  const personnelScope = scope('personnel.view')
  const formsGrant = grant(access, 'forms.view')
  const jsaGrant = grant(access, 'jsa_jha.view')
  const disciplineGrant = grant(access, 'personnel.discipline.manage') || grant(access, 'personnel.discipline.view')
  const disciplineRows = disciplineGrant ? quietly('discipline', () => scopedDisciplineRows({ organizationId, userId, scope: disciplineGrant.scope })) : Promise.resolve(null)
  const years = Array.from({ length: Number(to.slice(0, 4)) - Number(from.slice(0, 4)) + 1 }, (_, index) => Number(from.slice(0, 4)) + index)

  const [incidents, observations, inspections, training, actions, osha, claims, forms, jsas, loto, dot, personnel, activity] = await Promise.all([
    incidentsScope
      ? quietly('incidents', async () => {
          const rows = (await getScopedIncidents(incidentsScope)).filter((row: any) => row.status !== 'draft')
          const people = new Map<string, string[]>()

          const links = await fetchInChunks<any>(
            rows.map((row: any) => row.id as string),
            ids => db().from('forge_incident_people').select('id, incident_id, personnel_id').eq('organization_id', organizationId).in('incident_id', ids).order('id'),
            'Unable to load incident people'
          )

          for (const link of links) if (link.personnel_id) people.set(link.incident_id, [...(people.get(link.incident_id) || []), link.personnel_id])

          return rows.map(
            (row: any): IncidentRow => ({
              id: row.id,
              day: isoDay(row.occurred_at || row.created_at),
              status: row.status,
              injury: Boolean(row.involves_injury),
              vehicle: Boolean(row.involves_vehicle),
              propertyDamage: Boolean(row.property_damage),
              type: row.incident_type || null,
              locationId: row.location_id || null,
              divisionId: row.division_id || null,
              personnelId: people.get(row.id)?.[0] || row.reported_by_personnel_id || null,
              people: people.get(row.id) || []
            })
          )
        })
      : null,
    observationsScope
      ? quietly('observations', async () =>
          (await listObservations(observationsScope))
            .filter((row: any) => row.status !== 'draft' && !row.archived_at)
            .map(
              (row: any): ObservationRow => ({
                day: isoDay(row.occurred_at || row.created_at),
                type: row.observation_type || null,
                band: row.initial_risk_band_key || null,
                status: row.status,
                locationId: row.location_id || null,
                divisionId: row.division_id || null,
                personnelId: row.reported_by_personnel_id || null
              })
            )
        )
      : null,
    inspectionsScope
      ? quietly('inspections', async () =>
          (await getScopedInspections(inspectionsScope)).map(
            (row: any): InspectionRow => ({
              day: isoDay(row.inspection_date || row.started_at || row.created_at),
              status: row.status,
              locationId: row.location_id || null,
              divisionId: row.division_id || null,
              personnelId: row.inspector_personnel_id || null
            })
          )
        )
      : null,
    trainingScope
      ? quietly('training', async () => {
          const overview = await getTrainingOverview(trainingScope)

          return {
            completions: (overview.completions as any[])
              .filter(row => row.approval_status !== 'rejected' && row.result !== 'fail' && row.result !== 'failed')
              .map((row): CompletionRow => ({ personnelId: row.personnel_id, courseId: row.course_id, day: isoDay(row.completed_at), expires: isoDay(row.expires_at) })),
            assignments: (overview.assignments as any[])
              .filter(row => !row.canceled_at && row.status !== 'canceled')
              .map((row): AssignmentRow => ({ personnelId: row.personnel_id, due: isoDay(row.due_date), status: row.status })),
            people: new Map((overview.personnel as any[]).map(row => [row.id as string, toPerson(row)]))
          }
        })
      : null,
    actionsScope
      ? quietly('corrective actions', async () =>
          (await getScopedCorrectiveActions(actionsScope))
            .filter((row: any) => !row.archived_at && row.status !== 'canceled')
            .map(
              (row: any): ActionRow => ({
                created: isoDay(row.created_at),
                due: isoDay(row.due_at),
                closed: CAPA_DONE.includes(row.status) ? isoDay(row.closed_at || row.verified_at || row.completed_at || row.updated_at) : '',
                status: row.status,
                locationId: row.location_id || null,
                divisionId: row.division_id || null,
                personnelId: row.assigned_personnel_id || null
              })
            )
        )
      : null,
    oshaScope
      ? quietly('osha', async () =>
          (await Promise.all(years.map(year => getScopedOshaCases({ ...oshaScope, year })))).flat().map(
            (row: any): OshaRow => ({
              day: isoDay(row.injury_date),
              outcome: row.case_outcome || null,
              recordable: row.recordability === 'recordable',
              daysAway: Number(row.days_away) || 0,
              restrictedDays: Number(row.restricted_days) || 0,
              locationId: row.location_id || null,
              divisionId: row.division_id || null,
              personnelId: row.personnel_id || null
            })
          )
        )
      : null,
    claimsScope
      ? quietly('workers comp', async () =>
          (await getScopedWcCases(claimsScope)).map(
            (row: any): ClaimRow => ({
              day: isoDay(row.injury_date || row.reported_date || row.created_at),
              status: row.status,
              locationId: row.location_id || null,
              divisionId: row.division_id || null,
              personnelId: row.personnel_id || null
            })
          )
        )
      : null,
    formsGrant
      ? quietly('forms', async () => {
          const filter = await formSubmissionScopeFilter({ organizationId, userId, scope: formsGrant.scope ?? null })

          const rows = await fetchAllRows(() => {
            let query = db()
              .from('forge_form_submissions')
              .select('id, submitted_at, location_id, status')
              .eq('organization_id', organizationId)
              .not('status', 'in', '(draft,archived)')
              .gte('submitted_at', from)
              .lt('submitted_at', addDaysIso(to, 1))

            if (filter) query = query.or(filter)

            return query.order('id')
          }, 'Unable to load form submissions')

          return rows.map((row: any): DatedRow => ({ day: isoDay(row.submitted_at), locationId: row.location_id || null, status: row.status }))
        })
      : null,
    jsaGrant
      ? quietly('jsas', async () =>
          datedRows({ organizationId, userId, scope: jsaGrant.scope, source: { table: 'forge_jsa_executions', date: 'started_at', extra: 'status' }, from, to })
        )
      : null,
    lotoScope
      ? quietly('loto', async () => {
          const procedures = await getScopedLotoProcedures(lotoScope)

          return {
            approved: procedures.filter((row: any) => row.status === 'approved').length,
            reviewOverdue: procedures.filter((row: any) => lotoReviewOverdue(row, todayIso)).length,
            noReviewDate: procedures.filter((row: any) => lotoReviewUnscheduled(row)).length
          }
        })
      : null,
    dotScope
      ? quietly('dot', async () => {
          const [files, drivers, records] = await Promise.all([getScopedDriverFiles({ ...dotScope, todayIso }), getScopedCompanyDrivers(dotScope), getScopedDotRecords(dotScope)])
          const compliant = files.filter(file => !file.issues.some(issue => issue.kind !== 'expiring')).length

          return {
            compliance: files.length ? Math.round((compliant / files.length) * 100) : null,
            files: files.length,
            drivers: drivers.length,
            openRecords: records.filter((record: any) => !['completed', 'closed', 'archived'].includes(String(record.status || '').toLowerCase())).length,
            overdueRecords: records.filter((record: any) => dotDueOverdueLabel(record, todayIso)?.overdue).length
          }
        })
      : null,
    personnelScope ? quietly('personnel', async () => (await getScopedPersonnel(personnelScope)).map(toPerson)) : null,
    Promise.all(
      ACTIVITY_SOURCES.map(async source => {
        const permission = grant(access, source.permission)

        if (!permission) return null
        const rows = await quietly(source.key, () => datedRows({ organizationId, userId, scope: permission.scope, source, from, to }))

        return rows ? { key: source.key, label: source.label, href: source.href, rows } : null
      })
    )
  ])

  return {
    incidents,
    observations,
    inspections,
    training,
    actions,
    osha,
    claims,
    forms,
    jsas,
    loto,
    dot,
    personnel,
    discipline: await disciplineRows,
    activity: (activity || []).filter((item): item is NonNullable<typeof item> => Boolean(item))
  }
}

// ---------------------------------------------------------------------------
// Location filter: every source narrowed to one location (training through each person's location)
// ---------------------------------------------------------------------------

export const atLocation = (sources: Sources, locationId: string | null): Sources => {
  if (!locationId) return sources
  const here = <T extends { locationId: string | null }>(rows: T[] | null) => (rows ? rows.filter(row => row.locationId === locationId) : null)

  const training = sources.training
    ? (() => {
        const people = new Map([...sources.training.people].filter(([, person]) => person.locationId === locationId))

        return {
          people,
          completions: sources.training.completions.filter(row => people.has(row.personnelId)),
          assignments: sources.training.assignments.filter(row => people.has(row.personnelId))
        }
      })()
    : null

  return {
    ...sources,
    incidents: here(sources.incidents),
    observations: here(sources.observations),
    inspections: here(sources.inspections),
    training,
    actions: here(sources.actions),
    osha: here(sources.osha),
    claims: here(sources.claims),
    forms: here(sources.forms),
    jsas: here(sources.jsas),
    personnel: here(sources.personnel),
    discipline: here(sources.discipline),
    activity: sources.activity.map(item => ({ ...item, rows: item.rows.filter(row => row.locationId === locationId) })),

    // Company-wide only: LOTO procedures and driver files aren't placed at one location here.
    loto: null,
    dot: null
  }
}

// ---------------------------------------------------------------------------
// Safety Intelligence Center
// ---------------------------------------------------------------------------

export type Kpi = { key: string; label: string; value: string; detail?: string; href: string; tone?: 'danger' | 'warning' | 'success' }

export type PeriodCard = { period: AnalyticsPeriod; label: string; score: number; grade: string; incidents: number | null; inspections: number | null; observations: number | null; forms: number | null; activity: number }

export type ScoreRow = { key: string; label: string; people: number | null; incidents: number; openIncidents: number; inspections: number; training: number; unsafe: number; positive: number; deduction: number; credit: number; score: number; grade: string }

export type Overview = {
  from: string
  to: string
  months: string[]
  cards: PeriodCard[]
  score: number
  grade: string
  kpis: Kpi[]
  insights: Insight[]
  incidentTrend: { month: string; count: number }[] | null
  injuryTrend: { month: string; count: number }[] | null
  observationTrend: { month: string; count: number }[] | null
  inspectionTrend: { month: string; count: number }[] | null
  incidentStatuses: { label: string; count: number }[] | null
  observationStatuses: { label: string; count: number }[] | null
  observationTypes: { label: string; count: number }[] | null
  activity: { key: string; label: string; count: number; href: string }[]
  departments: ScoreRow[] | null
  locations: ScoreRow[] | null
  dot: Sources['dot']
  loto: Sources['loto']
  stats: Record<string, number | null>
}

const humanize = (value: string | null | undefined) => (value ? value.replace(/_/g, ' ').replace(/\b\w/g, letter => letter.toUpperCase()) : 'Unknown')

const OBSERVATION_TYPE_LABELS: Record<string, string> = { SAFE: 'Safe work', IMPROVEMENT: 'Improvement', NEAR_MISS: 'Near miss', UNSAFE: 'Unsafe' }

const within = <T extends { day: string }>(rows: T[] | null, from: string, to: string) => (rows ? rows.filter(row => inRange(row.day, from, to)) : null)

const count = (rows: unknown[] | null) => (rows ? rows.length : null)

/** Activity in a window: everything recorded that the viewer can see. */
const activityTotal = (sources: Sources, from: string, to: string) =>
  [
    within(sources.incidents, from, to),
    within(sources.observations, from, to),
    within(sources.inspections, from, to),
    sources.training ? within(sources.training.completions, from, to) : null,
    within(sources.forms, from, to),
    within(sources.jsas, from, to),
    ...sources.activity.map(item => within(item.rows, from, to))
  ].reduce((sum, rows) => sum + (rows ? rows.length : 0), 0)

const scoreFor = (sources: Sources, from: string, to: string) => {
  const incidents = within(sources.incidents, from, to) || []

  return computeSafetyIndex({
    openIncidents: incidents.filter(row => INCIDENT_OPEN.includes(row.status)).length,
    totalIncidents: incidents.length,
    inspectionCount: (within(sources.inspections, from, to) || []).length,
    trainingCount: sources.training ? (within(sources.training.completions, from, to) || []).length : 0
  })
}

/** Scores for groups of records (department or location). */
const scoreRows = ({
  sources,
  from,
  to,
  todayIso,
  keyOf,
  labelOf,
  people
}: {
  sources: Sources
  from: string
  to: string
  todayIso: string
  keyOf: (row: Placed) => string
  labelOf: (key: string) => string
  people: Map<string, number> | null
}): ScoreRow[] => {
  const incidents = within(sources.incidents, from, to) || []
  const inspections = within(sources.inspections, from, to) || []
  const observations = within(sources.observations, from, to) || []

  const training = sources.training
    ? (within(sources.training.completions, from, to) || []).map(row => {
        const person = sources.training?.people.get(row.personnelId)

        return { locationId: person?.locationId || null, divisionId: person?.divisionId || null, personnelId: row.personnelId }
      })
    : []

  const keys = new Set<string>([...incidents, ...inspections, ...observations, ...training].map(keyOf))

  for (const key of people?.keys() || []) keys.add(key)

  return [...keys]
    .map(key => {
      const mine = <T extends Placed>(rows: T[]) => rows.filter(row => keyOf(row) === key)
      const groupIncidents = mine(incidents)
      const groupObservations = mine(observations)
      const open = groupIncidents.filter(row => INCIDENT_OPEN.includes(row.status)).length
      const lastIncidentDay = groupIncidents.map(row => row.day).sort().pop() || null

      const result = groupScore(
        {
          openIncidents: open,
          totalIncidents: groupIncidents.length,
          inspections: mine(inspections).length,
          training: mine(training).length,
          observations: groupObservations.map((row): ImpactObservation => ({ type: row.type, band: row.band, status: row.status, day: row.day })),
          lastIncidentDay
        },
        todayIso
      )

      return {
        key,
        label: labelOf(key),
        people: people ? people.get(key) || 0 : null,
        incidents: groupIncidents.length,
        openIncidents: open,
        inspections: mine(inspections).length,
        training: mine(training).length,
        unsafe: groupObservations.filter(row => isUnsafeObservation(row.type)).length,
        positive: groupObservations.filter(row => isPositiveObservation(row.type)).length,
        deduction: result.deduction,
        credit: result.credit,
        score: result.score,
        grade: result.grade
      }
    })
    .sort((a, b) => a.score - b.score || a.label.localeCompare(b.label))
}

export type Names = { locations: Map<string, string>; divisions: Map<string, string>; departments: Map<string, string> }

export const loadNames = async (organizationId: string): Promise<Names> => {
  const [locations, divisions, departments] = await Promise.all([
    db().from('locations').select('id, name, division_id, is_active').eq('organization_id', organizationId).order('name'),
    db().from('divisions').select('id, name').eq('organization_id', organizationId),
    db().from('forge_departments').select('id, name').eq('organization_id', organizationId)
  ])

  const map = (result: any) => new Map<string, string>(((result.data || []) as any[]).map(row => [row.id, row.name]))

  return { locations: map(locations), divisions: map(divisions), departments: map(departments) }
}

/** Active locations, for the location filter. */
export const listLocations = async (organizationId: string) => {
  const { data } = await db().from('locations').select('id, name').eq('organization_id', organizationId).eq('is_active', true).order('name')

  return ((data || []) as any[]).map(row => ({ id: row.id as string, name: row.name as string }))
}

/** A drill-down: the matching report, filtered to the period and location, when the viewer can run it; else the module. */
type Drill = (reportKey: string, permission: string, fallback: string) => string

const drillFor =
  (access: AnalyticsAccess, from: string, to: string, locationId: string | null): Drill =>
  (reportKey, permission, fallback) => {
    if (!canAnalytics(access, 'reporting.view') || !canAnalytics(access, permission)) return fallback
    const params = new URLSearchParams({ from, to })

    if (locationId) params.set('locationId', locationId)

    return `/reporting/${reportKey}?${params}`
  }

export const buildOverview = ({
  sources,
  access,
  period,
  locationId,
  todayIso,
  names
}: {
  sources: Sources
  access: AnalyticsAccess
  period: AnalyticsPeriod
  locationId: string | null
  todayIso: string
  names: Names
}): Overview => {
  const from = periodStart(todayIso, period)
  const to = todayIso
  const months = lastMonths(todayIso, ANALYTICS_PERIODS[period].months)
  const drill = drillFor(access, from, to, locationId)

  const cards = ANALYTICS_PERIOD_KEYS.map((key): PeriodCard => {
    const start = periodStart(todayIso, key)
    const score = scoreFor(sources, start, to)

    return {
      period: key,
      label: ANALYTICS_PERIODS[key].label,
      score,
      grade: safetyGrade(score),
      incidents: count(within(sources.incidents, start, to)),
      inspections: count(within(sources.inspections, start, to)),
      observations: count(within(sources.observations, start, to)),
      forms: count(within(sources.forms, start, to)),
      activity: activityTotal(sources, start, to)
    }
  })

  const incidents = within(sources.incidents, from, to)
  const observations = within(sources.observations, from, to)
  const inspections = within(sources.inspections, from, to)
  const completions = sources.training ? within(sources.training.completions, from, to) : null
  const forms = within(sources.forms, from, to)
  const jsas = within(sources.jsas, from, to)

  // The same number of days just before this period, for the incident comparison.
  const length = Math.round((Date.parse(to) - Date.parse(from)) / 86_400_000)
  const previous = within(sources.incidents, addDaysIso(from, -length - 1), addDaysIso(from, -1))

  const stats: Record<string, number | null> = {
    incidents: count(incidents),
    openIncidents: incidents ? incidents.filter(row => INCIDENT_OPEN.includes(row.status)).length : null,
    injuries: incidents ? incidents.filter(row => row.injury).length : null,
    observations: count(observations),
    unsafeObservations: observations ? observations.filter(row => isUnsafeObservation(row.type)).length : null,
    positiveObservations: observations ? observations.filter(row => isPositiveObservation(row.type)).length : null,
    highRiskObservations: observations ? observations.filter(row => isUnsafeObservation(row.type) && isHighRiskBand(row.band)).length : null,
    openObservations: observations ? observations.filter(row => OBSERVATION_OPEN.includes(row.status)).length : null,
    inspections: count(inspections),
    inspectionsDone: inspections ? inspections.filter(row => INSPECTION_DONE.includes(row.status)).length : null,
    trainingCompletions: count(completions),
    overdueTraining: sources.training ? sources.training.assignments.filter(row => row.due && row.due < todayIso && row.status !== 'completed').length : null,
    openActions: sources.actions ? sources.actions.filter(row => CAPA_OPEN.includes(row.status)).length : null,
    overdueActions: sources.actions ? sources.actions.filter(row => CAPA_OPEN.includes(row.status) && row.due && row.due < todayIso).length : null,
    forms: count(forms),
    jsas: count(jsas),
    jsasStopped: jsas ? jsas.filter(row => row.status === 'stopped').length : null,
    recordables: sources.osha ? (within(sources.osha, from, to) || []).filter(row => row.recordable).length : null,
    dotCompliance: sources.dot?.compliance ?? null,
    previousIncidents: count(previous)
  }

  const kpis: Kpi[] = []

  if (incidents) {
    kpis.push({ key: 'incidents', label: 'Incidents', value: String(stats.incidents), detail: `${stats.openIncidents} open`, href: drill('incidents.log', 'incidents.view', '/incidents') })
    kpis.push({ key: 'injuries', label: 'Injuries', value: String(stats.injuries), detail: 'Incidents with an injury', href: drill('incidents.log', 'incidents.view', '/incidents'), tone: stats.injuries ? 'danger' : undefined })
  }

  if (sources.osha) kpis.push({ key: 'recordables', label: 'OSHA recordables', value: String(stats.recordables), href: drill('osha.log_300', 'osha.view', '/osha') })

  if (observations) {
    kpis.push({
      key: 'observations',
      label: 'Observations',
      value: String(stats.observations),
      detail: `${percent(stats.positiveObservations as number, stats.observations as number) ?? 0}% positive · ${stats.unsafeObservations} unsafe`,
      href: '/observations'
    })
  }

  if (inspections) {
    kpis.push({
      key: 'inspections',
      label: 'Inspections',
      value: String(stats.inspections),
      detail: stats.inspections ? `${percent(stats.inspectionsDone as number, stats.inspections as number)}% complete` : 'None in this period',
      href: drill('inspections.log', 'inspections.view', '/inspections')
    })
  }

  if (sources.actions) {
    kpis.push({
      key: 'actions',
      label: 'Corrective actions overdue',
      value: String(stats.overdueActions),
      detail: `${stats.openActions} open`,
      href: drill('corrective_actions.register', 'corrective_actions.view', '/corrective-actions'),
      tone: stats.overdueActions ? 'danger' : 'success'
    })
  }

  if (sources.training) {
    kpis.push({ key: 'training', label: 'Training completions', value: String(stats.trainingCompletions), detail: `${stats.overdueTraining} overdue now`, href: stats.overdueTraining ? '/training?status=overdue' : '/training' })
  }

  if (forms) kpis.push({ key: 'forms', label: 'Form submissions', value: String(stats.forms), href: '/forms/submissions' })
  if (jsas) kpis.push({ key: 'jsas', label: 'JSAs used', value: String(stats.jsas), detail: stats.jsasStopped ? `${stats.jsasStopped} stopped the work` : undefined, href: '/jsas' })

  if (sources.dot && sources.dot.compliance !== null) {
    kpis.push({
      key: 'dot',
      label: 'Driver file compliance',
      value: `${sources.dot.compliance}%`,
      detail: `${sources.dot.files} driver files`,
      href: '/dot',
      tone: sources.dot.compliance < 80 ? 'danger' : sources.dot.compliance < 100 ? 'warning' : 'success'
    })
  }

  const activity = [
    incidents ? { key: 'incidents', label: 'Incidents', count: incidents.length, href: '/incidents' } : null,
    observations ? { key: 'observations', label: 'Observations', count: observations.length, href: '/observations' } : null,
    inspections ? { key: 'inspections', label: 'Inspections', count: inspections.length, href: '/inspections' } : null,
    completions ? { key: 'training', label: 'Training completions', count: completions.length, href: '/training' } : null,
    forms ? { key: 'forms', label: 'Form submissions', count: forms.length, href: '/forms/submissions' } : null,
    jsas ? { key: 'jsas', label: 'JSAs used', count: jsas.length, href: '/jsas' } : null,
    ...sources.activity.map(item => ({ key: item.key, label: item.label, count: (within(item.rows, from, to) || []).length, href: item.href }))
  ]
    .filter((item): item is { key: string; label: string; count: number; href: string } => Boolean(item))
    .sort((a, b) => b.count - a.count || a.label.localeCompare(b.label))

  const departmentOf = new Map((sources.personnel || []).map(person => [person.id, person.departmentId]))
  const trainingPeople = sources.training?.people

  const department = (row: Placed) =>
    (row.personnelId ? departmentOf.get(row.personnelId) || trainingPeople?.get(row.personnelId)?.departmentId : null) || 'none'

  const headcount = (key: (person: PersonRow) => string) => {
    if (!sources.personnel) return null
    const counts = new Map<string, number>()

    for (const person of sources.personnel) if (person.active) counts.set(key(person), (counts.get(key(person)) || 0) + 1)

    return counts
  }

  const score = scoreFor(sources, from, to)

  return {
    from,
    to,
    months,
    cards,
    score,
    grade: safetyGrade(score),
    kpis,
    insights: insightsFor({
      openIncidents: stats.openIncidents,
      injuries: stats.injuries,
      inspections: stats.inspections,
      inspectionsDone: stats.inspectionsDone,
      unsafeObservations: stats.unsafeObservations,
      highRiskObservations: stats.highRiskObservations,
      positiveObservations: stats.positiveObservations,
      observations: stats.observations,
      overdueActions: stats.overdueActions,
      overdueTraining: stats.overdueTraining,
      dotCompliance: stats.dotCompliance,
      previousIncidents: stats.previousIncidents,
      incidents: stats.incidents
    }),
    incidentTrend: incidents ? monthlyCounts(incidents.map(row => row.day), months) : null,
    injuryTrend: incidents ? monthlyCounts(incidents.filter(row => row.injury).map(row => row.day), months) : null,
    observationTrend: observations ? monthlyCounts(observations.map(row => row.day), months) : null,
    inspectionTrend: inspections ? monthlyCounts(inspections.map(row => row.day), months) : null,
    incidentStatuses: incidents ? countBy(incidents.map(row => humanize(row.status))) : null,
    observationStatuses: observations ? countBy(observations.map(row => humanize(row.status))) : null,
    observationTypes: observations ? countBy(observations.map(row => OBSERVATION_TYPE_LABELS[row.type || ''] || humanize(row.type))) : null,
    activity,
    departments: sources.personnel
      ? scoreRows({
          sources,
          from,
          to,
          todayIso,
          keyOf: department,
          labelOf: key => (key === 'none' ? 'No department' : names.departments.get(key) || 'Department'),
          people: headcount(person => person.departmentId || 'none')
        })
      : null,
    locations: scoreRows({
      sources,
      from,
      to,
      todayIso,
      keyOf: row => row.locationId || 'none',
      labelOf: key => (key === 'none' ? 'No location' : names.locations.get(key) || 'Location'),
      people: headcount(person => person.locationId || 'none')
    }),
    dot: sources.dot,
    loto: sources.loto,
    stats
  }
}

/** The body map for the Injury Hotspots tab (the dashboard's, with the same per-source permissions). */
export const loadHotspots = (organizationId: string, userId: string, access: AnalyticsAccess): Promise<BodyMapCardData | null> =>
  quietly('body map', () => getBodyMapCardData({ organizationId, userId, access }))

// ---------------------------------------------------------------------------
// Performance Report
// ---------------------------------------------------------------------------

export type ReportSection = { key: string; label: string; metrics: MetricDefinition[]; values: Record<string, Record<string, number | null>> }

export type EmployeeLine = { id: string; name: string; employeeNumber: string | null; score: number; reasons: string[] }

export type PerformanceReport = {
  from: string
  to: string
  groupBy: PerfGroupBy
  groups: { key: string; label: string }[]
  sections: ReportSection[]
  employees: Record<string, EmployeeLine[]> | null
  hoursSource: HoursSource | null
  notes: string[]
  omitted: string[]
}

export const TOTAL = 'all'

export const loadEstablishmentHours = async (organizationId: string, from: string, to: string) => {
  const { data, error } = await db()
    .from('forge_osha_establishment_years')
    .select('location_id, year, total_hours_worked')
    .eq('organization_id', organizationId)
    .gte('year', Number(from.slice(0, 4)))
    .lte('year', Number(to.slice(0, 4)))

  if (error) throw new Error(error.message)

  return ((data || []) as any[]).filter(row => row.total_hours_worked !== null).map(row => ({ locationId: row.location_id as string, year: Number(row.year), hours: Number(row.total_hours_worked) }))
}

export const buildPerformanceReport = ({
  sources,
  access,
  from,
  to,
  todayIso,
  groupBy,
  sections: wanted,
  employeeLimit,
  manualHours,
  establishments,
  names,
  locationIds
}: {
  sources: Sources
  access: AnalyticsAccess
  from: string
  to: string
  todayIso: string
  groupBy: PerfGroupBy
  sections: string[]
  employeeLimit: number
  manualHours: number | null
  establishments: { locationId: string; year: number; hours: number }[]
  names: Names
  locationIds: string[]
}): PerformanceReport => {
  const people = new Map<string, PersonRow>([...(sources.training?.people || new Map()), ...(sources.personnel || []).map(person => [person.id, person] as const)])
  const locationDivision = new Map<string, string>()

  // Divisions of locations, for records that have a location but no division.
  for (const person of people.values()) if (person.locationId && person.divisionId) locationDivision.set(person.locationId, person.divisionId)

  const keyOf = (row: Placed): string => {
    const person = row.personnelId ? people.get(row.personnelId) : undefined

    if (groupBy === 'location') return row.locationId || person?.locationId || 'none'
    if (groupBy === 'division') return row.divisionId || person?.divisionId || (row.locationId ? locationDivision.get(row.locationId) : undefined) || 'none'

    return person?.departmentId || 'none'
  }

  const labelOf = (key: string) => {
    if (key === 'none') return NO_GROUP_LABEL[groupBy]
    const map = groupBy === 'location' ? names.locations : groupBy === 'division' ? names.divisions : names.departments

    return map.get(key) || PERF_GROUP_BY[groupBy]
  }

  const placeOfPerson = (personnelId: string): Placed => ({ personnelId, locationId: people.get(personnelId)?.locationId || null, divisionId: people.get(personnelId)?.divisionId || null })

  // Only the chosen locations, when some are chosen (training and employees through the person's location).
  const chosen = (row: Placed) => !locationIds.length || locationIds.includes(row.locationId || people.get(row.personnelId || '')?.locationId || '')

  const incidents = (within(sources.incidents, from, to) || []).filter(chosen)
  const observations = (within(sources.observations, from, to) || []).filter(chosen)
  const inspections = (within(sources.inspections, from, to) || []).filter(chosen)
  const osha = (within(sources.osha, from, to) || []).filter(chosen)
  const claims = (sources.claims || []).filter(chosen)
  const actions = (sources.actions || []).filter(chosen)
  const completions = (sources.training?.completions || []).filter(row => chosen(placeOfPerson(row.personnelId)))

  // Expiry counts each person's latest certificate per course, so a renewal replaces the expired one.
  const current = [...new Map([...completions].sort((a, b) => a.day.localeCompare(b.day)).map(row => [`${row.personnelId}:${row.courseId}`, row])).values()]
  const assignments = (sources.training?.assignments || []).filter(row => chosen(placeOfPerson(row.personnelId)))
  const jsas = (within(sources.jsas, from, to) || []).filter(row => !locationIds.length || locationIds.includes(row.locationId || ''))
  const roster = (sources.personnel || []).filter(person => person.active && chosen({ personnelId: person.id, locationId: person.locationId, divisionId: person.divisionId }))

  const groupKeys = new Set<string>()

  const add = (rows: Placed[]) => {
    for (const row of rows) groupKeys.add(keyOf(row))
  }

  add(incidents)
  add(observations)
  add(inspections)
  add(osha)
  add(roster.map(person => ({ personnelId: person.id, locationId: person.locationId, divisionId: person.divisionId })))

  const groups = [...groupKeys].map(key => ({ key, label: labelOf(key) })).sort((a, b) => (a.key === 'none' ? 1 : b.key === 'none' ? -1 : a.label.localeCompare(b.label)))
  const allKeys = [...groups.map(group => group.key), TOTAL]

  const per = <T extends Placed>(rows: T[], compute: (mine: T[]) => Record<string, number | null>) => {
    const values: Record<string, Record<string, number | null>> = {}

    for (const key of allKeys) values[key] = compute(key === TOTAL ? rows : rows.filter(row => keyOf(row) === key))

    return values
  }

  const hours = canAnalytics(access, 'osha.view') || manualHours
    ? allocateHours({
        people: roster.map(person => ({ id: person.id, groupKey: keyOf({ personnelId: person.id, locationId: person.locationId, divisionId: person.divisionId }), locationId: person.locationId })),
        manualHours,
        establishments,
        from,
        to
      })
    : null

  const sections: ReportSection[] = []
  const omitted: string[] = []
  const has = (permission: string | null) => !permission || canAnalytics(access, permission)

  for (const definition of PERF_SECTIONS.filter(section => wanted.includes(section.key))) {
    if (!has(definition.permission)) {
      omitted.push(definition.label)
      continue
    }

    const section = (values: Record<string, Record<string, number | null>>) => sections.push({ key: definition.key, label: definition.label, metrics: definition.metrics, values })

    switch (definition.key) {
      case 'incidents':
        if (!sources.incidents) break
        section(
          per(incidents, mine => {
            const closed = mine.filter(row => row.status === 'closed').length

            return {
              total: mine.length,
              injuries: mine.filter(row => row.injury).length,
              near_misses: mine.filter(row => /near/i.test(row.type || '')).length,
              vehicle: mine.filter(row => row.vehicle).length,
              property_damage: mine.filter(row => row.propertyDamage).length,
              open: mine.filter(row => INCIDENT_OPEN.includes(row.status)).length,
              closed_pct: percent(closed, mine.length)
            }
          })
        )
        break

      case 'osha':
        if (!sources.osha) break

        {
          const values = per(osha, mine => {
            const recordable = mine.filter(row => row.recordable)

            return {
              recordable: recordable.length,
              days_away: recordable.filter(row => row.outcome === 'days_away').length,
              restricted: recordable.filter(row => row.outcome === 'job_transfer_restriction').length,
              other: recordable.filter(row => row.outcome === 'other_recordable').length,
              lost_days: recordable.reduce((sum, row) => sum + row.daysAway, 0),
              restricted_days: recordable.reduce((sum, row) => sum + row.restrictedDays, 0)
            }
          })

          // Rates use the hours shared out to each group, including groups with no cases.
          for (const key of allKeys) {
            const row = values[key]
            const groupHours = hours ? (key === TOTAL ? hours.total : (hours.byGroup.get(key) ?? null)) : null

            row.hours = groupHours
            Object.assign(row, rates(row.recordable as number, row.days_away as number, row.restricted as number, groupHours))
          }

          section(values)
        }

        break

      case 'workers_comp':
        if (!sources.claims) break
        section(per(claims, mine => ({ claims: mine.filter(row => inRange(row.day, from, to)).length, active: mine.filter(row => row.status === 'active').length })))
        break

      case 'observations':
        if (!sources.observations) break
        section(
          per(observations, mine => ({
            total: mine.length,
            positive_pct: percent(mine.filter(row => isPositiveObservation(row.type)).length, mine.length),
            unsafe: mine.filter(row => isUnsafeObservation(row.type)).length,
            high_risk: mine.filter(row => isUnsafeObservation(row.type) && isHighRiskBand(row.band)).length,
            open: mine.filter(row => OBSERVATION_OPEN.includes(row.status)).length
          }))
        )
        break

      case 'inspections':
        if (!sources.inspections) break
        section(
          per(inspections, mine => {
            const done = mine.filter(row => INSPECTION_DONE.includes(row.status)).length

            return { total: mine.length, done, done_pct: percent(done, mine.length) }
          })
        )
        break

      case 'training':
        if (!sources.training) break

        {
          type TrainingRow = Placed & { kind: 'completion' | 'certificate' | 'assignment'; day: string; due: string; expires: string; status: string }

          const rows: TrainingRow[] = [
            ...completions.map(row => ({ ...placeOfPerson(row.personnelId), kind: 'completion' as const, day: row.day, due: '', expires: '', status: '' })),
            ...current.map(row => ({ ...placeOfPerson(row.personnelId), kind: 'certificate' as const, day: '', due: '', expires: row.expires, status: '' })),
            ...assignments.map(row => ({ ...placeOfPerson(row.personnelId), kind: 'assignment' as const, day: '', due: row.due, expires: '', status: row.status }))
          ]

          const soon = addDaysIso(todayIso, 30)

          section(
            per(rows, mine => {
              const done = mine.filter(row => row.kind === 'completion')
              const certificates = mine.filter(row => row.kind === 'certificate')
              const due = mine.filter(row => row.kind === 'assignment' && inRange(row.due, from, to))
              const dueDone = due.filter(row => row.status === 'completed').length

              return {
                completions: done.filter(row => inRange(row.day, from, to)).length,
                due: due.length,
                on_time_pct: percent(dueDone, due.length),
                overdue: mine.filter(row => row.kind === 'assignment' && row.due && row.due < todayIso && row.status !== 'completed').length,
                expired: certificates.filter(row => row.expires && row.expires < todayIso).length,
                expiring: certificates.filter(row => row.expires && row.expires >= todayIso && row.expires <= soon).length
              }
            })
          )
        }

        break

      case 'corrective_actions':
        if (!sources.actions) break
        section(
          per(actions, mine => {
            const due = mine.filter(row => inRange(row.due, from, to))
            const onTime = due.filter(row => row.closed && row.closed <= row.due).length

            return {
              opened: mine.filter(row => inRange(row.created, from, to)).length,
              closed: mine.filter(row => inRange(row.closed, from, to)).length,
              due: due.length,
              on_time_pct: percent(onTime, due.length),
              overdue: mine.filter(row => CAPA_OPEN.includes(row.status) && row.due && row.due < todayIso).length
            }
          })
        )
        break

      case 'jsas':
        if (!sources.jsas) break

        {
          // JSA runs carry a location only, so they are shown per location, and as a total otherwise.
          const placed = jsas.map(row => ({ ...row, personnelId: null, divisionId: null }))
          const values = per(placed, mine => ({ executions: mine.length, stopped: mine.filter(row => row.status === 'stopped').length }))

          if (groupBy !== 'location') for (const key of allKeys) if (key !== TOTAL) values[key] = { executions: null, stopped: null }
          section(values)
        }

        break

      case 'loto':
        if (!sources.loto) break

        {
          // Procedures aren't placed at a location here: company-wide total only, and only without a location filter.
          const values: Record<string, Record<string, number | null>> = {}

          for (const key of allKeys) values[key] = key === TOTAL && !locationIds.length ? { procedures: sources.loto.approved, review_overdue: sources.loto.reviewOverdue } : { procedures: null, review_overdue: null }
          section(values)
        }

        break

      case 'discipline':
        if (!sources.discipline) break

        {
          const placed = (sources.discipline || []).filter(chosen)
          const counting = placed.filter(row => disciplineImpact([{ action_type: row.type, status: row.status, action_date: row.day }], todayIso).activeCount)

          section(
            per(placed, mine => {
              const issued = mine.filter(row => inRange(row.day, from, to))
              const active = counting.filter(row => mine.includes(row))
              const byType = (type: string) => issued.filter(row => row.type === type).length

              return {
                actions: issued.length,
                coaching: byType('coaching'),
                verbal_warning: byType('verbal_warning'),
                written_warning: byType('written_warning'),
                final_warning: byType('final_warning'),
                suspension: byType('suspension'),
                termination: byType('termination'),
                employees_active: new Set(active.map(row => row.personnelId)).size,
                active_points: disciplineImpact(active.map(row => ({ action_type: row.type, status: row.status, action_date: row.day })), todayIso).deduction
              }
            })
          )
        }

        break

      case 'safety_score':
      case 'employees':
        break
    }
  }

  // Employee scores, from the modules the viewer can see.
  const facts = new Map<string, EmployeeFacts>()

  const fact = (id: string | null) => {
    if (!id) return null
    if (!facts.has(id)) facts.set(id, { openIncidents: 0, recordables: 0, overdueTraining: 0, expiredCerts: 0, expiringCerts: 0, openClaims: 0, completedTraining: 0 })

    return facts.get(id) as EmployeeFacts
  }

  for (const row of incidents) if (INCIDENT_OPEN.includes(row.status)) for (const id of row.people.length ? row.people : [row.personnelId]) if (fact(id)) (fact(id) as EmployeeFacts).openIncidents += 1
  for (const row of osha) if (row.recordable && fact(row.personnelId)) (fact(row.personnelId) as EmployeeFacts).recordables += 1
  for (const row of claims) if (row.status === 'active' && fact(row.personnelId)) (fact(row.personnelId) as EmployeeFacts).openClaims += 1
  for (const row of assignments) if (row.due && row.due < todayIso && row.status !== 'completed') (fact(row.personnelId) as EmployeeFacts).overdueTraining += 1

  for (const row of completions) if (inRange(row.day, from, to)) (fact(row.personnelId) as EmployeeFacts).completedTraining += 1

  // Discipline counts against a person's score only for viewers who may see it (as in 1.0's report).
  for (const row of sources.discipline || []) {
    const points = disciplineImpact([{ action_type: row.type, status: row.status, action_date: row.day }], todayIso).deduction
    const item = points ? fact(row.personnelId) : null

    if (item) item.disciplinePoints = (item.disciplinePoints || 0) + points
  }

  for (const row of current) {
    const item = fact(row.personnelId) as EmployeeFacts

    if (row.expires && row.expires < todayIso) item.expiredCerts += 1
    else if (row.expires && row.expires <= addDaysIso(todayIso, 30)) item.expiringCerts += 1
  }

  const scored = roster.map(person => {
    const item = facts.get(person.id) || { openIncidents: 0, recordables: 0, overdueTraining: 0, expiredCerts: 0, expiringCerts: 0, openClaims: 0, completedTraining: 0 }

    return { person, key: keyOf({ personnelId: person.id, locationId: person.locationId, divisionId: person.divisionId }), score: employeeScore(item), reasons: employeeReasons(item) }
  })

  if (wanted.includes('safety_score')) {
    const values: Record<string, Record<string, number | null>> = {}

    for (const key of allKeys) {
      const mine = <T extends Placed>(rows: T[]) => (key === TOTAL ? rows : rows.filter(row => keyOf(row) === key))
      const groupIncidents = mine(incidents)

      const result = groupScore(
        {
          openIncidents: groupIncidents.filter(row => INCIDENT_OPEN.includes(row.status)).length,
          totalIncidents: groupIncidents.length,
          inspections: mine(inspections).length,
          training: mine(completions.filter(row => inRange(row.day, from, to)).map(row => placeOfPerson(row.personnelId))).length,
          observations: mine(observations).map(row => ({ type: row.type, band: row.band, status: row.status, day: row.day })),
          lastIncidentDay: groupIncidents.map(row => row.day).sort().pop() || null
        },
        todayIso
      )

      const team = scored.filter(row => key === TOTAL || row.key === key)

      values[key] = {
        score: result.score,
        employee_avg: sources.personnel && team.length ? Math.round(team.reduce((sum, row) => sum + row.score, 0) / team.length) : null,
        below_70: sources.personnel ? team.filter(row => row.score < 70).length : null
      }
    }

    const definition = PERF_SECTIONS.find(section => section.key === 'safety_score') as (typeof PERF_SECTIONS)[number]

    sections.push({ key: 'safety_score', label: definition.label, metrics: definition.metrics, values })
  }

  let employees: Record<string, EmployeeLine[]> | null = null

  if (wanted.includes('employees') && sources.personnel) {
    employees = {}

    for (const group of groups) {
      employees[group.key] = scored
        .filter(row => row.key === group.key && row.score < 100)
        .sort((a, b) => a.score - b.score || a.person.name.localeCompare(b.person.name))
        .slice(0, employeeLimit)
        .map(row => ({ id: row.person.id, name: row.person.name, employeeNumber: row.person.employeeNumber, score: row.score, reasons: row.reasons }))
    }
  }

  const notes: string[] = []

  if (sections.some(section => section.key === 'osha') && hours) notes.push(HOURS_SOURCE_NOTES[hours.source])
  if (sections.some(section => section.key === 'osha') && !hours) notes.push(HOURS_SOURCE_NOTES.none)
  if (groupBy === 'department') notes.push('Records are placed in the department of the employee they name (for incidents, the people involved, then the reporter).')
  if (wanted.includes('employees') && !sources.personnel && !omitted.includes('Employees to support')) omitted.push('Employees to support')
  if (sections.some(section => section.key === 'loto')) notes.push('Lockout / Tagout is a company-wide total.')
  if (sections.some(section => section.key === 'jsas') && groupBy !== 'location') notes.push('JSAs are recorded by location, so they are shown as a total only.')
  notes.push('Employee scores start at 100: −12 per open incident, −8 per recordable case, −6 per overdue training, −5 per expired and −2 per expiring certification, −4 per open claim, +2 per training completed in the period (at most +10)' + (sources.discipline ? ', and the points of disciplinary actions from the last 12 months.' : '.'))

  return {
    from,
    to,
    groupBy,
    groups,
    sections,
    employees,
    hoursSource: hours?.source ?? null,
    notes,
    omitted
  }
}

// ---------------------------------------------------------------------------
// Loading a page (or its export): the same numbers either way
// ---------------------------------------------------------------------------

type Raw = Record<string, string | string[] | undefined>

const first = (value: string | string[] | undefined) => (Array.isArray(value) ? value[0] : value) || ''

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export const analyticsToday = () => trainingTodayIso()

export const loadOverview = async ({ organizationId, userId, access, raw }: { organizationId: string; userId: string; access: AnalyticsAccess; raw: Raw }) => {
  const todayIso = analyticsToday()
  const period = parsePeriod(first(raw.period))
  const [locations, names] = await Promise.all([listLocations(organizationId), loadNames(organizationId)])
  const wantedLocation = first(raw.location).toLowerCase()
  const location = locations.find(item => item.id === wantedLocation) || null

  // Twelve months, and the same again before them for the comparison with the previous period.
  const from = addDaysIso(periodStart(todayIso, '1y'), -366)
  const sources = await loadSources({ organizationId, userId, access, from, to: todayIso, todayIso })

  return {
    todayIso,
    period,
    location,
    locations,
    overview: buildOverview({ sources: atLocation(sources, location?.id || null), access, period, locationId: location?.id || null, todayIso, names })
  }
}

export type PerformanceParams = {
  preset: PerfPreset
  from: string
  to: string
  groupBy: PerfGroupBy
  sections: string[]
  employeeLimit: number
  hours: number | null
  locationIds: string[]
}

/** The report's settings from the query string, or the problem with them. */
export const parsePerformanceParams = (raw: Raw, todayIso: string, validLocations: string[]): { params: PerformanceParams } | { error: string } => {
  const range = perfRange(first(raw.preset) || 'ytd', first(raw.from), first(raw.to), todayIso)

  if ('error' in range) return range
  const wanted = (Array.isArray(raw.location) ? raw.location : raw.location ? [raw.location] : []).map(value => value.toLowerCase()).filter(value => UUID.test(value))

  return {
    params: {
      preset: range.preset,
      from: range.from,
      to: range.to,
      groupBy: parseGroupBy(first(raw.groupBy)),
      sections: parseSections(raw.section),
      employeeLimit: parseEmployeeLimit(first(raw.employees)),
      hours: parseHours(first(raw.hours)),
      locationIds: [...new Set(wanted.filter(id => validLocations.includes(id)))]
    }
  }
}

export const loadPerformance = async ({ organizationId, userId, access, params }: { organizationId: string; userId: string; access: AnalyticsAccess; params: PerformanceParams }) => {
  const todayIso = analyticsToday()

  const [sources, names, establishments] = await Promise.all([
    loadSources({ organizationId, userId, access, from: params.from, to: params.to, todayIso }),
    loadNames(organizationId),
    !params.hours && canAnalytics(access, 'osha.view') ? quietly('300A hours', () => loadEstablishmentHours(organizationId, params.from, params.to)) : Promise.resolve([])
  ])

  return buildPerformanceReport({
    sources,
    access,
    from: params.from,
    to: params.to,
    todayIso,
    groupBy: params.groupBy,
    sections: params.sections,
    employeeLimit: params.employeeLimit,
    manualHours: params.hours,
    establishments: establishments || [],
    names,
    locationIds: params.locationIds
  })
}

/** The query string for a set of report settings (links, exports). */
export const performanceQuery = (params: PerformanceParams) => {
  const query = new URLSearchParams({ preset: params.preset, groupBy: params.groupBy, employees: String(params.employeeLimit) })

  if (params.preset === 'custom') {
    query.set('from', params.from)
    query.set('to', params.to)
  }

  for (const section of params.sections) query.append('section', section)
  for (const id of params.locationIds) query.append('location', id)
  if (params.hours) query.set('hours', String(params.hours))

  return query.toString()
}
