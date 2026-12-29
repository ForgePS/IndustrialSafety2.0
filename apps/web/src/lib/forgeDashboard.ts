import { createServiceRoleClient } from '@repo/supabase/server'

import { getBodyMapCardData } from '@/lib/forgeBodyMap'
import { chemicalRights, countChemicalRequests, listExposures } from '@/lib/forgeChemicalAccess'
import { getScopedCorrectiveActions } from '@/lib/forgeCorrectiveActions'
import { covers as craneCovers, craneRights, listLiftPlans, listQualifications, loadCraneSettings } from '@/lib/forgeCraneAccess'
import { crewStandings, matchesCrewStanding } from '@/lib/forgeCraneCrew'
import { approvableBy } from '@/lib/forgeCraneLifts'
import { covers as machineCovers, listMachineDefects, listMachines, machineRights } from '@/lib/forgeMachineAccess'
import { pendingAcknowledgments } from '@/lib/forgeDocumentAccess'
import { getScopedCompanyDrivers, getScopedDotRecords, getScopedDriverFiles } from '@/lib/forgeDot'
import { buildDotAttentionCards, dotDueOverdueLabel } from '@/lib/forgeDotRules'
import type { EffectivePermission } from '@/lib/forgeEffectiveAccess'
import type { EffectiveExperienceElement } from '@/lib/forgeExperience'
import { covers as forkliftCovers, forkliftRights, listOperators } from '@/lib/forgeForkliftAccess'
import { matchesStanding, operatorStandings } from '@/lib/forgeForkliftOperators'
import { hrDashboardCounts } from '@/lib/forgeHrDashboard'
import { getScopedIncidents } from '@/lib/forgeIncidents'
import { getScopedInspections } from '@/lib/forgeInspections'
import { getLotoDashboardCounts } from '@/lib/forgeLoto'
import { listObservations } from '@/lib/forgeObservations'
import { getScopedOshaCases } from '@/lib/forgeOsha'
import { covers, listPermits, permitRights } from '@/lib/forgePermitAccess'
import { OPEN_STATUSES } from '@/lib/forgePermitRules'
import { getScopedTasks } from '@/lib/forgeTasks'
import { getTrainingDashboardCounts } from '@/lib/forgeTraining'
import { trainingTodayIso } from '@/lib/forgeTrainingLms'
import { mfgRights } from '@/lib/forgeManufacturingAccess'
import { startupMissing, todayIn as mfgToday } from '@/lib/forgeManufacturingRules'
import { companyTimeZone as mfgTimeZone, listHazards as listMfgHazards, listLines as listMfgLines, listStops as listMfgStops, loadMfgSettings } from '@/lib/forgeManufacturingServer'
import { companyTimeZone as warehouseTimeZone, listDamage as listRackDamage, listRacks, warehouseRights } from '@/lib/forgeWarehouseAccess'
import { todayIn as warehouseToday } from '@/lib/forgeWarehouseRules'
import { getScopedWcCases } from '@/lib/forgeWorkersComp'
import { selectInChunks } from '@/lib/forgeInChunks'
import { dashboardCalendar } from '@/lib/forgeCalendarReminders'
import {
  SAFETY_PERIODS,
  addDaysIso,
  computeSafetyIndex,
  countByLabel,
  incidentTrend,
  incidentYearComparison,
  injuryHistory,
  injuryHistoryByMonth,
  INJURY_HISTORY_MAX_YEARS,
  normalizeDashboardLayout,
  safetyGrade,
  sortAttention,
  taskSchedule,
  tasksDue,
  type AttentionItem,
  type DashboardLayout,
  type SafetyPeriod
} from '@/lib/forgeDashboardRules'

/**
 * Home dashboard data (port of 1.0 `dashboard()` and industrial-dashboard). Every source is read through its
 * module's scoped loader with the viewer's own view permission, so a count never includes a record the viewer
 * could not open. A source that fails is logged and left out; it never breaks the page.
 */

type Access = { effective: EffectivePermission[] }

const allowed = (access: Access, key: string) => access.effective.find(item => item.permissionKey === key && item.allowed) || null

