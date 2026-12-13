import { createServiceRoleClient } from '@repo/supabase/server'

import {
  detectIncidentTrends,
  detectRecurringIncidents,
  detectTrainingGaps,
  type PatternAssignment,
  type PatternIncident
} from '@/lib/forgeAiWatchPatterns'
import { chunk, selectAllPages } from '@/lib/forgeInChunks'

type WatchCandidate = {
  ruleKey: string
  targetType: string
  targetId: string
  targetReference: string | null
  title: string
  summary: string
  locationId: string | null
  divisionId: string | null
  data: Record<string, unknown>
}

type WatchRule = {
  id: string
  organization_id: string
  enabled: boolean
  config: Record<string, unknown>
  name_override: string | null
  severity_override: 'info' | 'warning' | 'high' | 'critical' | null
  forge_ai_watch_rule_templates: {
    rule_key: string
    name: string
    severity: 'info' | 'warning' | 'high' | 'critical'
    required_permission_key: string
  }
}

const integerConfig = (
  config: Record<string, unknown> | null | undefined,
  key: string,
  fallback: number,
  min: number,
  max: number
) => {
  const parsed = Number(config?.[key])
  if (!Number.isFinite(parsed)) return fallback
  return Math.min(Math.max(Math.trunc(parsed), min), max)
}

const daysBetween = (earlier: string, later = new Date()) => {
  const start = new Date(earlier + (earlier.length === 10 ? 'T00:00:00Z' : ''))
  return Math.max(0, Math.floor((later.getTime() - start.getTime()) / 86_400_000))
}

const evaluateTrainingOverdue = async (
  supabase: any,
  organizationId: string,
  config: Record<string, unknown>
): Promise<WatchCandidate[]> => {
  const minimumDays = integerConfig(config, 'days_overdue', 1, 0, 3650)
  const cutoff = new Date(Date.now() - minimumDays * 86_400_000).toISOString().slice(0, 10)

  const { data, error } = await selectAllPages<any>((from, to) =>
    supabase
      .from('forge_training_assignments')
      .select('id, status, due_date, forge_training_courses(title, course_code), forge_personnel(id, first_name, last_name, employee_number, location_id, division_id)')
      .eq('organization_id', organizationId)
      .lt('due_date', cutoff)
      .not('status', 'in', '(completed,canceled)')
      .order('due_date')
      .order('id')
      .range(from, to)
  )

  if (error) throw new Error('Overdue training watch failed: ' + error.message)

  return (data || []).map((row: any) => {
    const person = row.forge_personnel
    const course = row.forge_training_courses
    const personName = person
      ? [person.first_name, person.last_name].filter(Boolean).join(' ')
      : 'Personnel record'

    return {
      ruleKey: 'training.overdue',
      targetType: 'training_assignment',
      targetId: row.id,
      targetReference: course?.course_code || null,
      title: 'Overdue training: ' + (course?.title || 'Training assignment'),
      summary:
        personName +
        ' is ' +
        String(daysBetween(row.due_date)) +
        ' day(s) past the due date' +
        (row.due_date ? ' (' + row.due_date + ').' : '.'),
      locationId: person?.location_id || null,
      divisionId: person?.division_id || null,
      data: {
        due_date: row.due_date,
        status: row.status,
        course_title: course?.title || null,
        course_code: course?.course_code || null,
        personnel_name: personName,
        employee_number: person?.employee_number || null,
        path: '/training'
      }
    }
  })
}

const evaluateCriticalInspectionFindings = async (
  supabase: any,
  organizationId: string
): Promise<WatchCandidate[]> => {
  const { data, error } = await selectAllPages<any>((from, to) =>
    supabase
      .from('forge_inspection_findings')
      .select('id, title, description, severity, status, due_date, inspection_id, forge_inspections(inspection_number, location_id, division_id)')
      .eq('organization_id', organizationId)
      .eq('severity', 'critical')
      .not('status', 'in', '(closed,canceled)')
      .order('created_at')
      .order('id')
      .range(from, to)
  )

  if (error) throw new Error('Critical inspection finding watch failed: ' + error.message)

  return (data || []).map((row: any) => ({
    ruleKey: 'inspection.critical_open_finding',
    targetType: 'inspection_finding',
    targetId: row.id,
    targetReference: row.forge_inspections?.inspection_number || null,
    title: 'Critical inspection finding: ' + row.title,
    summary:
      'Critical finding remains ' +
      String(row.status).replaceAll('_', ' ') +
      (row.due_date ? ' with due date ' + row.due_date + '.' : '.'),
    locationId: row.forge_inspections?.location_id || null,
    divisionId: row.forge_inspections?.division_id || null,
    data: {
      finding_title: row.title,
      finding_status: row.status,
      due_date: row.due_date,
      inspection_id: row.inspection_id,
      inspection_number: row.forge_inspections?.inspection_number || null,
      path: row.inspection_id ? '/inspections/' + row.inspection_id : '/inspections'
    }
  }))
}

