'use server'

import { revalidatePath } from 'next/cache'
import { createServiceRoleClient } from '@repo/supabase/server'

import { createCapaForSource } from '@/lib/forgeCapaCreate'
import { tenantPermissionOrNull } from '@/lib/forgeLotoServer'
import { companyWide, covers, rightsAt } from '@/lib/forgeManufacturingAccess'
import { cleanPhotoPaths } from '@/lib/forgeManufacturingPhotos'
import { HAZARD_CATEGORY_LABELS, isUuid, mfgSettingsProblems, STOP_CATEGORY_LABELS } from '@/lib/forgeManufacturingRules'
import type { HazardCategory, MfgSettings, StopCategory } from '@/lib/forgeManufacturingRules'
import { companyAssets, loadHazard, loadLine, loadStartupCheck, loadStop, mfgAudit, mfgRpc, mfgSession } from '@/lib/forgeManufacturingServer'
import type { Line, MfgSession } from '@/lib/forgeManufacturingServer'
import { parseScanAccessMode } from '@/lib/forgeScanRules'

import type { CapaValues, ChangeoverValues, HazardValues, LineValues, ReviewValues, StartupValues, StopValues } from './shared'
import { cleanCapaValues, cleanChangeover, cleanHazard, cleanLine, cleanReview, cleanStartup, cleanStop, friendly, text } from './shared'

/**
 * Port slice 25: line, hazard, startup check, safety stop, changeover, corrective action, QR code and settings actions.
 * Every action finds the signed-in person's rights again and checks them against the line's location, whatever the page
 * showed. Writes go through the database workflow functions, whose errors are plain language and shown as-is.
 */

type Result = { error?: string; message?: string; id?: string; status?: string; result?: string }

const db = () => createServiceRoleClient() as any

const NO_RIGHT = 'You do not have permission to do that here.'
const NOT_FOUND = "That record wasn't found, or you can't change it."

const refresh = () => revalidatePath('/manufacturing', 'layout')

const actor = (who: MfgSession) => ({ p_organization_id: who.organizationId, p_actor_user_id: who.userId })

/** The person and the line (in this company), with what they may do at its location. */
const withLine = async (lineId: string, { allowArchived = false } = {}) => {
  const who = await mfgSession()

  if (!who) return { error: NO_RIGHT }
  const line = await loadLine(who.organizationId, lineId)

  if (!line || (!allowArchived && line.status === 'archived')) return { error: NOT_FOUND }
  const here = rightsAt(who.rights, line.location_id)

  if (!here.view) return { error: NOT_FOUND }

  return { who, line, here }
}

const lineStatusAfter = async (who: MfgSession, lineId: string) => (await loadLine(who.organizationId, lineId))?.status

// ---------------------------------------------------------------------------
// Lines
// ---------------------------------------------------------------------------

/** Add a line (no id) or change one: managers at both the old and the new location; machines from locations they manage. */
export const saveLine = async (lineId: string | null, values: LineValues): Promise<Result> => {
  const who = await mfgSession()

  if (!who) return { error: NO_RIGHT }
  const data = cleanLine(values)

  if (!data.location_id) return { error: 'Choose the location.' }
  if (!covers(who.rights.manage, data.location_id)) return { error: "You can't manage production lines at that location." }
  let before: Line | null = null

  if (lineId) {
    before = await loadLine(who.organizationId, lineId)
    if (!before || before.status === 'archived' || !covers(who.rights.manage, before.location_id)) return { error: NOT_FOUND }
  }

  if (data.machines.length) {
    const assets = new Map((await companyAssets(who.organizationId)).map(asset => [asset.id, asset]))

    for (const machine of data.machines) {
      const asset = assets.get(machine.asset_id)

      if (!asset) return { error: "A machine on the line wasn't found or is retired." }
      if (asset.location_id && !covers(who.rights.manage, asset.location_id)) return { error: `${asset.asset_number} is at a location you don't manage.` }
    }
  }

  const result = await mfgRpc<string>('forge_mfg_line_save', { ...actor(who), p_line_id: lineId, p_data: data })

  if (result.error || !result.data) return { error: friendly(result.error || 'Unable to save the line.') }
  await mfgAudit(who, lineId ? 'mfg_line.updated' : 'mfg_line.created', 'forge_mfg_line', result.data, data, before as unknown as Record<string, unknown> | null)
  refresh()

  return { id: result.data, message: lineId ? 'Line saved.' : 'Line added.' }
}