const quietly = async <T>(label: string, load: () => Promise<T>): Promise<T | null> => {
  try {
    return await load()
  } catch (error) {
    console.error(`Dashboard: ${label} failed`, error)

    return null
  }
}

const day = (value: string | null | undefined) => (value ? String(value).slice(0, 10) : '')

export const getDashboardLayout = async ({ organizationId, userId }: { organizationId: string; userId: string }): Promise<DashboardLayout> => {
  const supabase = createServiceRoleClient() as any

  const { data } = await supabase.from('forge_dashboard_layouts').select('layout').eq('organization_id', organizationId).eq('user_id', userId).maybeSingle()

  return normalizeDashboardLayout(data?.layout)
}

export type QuickAction = { key: string; label: string; href: string }

export type SafetyIndexPeriod = { period: SafetyPeriod; label: string; score: number; grade: string; openIncidents: number; totalIncidents: number; inspections: number; training: number }

export type DashboardData = {
  todayIso: string
  attention: AttentionItem[] | null
  quickActions: QuickAction[]
  tasksDue: Array<{ id: string; title: string; status: string; due_at: string | null; priority: string | null; overdue: boolean }> | null
  taskScheduler: ReturnType<typeof taskSchedule> | null
  safetyIndex: { periods: SafetyIndexPeriod[]; dotCompliance: number | null } | null
  incidentTrend: ReturnType<typeof incidentTrend> | null
  incidentYears: ReturnType<typeof incidentYearComparison> | null
  injuryHistory: ReturnType<typeof injuryHistory> | null

  /** Injury History graph: injuries and lost-time cases by month, the last 10 years, oldest first. */
  injuryHistoryMonths: ReturnType<typeof injuryHistoryByMonth> | null
  inspectionsBySite: Array<{ label: string; count: number }> | null
  bodyMap: Awaited<ReturnType<typeof getBodyMapCardData>>

  /** Upcoming Events and My Reminders (null without the calendar). */
  calendar: Awaited<ReturnType<typeof dashboardCalendar>>
  workspace: EffectiveExperienceElement[]
}

