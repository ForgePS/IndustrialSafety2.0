'use server'

import { revalidatePath } from 'next/cache'

import { writeForgeAudit } from '@/lib/forgeAudit'
import { importSession, runProblem } from '@/lib/forgeImportAccess'
import type { ImportType } from '@/lib/forgeImportRules'
import { cleanValueMaps, fieldsFor, importSettingsProblems, IMPORT_TYPES } from '@/lib/forgeImportRules'
import {
  activeLocations,
  archiveImportProfile,
  cleanOptions,
  importRpc,
  loadImportJob,
  retryFailedRows,
  rollbackImportBatch,
  runImportBatch,
  saveImportProfile,
  saveImportSettings,
  setImportBackground,
  stageImport,
  takeOverImport,
  transitionImport
} from '@/lib/forgeImportServer'

/**
 * Port slice 23: Import Center actions. Each finds the signed-in person's rights again: imports.run plus the
 * company-wide permission for the records the import writes (validate, submit, run, retry, cancel), imports.approve
 * (approve, send back) and imports.manage (rollback, settings, removing saved mappings, slice 23c: releasing a file whose
 * malware scan couldn't finish). The database keeps the state machine and refuses what isn't allowed; its messages are
 * shown as-is. Slice 23c: a running import or rollback can be left to the scheduled worker (background); while it is,
 * the browser doesn't run batches.
 */

type Result = { error?: string; message?: string; id?: string; done?: boolean; left?: number; applied?: number; status?: string }

const NO_RIGHT = 'You do not have permission to do that.'
const NOT_FOUND = "That import wasn't found."

const refresh = (jobId?: string) => {
  revalidatePath('/imports')
  if (jobId) revalidatePath(`/imports/${jobId}`)
}

const IN_BACKGROUND = 'This import is running in the background. Take it back to run it here.'

const text = (value: unknown, max: number) => (typeof value === 'string' && value.trim() ? value.trim().slice(0, max) : null)

const jobFor = async (jobId: string) => {
  const who = await importSession()

  if (!who) return { error: NO_RIGHT }
  const job = await loadImportJob(who.organizationId, jobId)

  if (!job) return { error: NOT_FOUND }

  return { who, job }
}

/** Keep only headers of the file mapped to fields of the type. */
const cleanMapping = (type: ImportType, headers: string[], mapping: Record<string, unknown>) => {
  const keys = new Set(fieldsFor(type).map(field => field.key))

  return Object.fromEntries(headers.map(header => [header, typeof mapping?.[header] === 'string' && keys.has(mapping[header] as string) ? (mapping[header] as string) : null]))
}

/** Check the file with a mapping and options, and stage the preview. */
export const validateImport = async (jobId: string, mapping: Record<string, unknown>, options: Record<string, unknown>): Promise<Result> => {
  const found = await jobFor(jobId)

  if ('error' in found) return { error: found.error }
  const { who, job } = found
  const locations = (await activeLocations(who.organizationId)).map(location => location.id)
  const clean = cleanOptions(job.import_type, options, locations)
  const problem = runProblem(who.rights, job.import_type, clean.duplicate_mode)

  if (problem) return { error: problem }

  try {
    const staged = await stageImport(who, job, cleanMapping(job.import_type, job.headers, mapping), clean)

    if (staged.error) return { error: staged.error }
  } catch (error) {
    return { error: error instanceof Error ? error.message : 'The file could not be checked.' }
  }

  refresh(job.id)

  return { message: 'File checked.' }
}

/** Save the mapping (and options) as a named profile for this import type. */
export const saveImportMapping = async (type: string, name: string, mapping: Record<string, unknown>, options: Record<string, unknown>): Promise<Result> => {
  const who = await importSession()

  if (!who || !(who.rights.run || who.rights.manage)) return { error: NO_RIGHT }
  if (!(IMPORT_TYPES as readonly string[]).includes(type)) return { error: 'Choose what to import.' }
  const label = text(name, 120)

  if (!label) return { error: 'Name the mapping.' }
  const keys = new Set(fieldsFor(type as ImportType).map(field => field.key))
  const clean = Object.fromEntries(Object.entries(mapping || {}).map(([header, key]) => [header.slice(0, 300), typeof key === 'string' && keys.has(key) ? key : null]))

  const saved = await saveImportProfile(who.organizationId, who.userId, {
    type: type as ImportType,
    name: label,
    mapping: clean,
    options: {
      duplicate_mode: options?.duplicate_mode === 'update' ? 'update' : 'skip',
      ...(type !== 'vehicles' && Object.keys(cleanValueMaps(options?.value_maps)).length ? { value_maps: cleanValueMaps(options?.value_maps) } : {})
    }
  })

  if (saved.error) return { error: saved.error }
  refresh()

  return { id: saved.id, message: saved.updated ? 'Mapping updated.' : 'Mapping saved.' }
}