export const archiveLine = async (lineId: string, note: string): Promise<Result> => {
  const loaded = await withLine(lineId)

  if ('error' in loaded) return { error: loaded.error }
  if (!loaded.here.manage) return { error: NO_RIGHT }
  const clean = text(note, 1000)

  if (!clean) return { error: 'Say why the line is retired.' }
  const result = await mfgRpc('forge_mfg_line_archive', { ...actor(loaded.who), p_line_id: loaded.line.id, p_note: clean })

  if (result.error) return { error: result.error }
  await mfgAudit(loaded.who, 'mfg_line.archived', 'forge_mfg_line', loaded.line.id, { status: 'archived' }, { status: loaded.line.status }, clean)
  refresh()

  return { message: 'Line retired.' }
}

// ---------------------------------------------------------------------------
// Hazards
// ---------------------------------------------------------------------------

/** Add a hazard to a line (no id; line_id in the values) or review one. Managers at the line's location. */
export const saveHazard = async (hazardId: string | null, values: HazardValues): Promise<Result> => {
  const who = await mfgSession()

  if (!who) return { error: NO_RIGHT }
  const data = cleanHazard(values)
  let before: Record<string, unknown> | null = null

  if (hazardId) {
    const hazard = await loadHazard(who.organizationId, hazardId)

    if (!hazard) return { error: NOT_FOUND }
    data.line_id = hazard.line_id
    before = hazard as unknown as Record<string, unknown>
  }

  const loaded = await withLine(data.line_id)

  if ('error' in loaded) return { error: loaded.error }
  if (!loaded.here.manage) return { error: 'Only someone who manages manufacturing safety here can change hazards.' }
  const result = await mfgRpc<string>('forge_mfg_hazard_save', { ...actor(who), p_hazard_id: hazardId, p_data: data })

  if (result.error || !result.data) return { error: friendly(result.error || 'Unable to save the hazard.') }
  await mfgAudit(who, hazardId ? 'mfg_hazard.reviewed' : 'mfg_hazard.created', 'forge_mfg_hazard', result.data, data, before)
  refresh()

  return { id: result.data, message: hazardId ? 'Hazard reviewed.' : 'Hazard added.' }
}

export const closeHazard = async (hazardId: string, note: string): Promise<Result> => {
  const who = await mfgSession()

  if (!who) return { error: NO_RIGHT }
  const hazard = await loadHazard(who.organizationId, hazardId)

  if (!hazard) return { error: NOT_FOUND }
  const loaded = await withLine(hazard.line_id, { allowArchived: true })

  if ('error' in loaded) return { error: loaded.error }
  if (!loaded.here.manage) return { error: NO_RIGHT }
  const clean = text(note, 2000)

  if (!clean) return { error: 'Say why the hazard no longer exists (for example the station was removed).' }
  const result = await mfgRpc('forge_mfg_hazard_close', { ...actor(who), p_hazard_id: hazard.id, p_note: clean })

  if (result.error) return { error: result.error }
  await mfgAudit(who, 'mfg_hazard.closed', 'forge_mfg_hazard', hazard.id, { status: 'closed' }, { status: hazard.status }, clean)
  refresh()

  return { message: 'Hazard closed.' }
}

// ---------------------------------------------------------------------------
// Startup checks, stops and changeovers
// ---------------------------------------------------------------------------