export const getDashboardData = async ({
  organizationId,
  userId,
  access,
  modules
}: {
  organizationId: string
  userId: string
  access: Access
  modules: EffectiveExperienceElement[]
}): Promise<DashboardData> => {
  const todayIso = trainingTodayIso()

  const scope = (key: string) => {
    const permission = allowed(access, key)

    return permission ? { organizationId, userId, permission } : null
  }

  const incidentsScope = scope('incidents.view')
  const tasksScope = scope('tasks.view')
  const actionsScope = scope('corrective_actions.view')
  const inspectionsScope = scope('inspections.view')
  const observationsScope = scope('observations.view')
  const trainingScope = scope('training.view')
  const lotoScope = scope('loto.view')
  const wcScope = scope('workers_comp.view')
  const dotScope = scope('dot.view')
  const oshaScope = scope('osha.view')
  const year = Number(todayIso.slice(0, 4))
  const safetyPeriods = Object.keys(SAFETY_PERIODS) as SafetyPeriod[]
  const periodStarts = safetyPeriods.map(period => addDaysIso(todayIso, -SAFETY_PERIODS[period].days))

  // These don't depend on anything below, so they start now, alongside the main reads. quietly() never rejects.

  // Port slice 12: published documents distributed to the viewer that they still need to acknowledge.
  const documentsToReadLoad = allowed(access, 'documents.view')
    ? quietly('documents to read', async () => (await pendingAcknowledgments(organizationId, userId)).length)
    : null

  // Slice 49: time off to decide, the viewer's own onboarding steps and reviews, and new HR cases.
  const hrCountsLoad = quietly('human resources', () => hrDashboardCounts({ organizationId, userId, access }))

  // Port slice 18: permits waiting for the viewer's approval, and open permits past their end time at the
  // locations they approve for.
  const permitCountsLoad = allowed(access, 'permits.approve')
    ? quietly('permits', async () => {
        const rights = await permitRights(organizationId, userId, access)
        const rows = await listPermits({ organizationId, rights, open: true })
        const now = Date.now()
        const approvable = rows.filter((row: any) => covers(rights.approve, row.location_id))

        return {
          waiting: approvable.filter((row: any) => row.status === 'requested' && row.requested_by !== userId).length,
          expired: approvable.filter((row: any) => OPEN_STATUSES.includes(row.status) && new Date(row.valid_until).getTime() <= now).length
        }
      })
    : null

  // Port slice 19: forklift operators the viewer authorizes whose evaluation has expired, is due within the reminder
  // window, or who need refresher training.
  const forkliftsDueLoad = allowed(access, 'forklifts.authorize')
    ? quietly('forklift operators', async () => {
        const rights = await forkliftRights(organizationId, userId, access)
        const operators = (await listOperators({ organizationId, rights })).filter(operator => forkliftCovers(rights.authorize, operator.person.locationId))
        const { standings } = await operatorStandings(organizationId, operators)

        return operators.filter(operator => matchesStanding(standings.get(operator.id) || 'none', 'due')).length
      })
    : null

  // Port slice 20: submitted lift plans at the locations the viewer approves for (not their own critical ones, which
  // need someone else), and crew qualifications the viewer qualifies that have expired or are due within the window.
  const liftPlansWaitingLoad = allowed(access, 'cranes.approve')
    ? quietly('lift plans', async () => {
        const [rights, settings] = await Promise.all([craneRights(organizationId, userId, access), loadCraneSettings(organizationId)])
        const plans = await listLiftPlans({ organizationId, rights, status: 'submitted' })

        return plans.filter((plan: any) => craneCovers(rights.approve, plan.location_id) && approvableBy(plan, userId, settings)).length
      })
    : null

  const craneCrewDueLoad = allowed(access, 'cranes.qualify')
    ? quietly('crane crew', async () => {
        const rights = await craneRights(organizationId, userId, access)
        const rows = (await listQualifications({ organizationId, rights })).filter(row => craneCovers(rights.qualify, row.person.locationId))
        const { standings } = await crewStandings(organizationId, rows)

        return rows.filter(row => matchesCrewStanding(standings.get(row.id) || 'none', 'due')).length
      })
    : null

  // Port slice 21: open critical machine defects (each keeps its machine out of service) at the locations the viewer
  // manages machines for.
  const machineDefectsLoad = allowed(access, 'machines.manage')
    ? quietly('machine defects', async () => {
        const rights = await machineRights(organizationId, userId, access)
        const machines = (await listMachines({ organizationId, rights })).filter(machine => machineCovers(rights.manage, machine.asset.location_id))

        if (!machines.length) return 0
        const defects = await listMachineDefects({ organizationId, machineIds: machines.map(machine => machine.id), openOnly: true })

        return defects.filter(defect => defect.critical && defect.status === 'open').length
      })
    : null

  // Port slice 22: chemical requests waiting for approval, and exposure samples over the limit with no corrective action
  // at the locations the viewer approves chemicals for.
  const chemicalCountsLoad = allowed(access, 'chemicals.approve')
    ? quietly('chemicals', async () => {
        const rights = await chemicalRights(organizationId, userId, access)
        const [requests, exposures] = await Promise.all([countChemicalRequests(organizationId), listExposures({ organizationId, grant: rights.approve, overOnly: true })])

        return { requests, over: exposures.filter(exposure => !exposure.capa_id).length }
      })
    : null

  // Port slice 24: racks out of service and amber rack damage past its repair date, at the locations the viewer manages
  // warehouse safety for.
  const warehouseCountsLoad = allowed(access, 'warehouse.manage')
    ? quietly('warehouse racks', async () => {
        const rights = await warehouseRights(organizationId, userId, access)
        const racks = await listRacks({ organizationId, grant: rights.manage })

        if (!racks.length) return { out: 0, late: 0 }
        const [damage, timeZone] = await Promise.all([listRackDamage({ organizationId, rackIds: racks.map(rack => rack.id), openOnly: true }), warehouseTimeZone(organizationId)])
        const today = warehouseToday(timeZone)

        return {
          out: racks.filter(rack => rack.status === 'out_of_service').length,
          late: damage.filter(item => item.severity === 'amber' && item.repair_due_on && item.repair_due_on < today).length
        }
      })
    : null

  // Port slice 25: lines on safety hold, safety stops not yet reviewed, hazard reviews past due and running lines with no
  // startup check today, at the locations the viewer manages manufacturing safety for.
  const mfgCountsLoad = allowed(access, 'manufacturing.manage')
    ? quietly('manufacturing lines', async () => {
        const rights = await mfgRights(organizationId, userId, access)
        const lines = await listMfgLines({ organizationId, grant: rights.manage })

        if (!lines.length) return { held: 0, stops: 0, hazards: 0, startup: 0 }
        const lineIds = lines.map(line => line.id)

        const [stops, hazards, timeZone, settings] = await Promise.all([
          listMfgStops({ organizationId, lineIds, notReviewed: true }),
          listMfgHazards({ organizationId, lineIds }),
          mfgTimeZone(organizationId),
          loadMfgSettings(organizationId)
        ])

        const today = mfgToday(timeZone)

        return {
          held: lines.filter(line => line.status === 'safety_hold').length,
          stops: stops.length,
          hazards: hazards.filter(hazard => hazard.status !== 'closed' && hazard.review_due_on && hazard.review_due_on < today).length,
          startup: lines.filter(line => startupMissing(line, today, settings)).length
        }
      })
    : null

  const [incidents, tasks, actions, inspections, observations, training, loto, wcCases, dot, oshaCases, bodyMap, calendar] = await Promise.all([
    incidentsScope ? quietly('incidents', () => getScopedIncidents(incidentsScope)) : null,
    tasksScope ? quietly('tasks', () => getScopedTasks(tasksScope)) : null,
    actionsScope ? quietly('corrective actions', () => getScopedCorrectiveActions(actionsScope)) : null,
    inspectionsScope ? quietly('inspections', () => getScopedInspections(inspectionsScope)) : null,
    observationsScope ? quietly('observations', () => listObservations(observationsScope)) : null,
    trainingScope ? quietly('training', () => getTrainingDashboardCounts({ ...trainingScope, today: todayIso, renewBy: addDaysIso(todayIso, 30), since: periodStarts })) : null,
    lotoScope ? quietly('loto', () => getLotoDashboardCounts({ ...lotoScope, today: todayIso })) : null,
    wcScope ? quietly('workers comp', () => getScopedWcCases(wcScope)) : null,
    dotScope
      ? quietly('dot', async () => {
          const [files, drivers, records] = await Promise.all([getScopedDriverFiles({ ...dotScope, todayIso }), getScopedCompanyDrivers(dotScope), getScopedDotRecords(dotScope)])

          return { files, drivers, records }
        })
      : null,
    oshaScope
      ? quietly('osha', async () => (await Promise.all(Array.from({ length: INJURY_HISTORY_MAX_YEARS }, (_, index) => getScopedOshaCases({ ...oshaScope, year: year - index })))).flat())
      : null,
    quietly('body map', () => getBodyMapCardData({ organizationId, userId, access })),
    allowed(access, 'calendar.view') || allowed(access, 'calendar.manage') ? quietly('calendar', () => dashboardCalendar({ organizationId, userId, access })) : null
  ])

  const attention: AttentionItem[] = []

  if (incidents) {
    attention.push({ key: 'incidents-review', label: 'Incidents awaiting review', count: incidents.filter((item: any) => item.status === 'submitted').length, href: '/incidents', tone: 'warning' })
    attention.push({ key: 'incidents-returned', label: 'Incidents returned for changes', count: incidents.filter((item: any) => item.status === 'returned').length, href: '/incidents', tone: 'info' })
  }

  if (actions) {
    const open = actions.filter((item: any) => ['open', 'in_progress', 'pending_verification'].includes(item.status))
    const overdue = open.filter((item: any) => day(item.due_at) && day(item.due_at) < todayIso).length

    attention.push({ key: 'actions-overdue', label: 'Corrective actions overdue', count: overdue, href: '/corrective-actions', tone: 'danger' })
    attention.push({
      key: 'actions-verify',
      label: 'Corrective actions to verify',
      count: open.filter((item: any) => item.status === 'pending_verification').length,
      href: '/corrective-actions',
      tone: 'warning'
    })
  }

  if (inspections) {
    attention.push({
      key: 'inspections-open',
      label: 'Inspections in progress',
      count: inspections.filter((item: any) => ['draft', 'in_progress', 'returned'].includes(item.status)).length,
      href: '/inspections',
      tone: 'info'
    })
    attention.push({ key: 'inspections-review', label: 'Inspections awaiting approval', count: inspections.filter((item: any) => item.status === 'submitted').length, href: '/inspections', tone: 'warning' })
  }

  if (observations) {
    attention.push({
      key: 'observations-review',
      label: 'Observations to review',
      count: observations.filter((item: any) => ['submitted', 'review'].includes(item.status)).length,
      href: '/observations',
      tone: 'warning'
    })
    attention.push({ key: 'observations-action', label: 'Observations needing action', count: observations.filter((item: any) => item.status === 'action_required').length, href: '/observations', tone: 'danger' })
  }

  if (tasks) {
    const mine = tasks.filter((item: any) => item.assigned_user_id === userId && ['open', 'in_progress', 'blocked'].includes(item.status))

    attention.push({ key: 'tasks-mine', label: 'My open tasks', count: mine.length, detail: `${mine.filter((item: any) => day(item.due_at) && day(item.due_at) < todayIso).length} overdue`, href: '/tasks', tone: 'primary' })
  }

  if (training) {
    const { overdue, expiring, expired } = training

    attention.push({ key: 'training-overdue', label: 'Training overdue', count: overdue, href: '/training?status=overdue', tone: 'danger' })
    attention.push({ key: 'training-renewals', label: 'Certifications expiring in 30 days', count: expiring, detail: expired ? `${expired} expired` : undefined, href: '/training/reports', tone: 'warning' })
  }

  if (loto) {
    attention.push({ key: 'loto-review', label: 'LOTO procedures past review', count: loto.pastReview, href: '/loto?status=approved', tone: 'warning' })
    attention.push({ key: 'loto-no-review-date', label: 'LOTO procedures with no review date', count: loto.noReviewDate, href: '/loto?status=no-review-date', tone: 'warning' })
    attention.push({ key: 'loto-review-queue', label: 'LOTO procedures in review', count: loto.inReview, href: '/loto?status=review', tone: 'info' })
    attention.push({ key: 'loto-open', label: 'Open lockouts', count: loto.openLockouts, href: '/loto/lockouts', tone: 'info' })
  }

  if (wcCases) {
    const active = wcCases.filter((item: any) => item.status === 'active')

    attention.push({ key: 'wc-active', label: "Active workers' comp cases", count: active.length, href: '/workers-comp', tone: 'info' })
    attention.push({
      key: 'wc-next-action',
      label: "Workers' comp next actions overdue",
      count: active.filter((item: any) => day(item.next_action_due) && day(item.next_action_due) < todayIso).length,
      href: '/workers-comp',
      tone: 'danger'
    })
  }

  let dotCompliance: number | null = null

  if (dot) {
    const cards = buildDotAttentionCards(dot.files, dot.drivers)
    const fileFollowUps = dot.files.filter(file => file.issues.some(issue => cards.some(card => card.source === 'dqf' && card.kind === issue.kind))).length
    const rosterFollowUps = dot.drivers.filter((driver: any) => driver.issues.some((issue: any) => cards.some(card => card.source === 'roster' && card.kind === issue.kind))).length

    attention.push({ key: 'dot-files', label: 'Driver files needing follow-up', count: fileFollowUps, href: '/dot', tone: 'warning' })
    attention.push({ key: 'dot-roster', label: 'Company drivers needing follow-up', count: rosterFollowUps, href: '/dot/company-drivers', tone: 'info' })
    attention.push({
      key: 'dot-records',
      label: 'DOT records overdue',
      count: dot.records.filter((record: any) => dotDueOverdueLabel(record, todayIso)?.overdue).length,
      href: '/dot/records',
      tone: 'danger'
    })

    const compliant = dot.files.filter(file => !file.issues.some(issue => issue.kind !== 'expiring')).length

    dotCompliance = dot.files.length ? Math.round((compliant / dot.files.length) * 100) : null
  }

  const documentsToRead = await documentsToReadLoad

  if (documentsToRead !== null) attention.push({ key: 'documents-to-read', label: 'Documents to read', count: documentsToRead, href: '/documents/acknowledgments', tone: 'primary' })

  const hrCounts = await hrCountsLoad

  if (hrCounts) {
    if (hrCounts.requests !== null) attention.push({ key: 'hr-time-off', label: 'Time off requests to decide', count: hrCounts.requests, href: hrCounts.requestsHref, tone: 'warning' })
    if (hrCounts.mySteps !== null) attention.push({ key: 'hr-my-steps', label: 'Onboarding steps for you', count: hrCounts.mySteps, href: '/my-hr', tone: 'primary' })
    if (hrCounts.reviews !== null) attention.push({ key: 'hr-my-reviews', label: 'Reviews waiting for you', count: hrCounts.reviews, href: hrCounts.reviewsHref, tone: 'primary' })
    if (hrCounts.cases !== null) attention.push({ key: 'hr-cases', label: 'New HR cases', count: hrCounts.cases, href: '/hr/cases', tone: 'danger' })
  }

  const permitCounts = await permitCountsLoad

  if (permitCounts) {
    attention.push({ key: 'permits-waiting', label: 'Permits waiting for your approval', count: permitCounts.waiting, href: '/permits', tone: 'warning' })
    attention.push({ key: 'permits-expired', label: 'Open permits past their end time', count: permitCounts.expired, href: '/permits', tone: 'danger' })
  }

  const forkliftsDue = await forkliftsDueLoad

  if (forkliftsDue !== null) attention.push({ key: 'forklift-operators-due', label: 'Forklift operators due for re-evaluation', count: forkliftsDue, href: '/forklifts/operators?standing=due', tone: 'warning' })

  const liftPlansWaiting = await liftPlansWaitingLoad

  if (liftPlansWaiting !== null) attention.push({ key: 'lift-plans-waiting', label: 'Lift plans waiting for your approval', count: liftPlansWaiting, href: '/cranes/lifts?status=submitted', tone: 'warning' })

  const craneCrewDue = await craneCrewDueLoad

  if (craneCrewDue !== null) attention.push({ key: 'crane-crew-due', label: 'Crane crew qualifications expiring', count: craneCrewDue, href: '/cranes/crew?standing=due', tone: 'warning' })

  const machineDefects = await machineDefectsLoad

  if (machineDefects !== null) attention.push({ key: 'machine-critical-defects', label: 'Critical machine defects open', count: machineDefects, href: '/machines/defects', tone: 'warning' })

  const chemicalCounts = await chemicalCountsLoad

  if (chemicalCounts !== null) {
    attention.push({ key: 'chemical-requests', label: 'Chemical requests waiting', count: chemicalCounts.requests, href: '/chemicals/list?status=requested', tone: 'warning' })
    attention.push({ key: 'chemical-exposures-over', label: 'Exposures over the limit', count: chemicalCounts.over, href: '/chemicals/exposures?result=over_limit', tone: 'danger' })
  }

  const warehouseCounts = await warehouseCountsLoad

  if (warehouseCounts !== null) {
    attention.push({ key: 'warehouse-racks-out', label: 'Racks out of service', count: warehouseCounts.out, href: '/warehouse/racks?status=out_of_service', tone: 'danger' })
    attention.push({ key: 'warehouse-amber-late', label: 'Rack damage past its repair date', count: warehouseCounts.late, href: '/warehouse/racks?status=restricted', tone: 'warning' })
  }

  const mfgCounts = await mfgCountsLoad

  if (mfgCounts !== null) {
    attention.push({ key: 'mfg-lines-held', label: 'Production lines on safety hold', count: mfgCounts.held, href: '/manufacturing/lines?status=safety_hold', tone: 'danger' })
    attention.push({ key: 'mfg-stops-open', label: 'Safety stops not yet reviewed', count: mfgCounts.stops, href: '/manufacturing#stops', tone: 'warning' })
    attention.push({ key: 'mfg-hazard-reviews', label: 'Line hazard reviews overdue', count: mfgCounts.hazards, href: '/manufacturing#hazards', tone: 'warning' })
    attention.push({ key: 'mfg-startup-missing', label: "Lines without today's startup check", count: mfgCounts.startup, href: '/manufacturing/lines?startup=missing', tone: 'warning' })
  }

  if (oshaScope && incidents) {
    const awaiting = await quietly('osha awaiting', async () => {
      const injuries = incidents.filter(
        (item: any) => item.status !== 'draft' && day(item.occurred_at).startsWith(`${year}-`) && (item.involves_injury || item.incident_type === 'injury' || item.osha_review_flag)
      )

      if (!injuries.length) return 0

      const supabase = createServiceRoleClient() as any

      const { data } = await selectInChunks<any>(
        injuries.map((item: any) => item.id),
        chunk => supabase.from('forge_osha_cases').select('incident_id, id').eq('organization_id', organizationId).neq('status', 'voided').in('incident_id', chunk).order('id')
      )

      const decided = new Set((data || []).map((row: any) => row.incident_id))

      return injuries.filter((item: any) => !decided.has(item.id)).length
    })

    if (awaiting !== null) attention.push({ key: 'osha-awaiting', label: 'Injuries awaiting an OSHA decision', count: awaiting, href: '/osha', tone: 'warning' })
  }

  const quickActions: QuickAction[] = [
    allowed(access, 'incidents.create') && { key: 'incident', label: 'Report Incident', href: '/incidents/create' },
    allowed(access, 'observations.create') && { key: 'observation', label: 'New Observation', href: '/observations/create' },
    allowed(access, 'inspections.create') && { key: 'inspection', label: 'Start Inspection', href: '/inspections/create' },
    allowed(access, 'tasks.create') && { key: 'task', label: 'New Task', href: '/tasks/create' }
  ].filter((item): item is QuickAction => Boolean(item))

  // Safety index (1.0): incidents, inspections and training completed in the period.
  let safetyIndex: DashboardData['safetyIndex'] = null

  if (incidents || inspections || training || dotCompliance !== null) {
    const periods = safetyPeriods.map((period, index) => {
      const from = periodStarts[index]!
      const inPeriod = (value: string | null | undefined) => day(value) >= from && day(value) <= todayIso
      const periodIncidents = (incidents || []).filter((item: any) => item.status !== 'draft' && inPeriod(item.occurred_at))
      const openIncidents = periodIncidents.filter((item: any) => item.status !== 'closed').length
      const inspectionCount = (inspections || []).filter((item: any) => item.status !== 'draft' && inPeriod(item.inspection_date || item.created_at)).length
      const trainingCount = training?.completed[index] ?? 0
      const score = computeSafetyIndex({ openIncidents, totalIncidents: periodIncidents.length, inspectionCount, trainingCount })

      return {
        period,
        label: SAFETY_PERIODS[period].label,
        score,
        grade: safetyGrade(score),
        openIncidents,
        totalIncidents: periodIncidents.length,
        inspections: inspectionCount,
        training: trainingCount
      }
    })

    safetyIndex = { periods, dotCompliance }
  }

  const twelveMonthsAgo = addDaysIso(todayIso, -365)

  return {
    todayIso,
    attention: attention.length ? sortAttention(attention) : null,
    quickActions,
    tasksDue: tasks
      ? tasksDue(
          tasks
            .filter((item: any) => item.assigned_user_id === userId)
            .map((item: any) => ({ id: item.id, title: item.title || item.task_number, status: item.status, due_at: item.due_at, priority: item.priority || null })),
          todayIso
        )
      : null,
    taskScheduler: tasks ? taskSchedule(tasks as any[], todayIso) : null,
    safetyIndex,
    incidentTrend: incidents ? incidentTrend(incidents as any[], todayIso) : null,
    incidentYears: incidents ? incidentYearComparison(incidents as any[], todayIso, 5) : null,
    injuryHistory: incidents || oshaCases ? injuryHistory({ incidents: (incidents || []) as any[], oshaCases: (oshaCases as any[]) || null, todayIso }) : null,
    injuryHistoryMonths: incidents || oshaCases ? injuryHistoryByMonth({ incidents: (incidents || []) as any[], oshaCases: (oshaCases as any[]) || null, todayIso }) : null,
    inspectionsBySite: inspections
      ? countByLabel(inspections.filter((item: any) => item.status !== 'draft' && day(item.inspection_date || item.created_at) >= twelveMonthsAgo).map((item: any) => item.locations?.name)).slice(0, 12)
      : null,
    bodyMap,
    calendar,
    workspace: modules
  }
}