export const removeImportMapping = async (profileId: string): Promise<Result> => {
  const who = await importSession()

  if (!who || !who.rights.manage) return { error: NO_RIGHT }
  const done = await archiveImportProfile(who.organizationId, who.userId, profileId)

  if (done.error) return { error: done.error }
  refresh()

  return { message: 'Mapping removed.' }
}

/** submit (for approval), approve, reject (send back with a note) or cancel. */
export const moveImport = async (jobId: string, action: string, note?: string): Promise<Result> => {
  const found = await jobFor(jobId)

  if ('error' in found) return { error: found.error }
  const { who, job } = found

  if (action === 'approve' || action === 'reject') {
    if (!who.rights.approve) return { error: NO_RIGHT }
  } else if (action === 'submit' || action === 'cancel') {
    const problem = runProblem(who.rights, job.import_type)

    if (problem) return { error: problem }
  } else return { error: 'Unknown action.' }

  const moved = await transitionImport(who, job.id, action, text(note, 2000))

  if (moved.error) return { error: moved.error }
  await writeForgeAudit({ actorUserId: who.userId, organizationId: who.organizationId, action: `import.${action}`, entityType: 'import_job', entityId: job.id, afterValue: { status: moved.data, note: text(note, 2000) } }).catch(
    () => {}
  )
  refresh(job.id)

  return {
    status: moved.data as string,
    message: action === 'submit' ? 'Sent for approval.' : action === 'approve' ? 'Import approved.' : action === 'reject' ? 'Import sent back.' : 'Import canceled.'
  }
}

/** Apply the next batch of rows (starting the run if needed). The page calls again until done. */
export const runImportStep = async (jobId: string): Promise<Result> => {
  const found = await jobFor(jobId)

  if ('error' in found) return { error: found.error }
  const { who, job } = found
  const problem = runProblem(who.rights, job.import_type, job.options?.duplicate_mode)

  if (problem) return { error: problem }
  if (job.run_in_background) return { error: IN_BACKGROUND }

  try {
    const result = await runImportBatch(who, job)

    if (result.error) return { error: result.error }
    if (result.done) refresh(job.id)

    return { done: result.done, left: result.left, applied: result.applied, status: result.status }
  } catch (error) {
    return { error: error instanceof Error ? error.message : 'The import stopped. Run it again to continue.' }
  }
}

export const retryImportRows = async (jobId: string, rowIds?: string[]): Promise<Result> => {
  const found = await jobFor(jobId)

  if ('error' in found) return { error: found.error }
  const { who, job } = found
  const problem = runProblem(who.rights, job.import_type, job.options?.duplicate_mode)

  if (problem) return { error: problem }
  const done = await retryFailedRows(who, job, Array.isArray(rowIds) ? rowIds.filter(id => typeof id === 'string') : undefined)

  if (done.error) return { error: done.error }
  refresh(job.id)

  return { message: `${done.queued} ${done.queued === 1 ? 'row' : 'rows'} queued again.${done.note ? ' ' + done.note : ''}` }
}

const mayRollBack = (who: NonNullable<Awaited<ReturnType<typeof importSession>>>, type: ImportType) => (!who.rights.manage ? NO_RIGHT : who.rights.create[type] ? null : runProblem(who.rights, type))

export const beginImportRollback = async (jobId: string, reason: string): Promise<Result> => {
  const found = await jobFor(jobId)

  if ('error' in found) return { error: found.error }
  const { who, job } = found
  const problem = mayRollBack(who, job.import_type)

  if (problem) return { error: problem }
  const begun = await importRpc('forge_import_begin_rollback', { p_organization_id: who.organizationId, p_actor_user_id: who.userId, p_job_id: job.id, p_reason: text(reason, 2000) })

  if (begun.error) return { error: begun.error }
  refresh(job.id)

  return { message: 'Rollback started.' }
}

export const rollbackImportStep = async (jobId: string): Promise<Result> => {
  const found = await jobFor(jobId)

  if ('error' in found) return { error: found.error }
  const { who, job } = found
  const problem = mayRollBack(who, job.import_type)

  if (problem) return { error: problem }
  if (job.run_in_background) return { error: IN_BACKGROUND }

  try {
    const result = await rollbackImportBatch(who, job)

    if (result.error) return { error: result.error }
    if (result.done) refresh(job.id)

    return { done: result.done, left: result.left, status: result.status }
  } catch (error) {
    return { error: error instanceof Error ? error.message : 'The rollback stopped. Continue it to finish.' }
  }
}