const evaluateOverdueInspectionFindings = async (
  supabase: any,
  organizationId: string,
  config: Record<string, unknown>
): Promise<WatchCandidate[]> => {
  const minimumDays = integerConfig(config, 'days_overdue', 1, 0, 3650)
  const cutoff = new Date(Date.now() - minimumDays * 86_400_000).toISOString().slice(0, 10)

  const { data, error } = await selectAllPages<any>((from, to) =>
    supabase
      .from('forge_inspection_findings')
      .select('id, title, description, severity, status, due_date, inspection_id, forge_inspections(inspection_number, location_id, division_id)')
      .eq('organization_id', organizationId)
      .lt('due_date', cutoff)
      .not('status', 'in', '(closed,canceled)')
      .order('due_date')
      .order('id')
      .range(from, to)
  )

  if (error) throw new Error('Overdue inspection finding watch failed: ' + error.message)

  return (data || []).map((row: any) => ({
    ruleKey: 'inspection.overdue_finding',
    targetType: 'inspection_finding',
    targetId: row.id,
    targetReference: row.forge_inspections?.inspection_number || null,
    title: 'Overdue inspection finding: ' + row.title,
    summary:
      'Finding is ' +
      String(daysBetween(row.due_date)) +
      ' day(s) overdue and remains ' +
      String(row.status).replaceAll('_', ' ') +
      '.',
    locationId: row.forge_inspections?.location_id || null,
    divisionId: row.forge_inspections?.division_id || null,
    data: {
      severity: row.severity,
      due_date: row.due_date,
      finding_status: row.status,
      inspection_id: row.inspection_id,
      inspection_number: row.forge_inspections?.inspection_number || null,
      path: row.inspection_id ? '/inspections/' + row.inspection_id : '/inspections'
    }
  }))
}

const evaluateAssetsByState = async (
  supabase: any,
  organizationId: string,
  ruleKey: 'asset.out_of_service' | 'asset.poor_condition'
): Promise<WatchCandidate[]> => {
  const query = () => {
    const base = supabase
      .from('forge_assets')
      .select('id, asset_number, name, status, condition, criticality, location_id, division_id')
      .eq('organization_id', organizationId)
      .is('retired_at', null)
      .order('name')

    return ruleKey === 'asset.out_of_service'
      ? base.eq('status', 'out_of_service')
      : base.in('condition', ['poor','unserviceable'])
  }

  const { data, error } = await selectAllPages<any>((from, to) => query().order('id').range(from, to))
  if (error) throw new Error('Asset condition watch failed: ' + error.message)

  return (data || []).map((row: any) => ({
    ruleKey,
    targetType: 'asset',
    targetId: row.id,
    targetReference: row.asset_number,
    title:
      ruleKey === 'asset.out_of_service'
        ? 'Asset out of service: ' + row.name
        : 'Asset condition requires attention: ' + row.name,
    summary:
      ruleKey === 'asset.out_of_service'
        ? row.asset_number + ' is currently marked Out of Service.'
        : row.asset_number + ' is currently in ' + String(row.condition).replaceAll('_', ' ') + ' condition.',
    locationId: row.location_id,
    divisionId: row.division_id,
    data: {
      asset_number: row.asset_number,
      asset_name: row.name,
      status: row.status,
      condition: row.condition,
      criticality: row.criticality,
      path: '/assets/' + row.id
    }
  }))
}