export const recordStartupCheck = async (lineId: string, values: StartupValues): Promise<Result> => {
  const loaded = await withLine(lineId)

  if ('error' in loaded) return { error: loaded.error }
  if (!loaded.here.operate) return { error: 'You do not have permission to do startup checks here.' }
  const data = cleanStartup(values)
  const result = await mfgRpc<string>('forge_mfg_startup_check', { ...actor(loaded.who), p_line_id: loaded.line.id, p_data: data })

  if (result.error || !result.data) return { error: friendly(result.error || 'Unable to record the startup check.') }
  const check = await loadStartupCheck(loaded.who.organizationId, result.data)

  await mfgAudit(loaded.who, 'mfg_startup.checked', 'forge_mfg_startup_check', result.data, { line_id: loaded.line.id, shift: data.shift, crew: data.crew.length, result: check?.result })
  refresh()

  return {
    id: result.data,
    result: check?.result,
    message:
      check?.result === 'hold'
        ? 'Line held: fix the failed items and record a new startup check before it runs.'
        : check?.result === 'conditional'
          ? 'Started with problems. Fix them during the shift.'
          : 'All clear. The line can start.'
  }
}

export const reportStop = async (lineId: string, values: StopValues): Promise<Result> => {
  const loaded = await withLine(lineId)

  if ('error' in loaded) return { error: loaded.error }
  if (!loaded.here.report) return { error: 'You do not have permission to report safety stops here.' }
  const photos = cleanPhotoPaths(loaded.who.organizationId, loaded.line.id, values?.photo_paths)

  if (!photos) return { error: 'A photo does not belong to this line. Upload it again.' }
  const data = { ...cleanStop(values), stopped_by_name: '' }
  const result = await mfgRpc<string>('forge_mfg_report_stop', { ...actor(loaded.who), p_line_id: loaded.line.id, p_via: 'app', p_data: data })

  if (result.error || !result.data) return { error: friendly(result.error || 'Unable to report the stop.') }
  for (const path of photos) await mfgRpc('forge_mfg_add_stop_photo', { ...actor(loaded.who), p_stop_id: result.data, p_path: path })
  const status = await lineStatusAfter(loaded.who, loaded.line.id)

  await mfgAudit(loaded.who, 'mfg_stop.reported', 'forge_mfg_safety_stop', result.data, { line_id: loaded.line.id, ...data, photos: photos.length })
  refresh()

  return { id: result.data, status, message: status === 'safety_hold' ? 'Safety stop reported. The line is on safety hold until a manager releases it.' : 'Safety stop reported.' }
}

/** The stop and its line, with what the person may do at the line's location. */
const withStop = async (stopId: string) => {
  const who = await mfgSession()

  if (!who) return { error: NO_RIGHT }
  const stop = await loadStop(who.organizationId, stopId)

  if (!stop) return { error: NOT_FOUND }
  const line = await loadLine(who.organizationId, stop.line_id)

  if (!line) return { error: NOT_FOUND }
  const here = rightsAt(who.rights, line.location_id)

  if (!here.view) return { error: NOT_FOUND }

  return { who, stop, line, here }
}

/** Resume after a stop: operators for a stop that doesn't hold the line, managers for one that does. */
export const resumeStop = async (stopId: string, note: string): Promise<Result> => {
  const loaded = await withStop(stopId)

  if ('error' in loaded) return { error: loaded.error }
  const { who, stop, here } = loaded

  if (stop.holds_line && !here.manage) return { error: 'This stop holds the line: a manager must release it.' }
  if (!here.operate) return { error: NO_RIGHT }
  const clean = text(note, 2000)
  const result = await mfgRpc('forge_mfg_resume_stop', { ...actor(who), p_stop_id: stop.id, p_note: clean, p_is_manager: here.manage })

  if (result.error) return { error: result.error }
  const status = await lineStatusAfter(who, stop.line_id)

  await mfgAudit(who, 'mfg_stop.resumed', 'forge_mfg_safety_stop', stop.id, { status: 'resumed', line_status: status }, { status: stop.status }, clean)
  refresh()

  return { status, message: status === 'safety_hold' ? 'Stop resumed, but the line is still on safety hold.' : 'Line resumed. Review the stop next.' }
}

