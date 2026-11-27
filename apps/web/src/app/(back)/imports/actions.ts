'use server'

import { revalidatePath } from 'next/cache'

import { writeForgeAudit } from '@/lib/forgeAudit'
import { importSession, runProblem } from '@/lib/forgeImportAccess'
import type { ImportType } from '@/lib/forgeImportRules'
import { fieldsFor, importSettingsProblems, IMPORT_TYPES } from '@/lib/forgeImportRules'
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
  stageImport,
  transitionImport
} from '@/lib/forgeImportServer'

/**
 * Port slice 23: Import Center actions. Each finds the signed-in person's rights again: imports.run plus the
 * company-wide permission for the records the import writes (validate, submit, run, retry, cancel), imports.approve
 * (approve, send back) and imports.manage (rollback, settings, removing saved mappings). The database keeps the state
 * machine and refuses what isn't allowed; its messages are shown as-is.
 */

type Result = { error?: string; message?: string; id?: string; done?: boolean; left?: number; applied?: number; status?: string }

const NO_RIGHT = 'You do not have permission to do that.'
const NOT_FOUND = "That import wasn't found."

const refresh = (jobId?: string) => {
  revalidatePath('/imports')
  if (jobId) revalidatePath(`/imports/${jobId}`)
}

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
    options: { duplicate_mode: options?.duplicate_mode === 'update' ? 'update' : 'skip' }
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

  try {
    const result = await rollbackImportBatch(who, job)

    if (result.error) return { error: result.error }
    if (result.done) refresh(job.id)

    return { done: result.done, left: result.left, status: result.status }
  } catch (error) {
    return { error: error instanceof Error ? error.message : 'The rollback stopped. Continue it to finish.' }
  }
}

export const saveImportSettingsForm = async (values: Record<string, unknown>): Promise<Result> => {
  const who = await importSession()

  if (!who || !who.rights.manage) return { error: NO_RIGHT }
  const settings = { approval_row_threshold: Number(values?.approval_row_threshold), rollback_days: Number(values?.rollback_days), max_rows: Number(values?.max_rows) }
  const problems = importSettingsProblems(settings)

  if (problems.length) return { error: problems[0] }
  const saved = await saveImportSettings(who.organizationId, who.userId, settings)

  if (saved.error) return { error: saved.error }
  await writeForgeAudit({ actorUserId: who.userId, organizationId: who.organizationId, action: 'import.settings_updated', entityType: 'import_settings', entityId: who.organizationId, afterValue: settings }).catch(() => {})
  refresh()

  return { message: 'Settings saved.' }
}