const evaluateMaintenanceDue = async (
  supabase: any,
  organizationId: string,
  config: Record<string, unknown>
): Promise<WatchCandidate[]> => {
  const daysAhead = integerConfig(config, 'days_ahead', 14, 0, 365)
  const today = new Date().toISOString().slice(0, 10)
  const through = new Date(Date.now() + daysAhead * 86_400_000).toISOString().slice(0, 10)

  const { data, error } = await selectAllPages<any>((from, to) =>
    supabase
      .from('forge_asset_maintenance')
      .select('id, asset_id, maintenance_type, next_due_date, description, forge_assets(asset_number, name, status, location_id, division_id, retired_at)')
      .eq('organization_id', organizationId)
      .not('next_due_date', 'is', null)
      .lte('next_due_date', through)
      .order('next_due_date')
      .order('id')
      .range(from, to)
  )

  if (error) throw new Error('Maintenance due watch failed: ' + error.message)

  return (data || [])
    .filter((row: any) => !row.forge_assets?.retired_at)
    .map((row: any) => {
      const overdue = row.next_due_date < today
      const asset = row.forge_assets

      return {
        ruleKey: 'asset.maintenance_due',
        targetType: 'asset_maintenance',
        targetId: row.id,
        targetReference: asset?.asset_number || null,
        title: (overdue ? 'Asset maintenance overdue: ' : 'Asset maintenance due: ') + (asset?.name || 'Asset'),
        summary:
          (asset?.asset_number || 'Asset') +
          ' has ' +
          String(row.maintenance_type).replaceAll('_', ' ') +
          ' maintenance ' +
          (overdue
            ? String(daysBetween(row.next_due_date)) + ' day(s) overdue.'
            : 'due by ' + row.next_due_date + '.'),
        locationId: asset?.location_id || null,
        divisionId: asset?.division_id || null,
        data: {
          asset_id: row.asset_id,
          asset_number: asset?.asset_number || null,
          asset_name: asset?.name || null,
          maintenance_type: row.maintenance_type,
          next_due_date: row.next_due_date,
          overdue,
          path: row.asset_id ? '/assets/' + row.asset_id : '/assets'
        }
      }
    })
}

const evaluateIncidentsAwaitingReview = async (
  supabase: any,
  organizationId: string,
  config: Record<string, unknown>
): Promise<WatchCandidate[]> => {
  const minimumAgeHours = integerConfig(config, 'minimum_age_hours', 24, 0, 24 * 365)
  const cutoff = new Date(Date.now() - minimumAgeHours * 3_600_000).toISOString()

  const { data, error } = await selectAllPages<any>((from, to) =>
    supabase
      .from('forge_incidents')
      .select('id, incident_number, summary, severity, status, submitted_at, location_id, division_id')
      .eq('organization_id', organizationId)
      .eq('status', 'submitted')
      .lte('submitted_at', cutoff)
      .order('submitted_at')
      .order('id')
      .range(from, to)
  )

  if (error) throw new Error('Incident review watch failed: ' + error.message)

  return (data || []).map((row: any) => {
    const hours = row.submitted_at
      ? Math.max(0, Math.floor((Date.now() - new Date(row.submitted_at).getTime()) / 3_600_000))
      : minimumAgeHours

    return {
      ruleKey: 'incident.awaiting_review',
      targetType: 'incident',
      targetId: row.id,
      targetReference: row.incident_number,
      title: 'Incident awaiting review: ' + row.incident_number,
      summary: 'Submitted incident has been awaiting review for approximately ' + String(hours) + ' hour(s).',
      locationId: row.location_id,
      divisionId: row.division_id,
      data: {
        incident_number: row.incident_number,
        summary: row.summary,
        severity: row.severity,
        submitted_at: row.submitted_at,
        path: '/incidents/' + row.id
      }
    }
  })
}


const evaluateLotoReviewDue = async (
  supabase: any,
  organizationId: string,
  config: Record<string, unknown>
): Promise<WatchCandidate[]> => {
  const daysAhead = integerConfig(config, 'days_ahead', 30, 0, 365)
  const today = new Date().toISOString().slice(0, 10)
  const through = new Date(Date.now() + daysAhead * 86_400_000).toISOString().slice(0, 10)

  const { data, error } = await selectAllPages<any>((from, to) =>
    supabase
      .from('forge_loto_procedures')
      .select('id, procedure_number, title, status, next_review_date, asset_id, forge_assets(asset_number, name, location_id, division_id)')
      .eq('organization_id', organizationId)
      .eq('status', 'approved')
      .not('next_review_date', 'is', null)
      .lte('next_review_date', through)
      .order('next_review_date')
      .order('id')
      .range(from, to)
  )

  if (error) throw new Error('LOTO periodic-review watch failed: ' + error.message)

  return (data || []).map((row: any) => {
    const overdue = row.next_review_date < today
    const asset = row.forge_assets

    return {
      ruleKey: 'loto.review_due',
      targetType: 'loto_procedure',
      targetId: row.id,
      targetReference: row.procedure_number,
      title: (overdue ? 'LOTO review overdue: ' : 'LOTO review due: ') + row.title,
      summary:
        row.procedure_number +
        ' for ' +
        (asset?.asset_number || asset?.name || 'linked equipment') +
        ' has a periodic review ' +
        (overdue
          ? String(daysBetween(row.next_review_date)) + ' day(s) overdue.'
          : 'due by ' + row.next_review_date + '.'),
      locationId: asset?.location_id || null,
      divisionId: asset?.division_id || null,
      data: {
        procedure_number: row.procedure_number,
        title: row.title,
        next_review_date: row.next_review_date,
        overdue,
        asset_id: row.asset_id,
        asset_number: asset?.asset_number || null,
        asset_name: asset?.name || null,
        path: '/loto/' + row.id
      }
    }
  })
}