export const reviewStop = async (stopId: string, values: ReviewValues): Promise<Result> => {
  const loaded = await withStop(stopId)

  if ('error' in loaded) return { error: loaded.error }
  if (!loaded.here.manage) return { error: 'Only someone who manages manufacturing safety here can review stops.' }
  const data = cleanReview(values)
  const result = await mfgRpc('forge_mfg_review_stop', { ...actor(loaded.who), p_stop_id: loaded.stop.id, p_data: data })

  if (result.error) return { error: result.error }
  await mfgAudit(loaded.who, 'mfg_stop.reviewed', 'forge_mfg_safety_stop', loaded.stop.id, { status: 'reviewed', ...data }, { status: loaded.stop.status })
  refresh()

  return { message: 'Stop reviewed.' }
}

export const linkStopIncident = async (stopId: string, incidentId: string): Promise<Result> => {
  const loaded = await withStop(stopId)

  if ('error' in loaded) return { error: loaded.error }
  if (!loaded.here.manage) return { error: NO_RIGHT }
  if (!isUuid(incidentId)) return { error: 'Choose the incident.' }
  if (loaded.stop.incident_id) return { error: 'An incident is already linked.' }
  const result = await mfgRpc('forge_mfg_link_incident', { ...actor(loaded.who), p_stop_id: loaded.stop.id, p_incident_id: incidentId })

  if (result.error) return { error: result.error }
  await mfgAudit(loaded.who, 'mfg_stop.incident_linked', 'forge_mfg_safety_stop', loaded.stop.id, { incident_id: incidentId })
  refresh()

  return { message: 'Incident linked.' }
}

/** Attach photos already uploaded to the line's folder (anyone who may report stops there). */
export const addStopPhotos = async (stopId: string, paths: string[]): Promise<Result> => {
  const loaded = await withStop(stopId)

  if ('error' in loaded) return { error: loaded.error }
  if (!loaded.here.report) return { error: NO_RIGHT }
  const photos = cleanPhotoPaths(loaded.who.organizationId, loaded.line.id, paths)

  if (!photos || !photos.length) return { error: 'A photo does not belong to this line. Upload it again.' }

  for (const path of photos) {
    const result = await mfgRpc('forge_mfg_add_stop_photo', { ...actor(loaded.who), p_stop_id: loaded.stop.id, p_path: path })

    if (result.error) return { error: result.error }
  }

  await mfgAudit(loaded.who, 'mfg_stop.photos_added', 'forge_mfg_safety_stop', loaded.stop.id, { photos: photos.length })
  refresh()

  return { message: photos.length === 1 ? 'Photo added.' : `${photos.length} photos added.` }
}

export const recordChangeover = async (lineId: string, values: ChangeoverValues): Promise<Result> => {
  const loaded = await withLine(lineId)

  if ('error' in loaded) return { error: loaded.error }
  if (!loaded.here.operate) return { error: 'You do not have permission to record changeovers here.' }
  const data = cleanChangeover(values)
  const result = await mfgRpc<string>('forge_mfg_changeover', { ...actor(loaded.who), p_line_id: loaded.line.id, p_data: data })

  if (result.error || !result.data) return { error: friendly(result.error || 'Unable to record the changeover.') }
  await mfgAudit(loaded.who, 'mfg_changeover.recorded', 'forge_mfg_changeover', result.data, { line_id: loaded.line.id, ...data })
  refresh()

  return { id: result.data, message: 'Changeover recorded.' }
}

// ---------------------------------------------------------------------------
// Corrective actions (stops, hazards, failed startup checks)
// ---------------------------------------------------------------------------

export type CapaKind = 'safety_stop' | 'hazard' | 'startup_check'

const SOURCE_TYPES: Record<CapaKind, string> = { safety_stop: 'mfg_safety_stop', hazard: 'mfg_hazard', startup_check: 'mfg_startup_check' }