/** Port slice 23c: release a file whose malware scan couldn't finish (imports.manage, not the uploader, with a note). */
export const reviewImportScan = async (jobId: string, note: string): Promise<Result> => {
  const found = await jobFor(jobId)

  if ('error' in found) return { error: found.error }
  const { who, job } = found

  if (!who.rights.manage) return { error: NO_RIGHT }
  const reason = text(note, 2000)

  if (!reason) return { error: 'Say why the file is safe to import.' }
  const done = await importRpc('forge_import_scan_override', { p_organization_id: who.organizationId, p_actor_user_id: who.userId, p_job_id: job.id, p_note: reason })

  if (done.error) return { error: done.error }
  await writeForgeAudit({
    actorUserId: who.userId,
    organizationId: who.organizationId,
    action: 'import.scan_override',
    entityType: 'import_job',
    entityId: job.id,
    beforeValue: { scan_verdict: job.scan_verdict, scan_engine: job.scan_engine, scan_detail: job.scan_detail },
    afterValue: { scan_verdict: 'overridden' },
    reason
  }).catch(() => {})
  refresh(job.id)

  return { message: 'File released for import.' }
}

/** Who may hand this job to the background worker (or take it back): the run's or the rollback's own rights. */
const backgroundProblem = (who: NonNullable<Awaited<ReturnType<typeof importSession>>>, job: { import_type: ImportType; status: string; options?: { duplicate_mode?: string } }) =>
  job.status === 'rolling_back' ? mayRollBack(who, job.import_type) : runProblem(who.rights, job.import_type, job.options?.duplicate_mode)

/** Port slice 23c: leave a running import (or rollback) to the scheduled worker, or take it back. */
export const setImportBackgroundRun = async (jobId: string, on: boolean): Promise<Result> => {
  const found = await jobFor(jobId)

  if ('error' in found) return { error: found.error }
  const { who, job } = found
  const problem = backgroundProblem(who, job)

  if (problem) return { error: problem }
  const done = await setImportBackground(who, job.id, Boolean(on))

  if (done.error) return { error: done.error }
  refresh(job.id)

  return { message: on ? 'It runs in the background now; you can leave this page.' : 'Taken back: continue it here.' }
}

/** Port slice 23c: start a ready import and leave it to the scheduled worker straight away. */
export const startImportInBackground = async (jobId: string): Promise<Result> => {
  const found = await jobFor(jobId)

  if ('error' in found) return { error: found.error }
  const { who, job } = found
  const problem = runProblem(who.rights, job.import_type, job.options?.duplicate_mode)

  if (problem) return { error: problem }
  if (job.status === 'validated' || job.status === 'approved') {
    const started = await transitionImport(who, job.id, 'start')

    if (started.error) return { error: started.error }
  } else if (job.status !== 'running') return { error: 'This import is not ready to run.' }
  const done = await setImportBackground(who, job.id, true)

  if (done.error) return { error: done.error }
  refresh(job.id)

  return { message: 'Started in the background; you can leave this page.' }
}

/**
 * Port slice 23e: take over a running import or rollback whose person can no longer continue it (left the company or
 * lost the rights). The new person needs the same rights; a note is required and goes to the journal and the audit log.
 */
export const takeOverImportRun = async (jobId: string, note: string): Promise<Result> => {
  const found = await jobFor(jobId)

  if ('error' in found) return { error: found.error }
  const { who, job } = found
  const text = String(note || '').trim()

  if (text.length < 3) return { error: 'Say why you are taking over the run.' }
  const done = await takeOverImport(who, job, text.slice(0, 1000))

  if (done.error) return { error: done.error }
  refresh(job.id)

  return { message: job.run_in_background ? 'Taken over: the scheduled worker continues it as you.' : 'Taken over: continue it here or leave it to the background.', status: done.status }
}

export const saveImportSettingsForm = async (values: Record<string, unknown>): Promise<Result> => {
  const who = await importSession()

  if (!who || !who.rights.manage) return { error: NO_RIGHT }
  const settings = { approval_row_threshold: Number(values?.approval_row_threshold), rollback_days: Number(values?.rollback_days), max_rows: Number(values?.max_rows), default_personnel_email: text(values?.default_personnel_email, 300)?.toLowerCase() ?? null }
  const problems = importSettingsProblems(settings)

  if (problems.length) return { error: problems[0] }
  const saved = await saveImportSettings(who.organizationId, who.userId, settings)

  if (saved.error) return { error: saved.error }
  await writeForgeAudit({ actorUserId: who.userId, organizationId: who.organizationId, action: 'import.settings_updated', entityType: 'import_settings', entityId: who.organizationId, afterValue: settings }).catch(() => {})
  refresh()

  return { message: 'Settings saved.' }
}