const evaluateTasksOverdue = async (
  supabase: any,
  organizationId: string,
  config: Record<string, unknown>
): Promise<WatchCandidate[]> => {
  const minimumDays = integerConfig(config, 'days_overdue', 1, 0, 3650)
  const cutoff = new Date(Date.now() - minimumDays * 86_400_000).toISOString()

  const { data, error } = await selectAllPages<any>((from, to) =>
    supabase
      .from('forge_tasks')
      .select('id, task_number, title, status, priority, due_at, corrective_action, location_id, division_id, source_reference')
      .eq('organization_id', organizationId)
      .is('archived_at', null)
      .lt('due_at', cutoff)
      .not('status', 'in', '(completed,canceled)')
      .order('due_at')
      .order('id')
      .range(from, to)
  )

  if (error) throw new Error('Overdue Task watch failed: ' + error.message)

  return (data || []).map((row: any) => ({
    ruleKey: 'tasks.overdue',
    targetType: 'task',
    targetId: row.id,
    targetReference: row.task_number,
    title: (row.corrective_action ? 'Overdue corrective action: ' : 'Overdue Task: ') + row.title,
    summary:
      row.task_number +
      ' is approximately ' +
      String(Math.max(0, Math.floor((Date.now() - new Date(row.due_at).getTime()) / 86_400_000))) +
      ' day(s) overdue and remains ' +
      String(row.status).replaceAll('_', ' ') +
      '.',
    locationId: row.location_id,
    divisionId: row.division_id,
    data: {
      task_number: row.task_number,
      title: row.title,
      status: row.status,
      priority: row.priority,
      due_at: row.due_at,
      corrective_action: row.corrective_action,
      source_reference: row.source_reference,
      path: '/tasks/' + row.id
    }
  }))
}

const locationNames = async (supabase: any, organizationId: string) => {
  const { data } = await supabase.from('locations').select('id, name').eq('organization_id', organizationId)

  return new Map<string, string>((data || []).map((row: any) => [row.id, row.name]))
}

const humanize = (value: string) => value.replaceAll('_', ' ')

const evaluateSeriousIncidents = async (supabase: any, organizationId: string, config: Record<string, unknown>): Promise<WatchCandidate[]> => {
  const lookbackHours = integerConfig(config, 'lookback_hours', 72, 1, 24 * 90)
  const severities = Array.isArray(config.severities) && config.severities.length ? (config.severities as string[]) : ['serious']
  const includeInjuries = config.include_injuries !== false
  const since = new Date(Date.now() - lookbackHours * 3_600_000).toISOString()

  const { data, error } = await selectAllPages<any>((from, to) =>
    supabase
      .from('forge_incidents')
      .select('id, incident_number, summary, severity, incident_type, involves_injury, status, occurred_at, reported_at, location_id, division_id')
      .eq('organization_id', organizationId)
      .neq('status', 'draft')
      .gte('reported_at', since)
      .order('reported_at', { ascending: false })
      .order('id')
      .range(from, to)
  )

  if (error) throw new Error('Serious incident watch failed: ' + error.message)

  return (data || [])
    .filter((row: any) => severities.includes(row.severity) || (includeInjuries && row.involves_injury))
    .map((row: any) => ({
      ruleKey: 'incident.serious_reported',
      targetType: 'incident',
      targetId: row.id,
      targetReference: row.incident_number,
      title: (severities.includes(row.severity) ? 'Serious incident reported: ' : 'Injury incident reported: ') + row.incident_number,
      summary:
        humanize(String(row.severity)) +
        ' ' +
        humanize(String(row.incident_type || 'incident')) +
        (row.involves_injury ? ' involving an injury' : '') +
        ', reported ' +
        String(row.reported_at || row.occurred_at).slice(0, 10) +
        ': ' +
        String(row.summary || '').slice(0, 160),
      locationId: row.location_id,
      divisionId: row.division_id,
      data: {
        incident_number: row.incident_number,
        severity: row.severity,
        incident_type: row.incident_type,
        involves_injury: row.involves_injury,
        status: row.status,
        path: '/incidents/' + row.id
      }
    }))
}

const loadPatternIncidents = async (supabase: any, organizationId: string, days: number) => {
  const since = new Date(Date.now() - days * 86_400_000).toISOString()
  const { data, error } = await selectAllPages<any>((from, to) =>
    supabase
      .from('forge_incidents')
      .select('id, incident_number, incident_type, occurred_at, location_id, division_id')
      .eq('organization_id', organizationId)
      .neq('status', 'draft')
      .gte('occurred_at', since)
      .order('id')
      .range(from, to)
  )

  if (error) throw new Error('Incident pattern watch failed: ' + error.message)

  return (data || []) as PatternIncident[]
}