/** Open a corrective action for a stop, an open hazard or a startup check that wasn't all clear (once) and link it. */
export const openMfgCapa = async (kind: CapaKind, subjectId: string, values: CapaValues): Promise<Result> => {
  const who = await mfgSession()

  if (!who) return { error: NO_RIGHT }
  if (!(kind in SOURCE_TYPES)) return { error: 'Unknown record.' }

  const subject =
    kind === 'safety_stop'
      ? await loadStop(who.organizationId, subjectId).then(stop =>
          stop
            ? {
                lineId: stop.line_id,
                capaId: stop.capa_id,
                reference: stop.stop_number,
                anchor: `stop-${stop.id}`,
                ok: null as string | null,
                about: `Safety stop ${stop.stop_number} (${STOP_CATEGORY_LABELS[stop.category as StopCategory] || stop.category}): ${stop.description.slice(0, 500)}`
              }
            : null
        )
      : kind === 'hazard'
        ? await loadHazard(who.organizationId, subjectId).then(hazard =>
            hazard
              ? {
                  lineId: hazard.line_id,
                  capaId: hazard.capa_id,
                  reference: hazard.hazard_number,
                  anchor: `hazard-${hazard.id}`,
                  ok: hazard.status === 'closed' ? 'A closed hazard needs no corrective action.' : null,
                  about: `Hazard ${hazard.hazard_number} (${HAZARD_CATEGORY_LABELS[hazard.category as HazardCategory] || hazard.category}${hazard.station ? ', ' + hazard.station : ''}): ${hazard.description.slice(0, 500)}`
                }
              : null
          )
        : await loadStartupCheck(who.organizationId, subjectId).then(check =>
            check
              ? {
                  lineId: check.line_id,
                  capaId: check.capa_id,
                  reference: check.check_number,
                  anchor: `check-${check.id}`,
                  ok: check.result === 'pass' ? 'An all-clear startup check needs no corrective action.' : null,
                  about: `Startup check ${check.check_number} (shift ${check.shift}, ${check.check_date}): ${check.problems.join(' ')}`.slice(0, 1500)
                }
              : null
          )

  if (!subject) return { error: NOT_FOUND }
  const loaded = await withLine(subject.lineId, { allowArchived: true })

  if ('error' in loaded) return { error: loaded.error }
  if (!loaded.here.manage) return { error: NO_RIGHT }
  if (subject.ok) return { error: subject.ok }
  if (subject.capaId) return { error: 'This record already has a corrective action.' }
  const clean = await cleanCapaValues(who.organizationId, values)

  if ('error' in clean) return { error: clean.error }
  const { line } = loaded

  const created = await createCapaForSource({
    organizationId: who.organizationId,
    actorUserId: who.userId,
    source: { type: SOURCE_TYPES[kind], id: subjectId, reference: subject.reference, linkResourceType: 'mfg_line', linkResourceId: line.id },
    values: {
      title: clean.title,
      description: ((clean.description ? clean.description + '\n\n' : '') + `From line ${line.line_number} ${line.name}. ${subject.about}`).slice(0, 4000),
      action_type: 'corrective',
      severity: clean.severity,
      location_id: line.location_id,
      division_id: null,
      due_at: new Date(clean.dueOn + 'T12:00:00Z').toISOString(),
      assigned_personnel_id: clean.owner
    },
    createdMessage: `Corrective Action created from ${subject.reference} on line ${line.line_number}`
  })

  if ('error' in created) return { error: 'Unable to open the corrective action: ' + created.error }
  const linked = await mfgRpc('forge_mfg_link_capa', { ...actor(who), p_kind: kind, p_subject_id: subjectId, p_capa_id: created.id })

  if (linked.error) return { error: linked.error }
  await mfgAudit(who, `mfg_${kind}.capa_opened`, 'forge_mfg_' + kind, subjectId, { capa_id: created.id })
  refresh()

  return { id: created.id, message: `Corrective Action ${created.actionNumber} opened.` }
}

// ---------------------------------------------------------------------------
// QR codes on lines
// ---------------------------------------------------------------------------