const evaluateRecurringIncidents = async (supabase: any, organizationId: string, config: Record<string, unknown>): Promise<WatchCandidate[]> => {
  const windowDays = integerConfig(config, 'window_days', 30, 7, 365)
  const minCount = integerConfig(config, 'min_count', 3, 2, 100)
  const [incidents, names] = await Promise.all([loadPatternIncidents(supabase, organizationId, windowDays), locationNames(supabase, organizationId)])

  return detectRecurringIncidents(incidents, { windowDays, minCount }, new Date()).map(cluster => {
    const place = names.get(cluster.locationId) || 'one location'
    const references = cluster.incidents.map(item => item.incident_number)

    return {
      ruleKey: 'incident.recurring_type',
      targetType: 'incident_pattern',
      targetId: cluster.locationId + ':' + cluster.incidentType,
      targetReference: references[references.length - 1] || null,
      title: 'Recurring ' + humanize(cluster.incidentType) + ' incidents at ' + place,
      summary: cluster.incidents.length + ' ' + humanize(cluster.incidentType) + ' incidents at ' + place + ' in ' + windowDays + ' days: ' + references.join(', ') + '.',
      locationId: cluster.locationId,
      divisionId: cluster.divisionId,
      data: {
        incident_type: cluster.incidentType,
        window_days: windowDays,
        incident_ids: cluster.incidents.map(item => item.id),
        incident_numbers: references,
        path: '/incidents'
      }
    }
  })
}

const evaluateIncidentTrends = async (supabase: any, organizationId: string, config: Record<string, unknown>): Promise<WatchCandidate[]> => {
  const windowDays = integerConfig(config, 'window_days', 30, 7, 180)
  const baselineDays = integerConfig(config, 'baseline_days', 90, 14, 730)
  const minCount = integerConfig(config, 'min_count', 3, 1, 100)
  const ratio = Math.min(Math.max(Number(config.ratio) || 1.5, 1.1), 10)
  const [incidents, names] = await Promise.all([
    loadPatternIncidents(supabase, organizationId, windowDays + baselineDays),
    locationNames(supabase, organizationId)
  ])

  return detectIncidentTrends(incidents, { windowDays, baselineDays, minCount, ratio }, new Date()).map(trend => {
    const place = names.get(trend.locationId) || 'one location'

    return {
      ruleKey: 'incident.emerging_trend',
      targetType: 'incident_trend',
      targetId: trend.locationId,
      targetReference: null,
      title: 'Incidents rising at ' + place,
      summary:
        trend.recent.length +
        ' incidents in the last ' +
        windowDays +
        ' days, against about ' +
        trend.baselineRate +
        ' per ' +
        windowDays +
        ' days over the prior ' +
        baselineDays +
        ' days (' +
        trend.ratio +
        'x).',
      locationId: trend.locationId,
      divisionId: trend.divisionId,
      data: {
        window_days: windowDays,
        baseline_days: baselineDays,
        recent_count: trend.recent.length,
        baseline_count: trend.baselineCount,
        ratio: trend.ratio,
        incident_ids: trend.recent.map(item => item.id),
        incident_numbers: trend.recent.map(item => item.incident_number),
        path: '/incidents'
      }
    }
  })
}

const evaluateFailedInspections = async (supabase: any, organizationId: string): Promise<WatchCandidate[]> => {
  const { data, error } = await selectAllPages<any>((from, to) =>
    supabase
      .from('forge_inspections')
      .select('id, inspection_number, template_name_snapshot, status, inspection_date, location_id, division_id')
      .eq('organization_id', organizationId)
      .eq('result', 'fail')
      .not('status', 'in', '(closed,canceled)')
      .order('inspection_date')
      .order('id')
      .range(from, to)
  )

  if (error) throw new Error('Failed inspection watch failed: ' + error.message)

  return (data || []).map((row: any) => ({
    ruleKey: 'inspection.failed',
    targetType: 'inspection',
    targetId: row.id,
    targetReference: row.inspection_number,
    title: 'Failed inspection not closed: ' + row.inspection_number,
    summary:
      (row.template_name_snapshot || 'Inspection') +
      ' on ' +
      (row.inspection_date || 'an unknown date') +
      ' failed and is still ' +
      humanize(String(row.status)) +
      '.',
    locationId: row.location_id,
    divisionId: row.division_id,
    data: {
      inspection_number: row.inspection_number,
      status: row.status,
      inspection_date: row.inspection_date,
      inspection_id: row.id,
      path: '/inspections/' + row.id
    }
  }))
}

const evaluateHighRiskObservations = async (supabase: any, organizationId: string, config: Record<string, unknown>): Promise<WatchCandidate[]> => {
  const bands = Array.isArray(config.bands) && config.bands.length ? (config.bands as string[]) : ['high', 'very_high', 'critical', 'extreme']

  const { data, error } = await selectAllPages<any>((from, to) =>
    supabase
      .from('forge_observations')
      .select('id, observation_number, title, status, initial_risk_band_key, occurred_at, location_id, division_id')
      .eq('organization_id', organizationId)
      .is('archived_at', null)
      .in('initial_risk_band_key', bands)
      .not('status', 'in', '(closed,no_action,draft)')
      .order('occurred_at')
      .order('id')
      .range(from, to)
  )

  if (error) throw new Error('High-risk observation watch failed: ' + error.message)

  return (data || []).map((row: any) => ({
    ruleKey: 'observation.high_risk_open',
    targetType: 'observation',
    targetId: row.id,
    targetReference: row.observation_number,
    title: 'Open high-risk observation: ' + row.title,
    summary: row.observation_number + ' is rated ' + humanize(String(row.initial_risk_band_key)) + ' and is still ' + humanize(String(row.status)) + '.',
    locationId: row.location_id,
    divisionId: row.division_id,
    data: { observation_number: row.observation_number, band: row.initial_risk_band_key, status: row.status, path: '/observations/' + row.id }
  }))
}

const evaluateRiskReviewsOverdue = async (supabase: any, organizationId: string, config: Record<string, unknown>): Promise<WatchCandidate[]> => {
  const minimumDays = integerConfig(config, 'days_overdue', 0, 0, 3650)
  const cutoff = new Date(Date.now() - minimumDays * 86_400_000).toISOString()

  const { data, error } = await selectAllPages<any>((from, to) =>
    supabase
      .from('forge_risks')
      .select('id, risk_number, title, status, next_review_at, residual_band_key, inherent_band_key, location_id, division_id')
      .eq('organization_id', organizationId)
      .is('archived_at', null)
      .not('status', 'in', '(closed,draft)')
      .lt('next_review_at', cutoff)
      .order('next_review_at')
      .order('id')
      .range(from, to)
  )

  if (error) throw new Error('Risk review watch failed: ' + error.message)

  return (data || []).map((row: any) => ({
    ruleKey: 'risk.review_overdue',
    targetType: 'risk',
    targetId: row.id,
    targetReference: row.risk_number,
    title: 'Risk review overdue: ' + row.title,
    summary: row.risk_number + ' was due for review on ' + String(row.next_review_at).slice(0, 10) + ' (' + daysBetween(row.next_review_at) + ' day(s) ago).',
    locationId: row.location_id,
    divisionId: row.division_id,
    data: {
      risk_number: row.risk_number,
      next_review_at: row.next_review_at,
      band: row.residual_band_key || row.inherent_band_key,
      path: '/risk-register/' + row.id
    }
  }))
}

const evaluateTrainingGaps = async (supabase: any, organizationId: string, config: Record<string, unknown>): Promise<WatchCandidate[]> => {
  const minShare = Math.min(Math.max(Number(config.min_share) || 0.2, 0.01), 1)
  const minOverdue = integerConfig(config, 'min_overdue', 3, 1, 1000)

  const [{ data, error }, names] = await Promise.all([
    selectAllPages<any>((from, to) =>
      supabase
        .from('forge_training_assignments')
        .select('id, due_date, status, forge_personnel(location_id, division_id, archived_at)')
        .eq('organization_id', organizationId)
        .not('status', 'in', '(completed,canceled)')
        .order('id')
        .range(from, to)
    ),
    locationNames(supabase, organizationId)
  ])

  if (error) throw new Error('Training gap watch failed: ' + error.message)

  const assignments: PatternAssignment[] = (data || [])
    .filter((row: any) => row.forge_personnel && !row.forge_personnel.archived_at)
    .map((row: any) => ({
      id: row.id,
      due_date: row.due_date,
      location_id: row.forge_personnel.location_id,
      division_id: row.forge_personnel.division_id
    }))

  return detectTrainingGaps(assignments, { minShare, minOverdue }, new Date()).map(gap => {
    const place = names.get(gap.locationId) || 'one location'

    return {
      ruleKey: 'training.location_gap',
      targetType: 'training_gap',
      targetId: gap.locationId,
      targetReference: null,
      title: 'Training gap at ' + place,
      summary:
        gap.overdue.length + ' of ' + gap.total + ' open training assignments at ' + place + ' are overdue (' + Math.round(gap.share * 100) + '%).',
      locationId: gap.locationId,
      divisionId: gap.divisionId,
      data: {
        total: gap.total,
        overdue_count: gap.overdue.length,
        share: gap.share,
        assignment_ids: gap.overdue.map(item => item.id),
        path: '/training'
      }
    }
  })
}