/**
 * Make a QR sticker for a line: manufacturing.manage at its location and permission to create QR codes. It always opens
 * the scan menu; the access mode says whether people without a login may identify by employee number (or, on a
 * public-report QR, report a safety stop with just their name).
 */
export const createMfgQr = async (lineId: string, accessMode: string): Promise<Result> => {
  const loaded = await withLine(lineId)

  if ('error' in loaded) return { error: loaded.error }
  if (!loaded.here.manage) return { error: NO_RIGHT }
  if (!(await tenantPermissionOrNull('qr_management.create'))) return { error: 'You do not have permission to create QR codes.' }
  const { who, line } = loaded
  const mode = parseScanAccessMode(accessMode)
  const supabase = db()
  const { data: qrNumber, error: numberError } = await supabase.rpc('next_forge_qr_number', { p_organization_id: who.organizationId })

  if (numberError || !qrNumber) return { error: 'Unable to number the QR code.' }

  const { data: qr, error } = await supabase
    .from('forge_qr_codes')
    .insert({
      organization_id: who.organizationId,
      qr_number: qrNumber,
      name: `Line ${line.line_number} ${line.name}`.slice(0, 200),
      status: 'active',
      target_type: 'mfg_line',
      target_id: line.id,
      default_action: 'scan_menu',
      access_mode: mode,
      action_config: { reportIssue: false, markOutOfService: false, returnToService: false, history: false, lotoView: false },
      created_by: who.userId,
      updated_by: who.userId
    })
    .select('id, qr_number')
    .single()

  if (error || !qr) return { error: 'Unable to create the QR code: ' + (error?.message || 'no row') }
  await supabase
    .from('forge_creator_audit_log')
    .insert({ actor_user_id: who.userId, organization_id: who.organizationId, action: 'qr.created', entity_type: 'managed_qr_code', entity_id: qr.id, before_value: null, after_value: { target_type: 'mfg_line', target_id: line.id, access_mode: mode } })
  refresh()
  revalidatePath('/qr')

  return { id: qr.id, message: `QR code ${qr.qr_number} created.` }
}

// ---------------------------------------------------------------------------
// Settings and the walkthrough template (company-wide manufacturing.manage)
// ---------------------------------------------------------------------------

export const saveMfgSettings = async (values: Record<string, unknown>): Promise<Result> => {
  const who = await mfgSession()

  if (!who || !companyWide(who.rights.manage)) return { error: 'Only someone who manages manufacturing safety for the whole company can change these settings.' }

  const row: MfgSettings = {
    require_startup_check: values.require_startup_check === true,
    block_untrained_crew: values.block_untrained_crew === true,
    hazard_review_months: Number(values.hazard_review_months),
    stop_review_days: Number(values.stop_review_days),
    reminder_days: Number(values.reminder_days)
  }

  const problems = mfgSettingsProblems(row)

  if (problems.length) return { error: problems[0] }
  const { data: before } = await db().from('forge_mfg_settings').select('*').eq('organization_id', who.organizationId).maybeSingle()
  const result = await mfgRpc('forge_mfg_save_settings', { ...actor(who), p_data: row })

  if (result.error) return { error: friendly(result.error) }
  await mfgAudit(who, 'mfg_settings.updated', 'forge_mfg_settings', who.organizationId, row, before || null)
  refresh()

  return { message: 'Settings saved.' }
}

export const seedMfgTemplate = async (): Promise<Result> => {
  const who = await mfgSession()

  if (!who || !companyWide(who.rights.manage)) return { error: 'Only someone who manages manufacturing safety for the whole company can add the template.' }
  const result = await mfgRpc<number>('forge_mfg_ensure_templates', actor(who))

  if (result.error) return { error: result.error }
  if (result.data) await mfgAudit(who, 'mfg_template.seeded', 'forge_inspection_template', who.organizationId, { template_key: 'mfg_production_line' })
  refresh()
  revalidatePath('/inspections/templates')

  return { message: result.data ? 'Production line walkthrough added to Inspections.' : 'The walkthrough template is already in Inspections.' }
}