const evaluateElevatedRisk = async (supabase: any, organizationId: string, config: Record<string, unknown>): Promise<WatchCandidate[]> => {
  const bands = Array.isArray(config.bands) && config.bands.length ? (config.bands as string[]) : ['elevated', 'high']

  const [{ data, error }, { data: locations }] = await Promise.all([
    supabase
      .from('forge_ai_risk_assessments')
      .select('id, scope_type, scope_id, scope_name, score, band, model_version, computed_at')
      .eq('organization_id', organizationId)
      .order('computed_at', { ascending: false })
      .limit(1000),
    supabase.from('locations').select('id, division_id').eq('organization_id', organizationId)
  ])

  if (error) throw new Error('Risk indicator watch failed: ' + error.message)

  const divisionOf = new Map<string, string | null>((locations || []).map((row: any) => [row.id, row.division_id]))
  const latest = new Map<string, any>()

  for (const row of data || []) {
    const key = row.scope_type + ':' + row.scope_id

    if (!latest.has(key)) latest.set(key, row)
  }

  return [...latest.values()]
    .filter(row => bands.includes(row.band))
    .map(row => ({
      ruleKey: 'risk.indicator_elevated',
      targetType: 'risk_assessment',
      targetId: row.scope_type + ':' + row.scope_id,
      targetReference: null,
      title: 'Risk indicator ' + row.band + ' at ' + row.scope_name,
      summary: row.scope_name + ' scored ' + row.score + ' (' + row.band + ') on the facility risk indicator, model v' + row.model_version + '.',
      locationId: row.scope_type === 'location' ? row.scope_id : null,
      divisionId: row.scope_type === 'division' ? row.scope_id : divisionOf.get(row.scope_id) || null,
      data: { scope_type: row.scope_type, scope_id: row.scope_id, score: row.score, band: row.band, assessment_id: row.id, path: '/ai/risk' }
    }))
}

const evaluateRule = async (
  supabase: any,
  organizationId: string,
  rule: WatchRule
): Promise<WatchCandidate[]> => {
  const ruleKey = rule.forge_ai_watch_rule_templates.rule_key
  const config = rule.config || {}

  if (ruleKey === 'training.overdue') {
    return evaluateTrainingOverdue(supabase, organizationId, config)
  }
  if (ruleKey === 'inspection.critical_open_finding') {
    return evaluateCriticalInspectionFindings(supabase, organizationId)
  }
  if (ruleKey === 'inspection.overdue_finding') {
    return evaluateOverdueInspectionFindings(supabase, organizationId, config)
  }
  if (ruleKey === 'asset.out_of_service' || ruleKey === 'asset.poor_condition') {
    return evaluateAssetsByState(supabase, organizationId, ruleKey)
  }
  if (ruleKey === 'asset.maintenance_due') {
    return evaluateMaintenanceDue(supabase, organizationId, config)
  }
  if (ruleKey === 'incident.awaiting_review') {
    return evaluateIncidentsAwaitingReview(supabase, organizationId, config)
  }
  if (ruleKey === 'loto.review_due') {
    return evaluateLotoReviewDue(supabase, organizationId, config)
  }
  if (ruleKey === 'tasks.overdue') {
    return evaluateTasksOverdue(supabase, organizationId, config)
  }
  if (ruleKey === 'incident.serious_reported') return evaluateSeriousIncidents(supabase, organizationId, config)
  if (ruleKey === 'incident.recurring_type') return evaluateRecurringIncidents(supabase, organizationId, config)
  if (ruleKey === 'incident.emerging_trend') return evaluateIncidentTrends(supabase, organizationId, config)
  if (ruleKey === 'inspection.failed') return evaluateFailedInspections(supabase, organizationId)
  if (ruleKey === 'observation.high_risk_open') return evaluateHighRiskObservations(supabase, organizationId, config)
  if (ruleKey === 'risk.review_overdue') return evaluateRiskReviewsOverdue(supabase, organizationId, config)
  if (ruleKey === 'training.location_gap') return evaluateTrainingGaps(supabase, organizationId, config)
  if (ruleKey === 'risk.indicator_elevated') return evaluateElevatedRisk(supabase, organizationId, config)

  return []
}

export const runForgeAiWatch = async ({
  organizationId,
  triggerType,
  startedBy = null
}: {
  organizationId: string
  triggerType: 'manual' | 'scheduled' | 'system'
  startedBy?: string | null
}) => {
  const supabase = createServiceRoleClient() as any

  const { data: run, error: runError } = await supabase
    .from('forge_ai_watch_runs')
    .insert({
      organization_id: organizationId,
      trigger_type: triggerType,
      started_by: startedBy,
      status: 'running'
    })
    .select('*')
    .single()

  if (runError || !run) {
    throw new Error(runError?.message || 'Unable to start Forge AI Watch run.')
  }

  try {
    const { data: rules, error: rulesError } = await supabase
      .from('forge_ai_watch_rules')
      .select('*, forge_ai_watch_rule_templates(*)')
      .eq('organization_id', organizationId)
      .eq('enabled', true)

    if (rulesError) throw new Error(rulesError.message)

    let alertsCreated = 0
    let alertsRefreshed = 0
    let alertsResolved = 0

    for (const rule of (rules || []) as WatchRule[]) {
      const template = rule.forge_ai_watch_rule_templates
      if (!template) continue

      const candidates = await evaluateRule(supabase, organizationId, rule)
      const activeDedupeKeys = new Set<string>()
      const now = new Date().toISOString()
      const severity = rule.severity_override || template.severity

      for (const candidate of candidates) {
        const dedupeKey = candidate.ruleKey + ':' + candidate.targetType + ':' + candidate.targetId
        activeDedupeKeys.add(dedupeKey)

        const { data: existing } = await supabase
          .from('forge_ai_watch_alerts')
          .select('id, status')
          .eq('organization_id', organizationId)
          .eq('dedupe_key', dedupeKey)
          .maybeSingle()

        if (!existing) {
          const { error } = await supabase
            .from('forge_ai_watch_alerts')
            .insert({
              organization_id: organizationId,
              watch_rule_id: rule.id,
              rule_key: candidate.ruleKey,
              severity,
              status: 'open',
              target_type: candidate.targetType,
              target_id: candidate.targetId,
              target_reference: candidate.targetReference,
              title: candidate.title,
              summary: candidate.summary,
              location_id: candidate.locationId,
              division_id: candidate.divisionId,
              data: candidate.data,
              dedupe_key: dedupeKey,
              first_detected_at: now,
              last_detected_at: now
            })

          if (error) throw new Error(error.message)
          alertsCreated += 1
        } else {
          const nextStatus = existing.status === 'resolved' ? 'open' : existing.status
          const { error } = await supabase
            .from('forge_ai_watch_alerts')
            .update({
              watch_rule_id: rule.id,
              severity,
              status: nextStatus,
              target_reference: candidate.targetReference,
              title: candidate.title,
              summary: candidate.summary,
              location_id: candidate.locationId,
              division_id: candidate.divisionId,
              data: candidate.data,
              last_detected_at: now,
              resolved_at: nextStatus === 'open' ? null : undefined,
              resolved_by: nextStatus === 'open' ? null : undefined,
              notified_at: existing.status === 'resolved' ? null : undefined,
              updated_at: now
            })
            .eq('id', existing.id)

          if (error) throw new Error(error.message)
          alertsRefreshed += 1
        }
      }

      const { data: existingAlerts, error: existingError } = await selectAllPages<any>((from, to) =>
        supabase
          .from('forge_ai_watch_alerts')
          .select('id, dedupe_key, status')
          .eq('organization_id', organizationId)
          .eq('watch_rule_id', rule.id)
          .in('status', ['open','acknowledged'])
          .order('id')
          .range(from, to)
      )

      if (existingError) throw new Error(existingError.message)

      const stale = (existingAlerts || []).filter(
        (alert: any) => !activeDedupeKeys.has(alert.dedupe_key)
      )

      for (const slice of chunk(stale.map((alert: any) => alert.id as string))) {
        const { error } = await supabase
          .from('forge_ai_watch_alerts')
          .update({
            status: 'resolved',
            resolved_at: now,
            resolved_by: null,
            updated_at: now
          })
          .in('id', slice)

        if (error) throw new Error(error.message)
        alertsResolved += slice.length
      }
    }

    const completedAt = new Date().toISOString()

    await supabase
      .from('forge_ai_watch_runs')
      .update({
        status: 'completed',
        evaluated_rules: (rules || []).length,
        alerts_created: alertsCreated,
        alerts_refreshed: alertsRefreshed,
        alerts_resolved: alertsResolved,
        completed_at: completedAt
      })
      .eq('id', run.id)

    return {
      runId: run.id,
      evaluatedRules: (rules || []).length,
      alertsCreated,
      alertsRefreshed,
      alertsResolved,
      completedAt
    }
  } catch (error) {
    await supabase
      .from('forge_ai_watch_runs')
      .update({
        status: 'failed',
        error_message: error instanceof Error ? error.message : 'Unknown Forge AI Watch error',
        completed_at: new Date().toISOString()
      })
      .eq('id', run.id)

    throw error
  }
}
