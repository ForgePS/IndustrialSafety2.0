import { createHash, randomUUID } from 'crypto'

import { createServiceRoleClient } from '@repo/supabase/server'

import { writeForgeAudit } from '@/lib/forgeAudit'
import type { EffectivePermission } from '@/lib/forgeEffectiveAccess'
import { getEffectiveTenantAccess } from '@/lib/forgeEffectiveAccess'
import { fetchAllRows, inChunks } from '@/lib/forgeFetchAll'
import type { AdapterContext, ImportOptions, StagedRow, ValueSurvey } from '@/lib/forgeImportAdapters'
import { IMPORT_ADAPTERS, personalDataProblem, personnelChanges, surveyImportValues, targetTable } from '@/lib/forgeImportAdapters'
import { importRights, runProblem } from '@/lib/forgeImportAccess'
import type { DuplicateMode, ImportSettings, ImportStatus, ImportType } from '@/lib/forgeImportRules'
import { cleanValueMaps, DEFAULT_IMPORT_SETTINGS, DEFAULT_LOCATION_TYPES, IMPORT_TYPE_PERMISSION, IMPORT_TYPES, inFileDuplicates, mapImportRow, mappingProblems, parseCsv, plannedOperation, uniqueHeaders } from '@/lib/forgeImportRules'
import type { ImportFileFormat, ScanResult } from '@/lib/forgeImportScan'
import { detectImportFormat, scanImportFile } from '@/lib/forgeImportScan'
import { readXlsx, XlsxError } from '@/lib/forgeXlsx'
import type { StorageBucket } from '@/lib/platform/storage'
import { storage } from '@/lib/platform/storage'

/**
 * Port slice 23: Import Center server side. Jobs, rows and the journal change only through the database workflow
 * functions (rpc forge_import_*), which keep the state machine and refuse a second result for a row; this file reads
 * them, keeps the uploaded file in the private 'forge-imports' bucket (<org>/<uuid>.csv or .xlsx) and runs the adapters
 * (src/lib/forgeImportAdapters.ts) a batch at a time. Callers check permissions first.
 *
 * Slice 23c: CSV or Excel (.xlsx, one sheet, read by src/lib/forgeXlsx.ts) and a malware scan of every file before it
 * is stored (src/lib/forgeImportScan.ts). An infected or suspicious file is never stored: its job is created
 * 'quarantined' as evidence. A job can be left to the scheduled worker (/api/imports/cron), which runs its batches
 * as the person who started it (runBackgroundImports).
 */

const db = () => createServiceRoleClient() as any

export const IMPORT_BUCKET = 'forge-imports'
const BUCKET = IMPORT_BUCKET as unknown as StorageBucket

export const IMPORT_MAX_BYTES = 10 * 1024 * 1024

/** Rows applied (or rolled back) per server call, so a long run reports progress and resumes where it stopped. */
export const IMPORT_BATCH_SIZE = 50

export const JOB_COLUMNS =
  'id, organization_id, job_number, import_type, status, file_name, storage_path, file_sha256, file_bytes, headers, mapping, options, profile_id, total_rows, valid_rows, invalid_rows, duplicate_rows, to_create, to_update, to_skip, created_count, updated_count, skipped_count, failed_count, rolled_back_count, rollback_refused_count, needs_approval, approved_by, approved_at, approval_note, started_at, completed_at, rollback_requested_by, rollback_reason, rolled_back_at, canceled_reason, error_summary, created_by, created_at, updated_at, file_format, sheet_name, scan_verdict, scan_engine, scan_detail, scanned_at, scan_override_by, scan_override_at, scan_override_note, run_by, run_in_background, background_heartbeat_at'

export type ImportJob = {
  id: string
  organization_id: string
  job_number: string
  import_type: ImportType
  status: ImportStatus
  file_name: string
  storage_path: string | null
  file_sha256: string | null
  file_bytes: number | null
  headers: string[]
  mapping: Record<string, string | null>
  options: ImportOptions & Record<string, unknown>
  profile_id: string | null
  total_rows: number
  valid_rows: number
  invalid_rows: number
  duplicate_rows: number
  to_create: number
  to_update: number
  to_skip: number
  created_count: number
  updated_count: number
  skipped_count: number
  failed_count: number
  rolled_back_count: number
  rollback_refused_count: number
  needs_approval: boolean
  approved_by: string | null
  approved_at: string | null
  approval_note: string | null
  started_at: string | null
  completed_at: string | null
  rollback_requested_by: string | null
  rollback_reason: string | null
  rolled_back_at: string | null
  canceled_reason: string | null
  error_summary: string | null
  created_by: string | null
  created_at: string
  updated_at: string
  file_format: ImportFileFormat
  sheet_name: string | null
  scan_verdict: 'clean' | 'infected' | 'suspicious' | 'failed' | 'overridden'
  scan_engine: string | null
  scan_detail: string | null
  scanned_at: string | null
  scan_override_by: string | null
  scan_override_at: string | null
  scan_override_note: string | null
  run_by: string | null
  run_in_background: boolean
  background_heartbeat_at: string | null
}

const isUuid = (value: unknown) => typeof value === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value)

/** Run an Import Center workflow function; the database's plain-language error on failure. */
export const importRpc = async <T = unknown>(name: string, params: Record<string, unknown>): Promise<{ data?: T; error?: string }> => {
  const { data, error } = await db().rpc(name, params)

  if (error) return { error: error.message || 'Something went wrong.' }

  return { data: data as T }
}

// ---------------------------------------------------------------------------
// Reads
// ---------------------------------------------------------------------------

export const loadImportSettings = async (organizationId: string): Promise<ImportSettings> => {
  const { data } = await db().from('forge_import_settings').select('approval_row_threshold, rollback_days, max_rows, default_personnel_email').eq('organization_id', organizationId).maybeSingle()

  return data ? { approval_row_threshold: data.approval_row_threshold, rollback_days: data.rollback_days, max_rows: data.max_rows, default_personnel_email: data.default_personnel_email } : { ...DEFAULT_IMPORT_SETTINGS }
}

export const saveImportSettings = async (organizationId: string, userId: string, settings: ImportSettings) => {
  const { error } = await db()
    .from('forge_import_settings')
    .upsert({ organization_id: organizationId, ...settings, updated_by: userId, updated_at: new Date().toISOString() }, { onConflict: 'organization_id' })

  return error ? { error: /check constraint/.test(error.message) ? 'Some values are out of range.' : error.message } : {}
}

/** The imports list shows the newest this many; the page says so when it is full. */
export const IMPORT_LIST_LIMIT = 500

export const listImportJobs = async (organizationId: string, { type, status }: { type?: string; status?: string } = {}) => {
  let query = db().from('forge_import_jobs').select(JOB_COLUMNS).eq('organization_id', organizationId)

  if (type && (IMPORT_TYPES as readonly string[]).includes(type)) query = query.eq('import_type', type)
  if (status) query = query.eq('status', status)
  const { data, error } = await query.order('created_at', { ascending: false }).limit(IMPORT_LIST_LIMIT)

  if (error) throw new Error('Unable to load imports: ' + error.message)

  return (data || []) as ImportJob[]
}

export const loadImportJob = async (organizationId: string, jobId: string) => {
  if (!isUuid(jobId)) return null
  const { data } = await db().from('forge_import_jobs').select(JOB_COLUMNS).eq('organization_id', organizationId).eq('id', jobId).maybeSingle()

  return (data as ImportJob) || null
}

export const ROW_COLUMNS =
  'id, row_number, raw, mapped, problems, warnings, operation, duplicate_of, duplicate_reason, status, target_table, target_id, before_data, after_data, rollback_class, error, attempts, applied_at, rolled_back_at, rollback_note'

export type ImportRow = StagedRow & { applied_at: string | null; rolled_back_at: string | null; rollback_note: string | null }

export const loadImportRows = async (jobId: string, { statuses }: { statuses?: string[] } = {}) =>
  fetchAllRows<ImportRow>(() => {
    let query = db().from('forge_import_rows').select(ROW_COLUMNS).eq('job_id', jobId)

    if (statuses?.length) query = query.in('status', statuses)

    return query.order('row_number')
  }, 'Unable to load import rows')

export const loadImportJournal = async (jobId: string) => {
  const { data } = await db().from('forge_import_journal').select('id, action, message, actor_user_id, metadata, created_at').eq('job_id', jobId).order('created_at', { ascending: false }).limit(500)

  return (data || []) as { id: string; action: string; message: string; actor_user_id: string | null; metadata: Record<string, unknown>; created_at: string }[]
}

export type ImportProfile = { id: string; import_type: ImportType; name: string; mapping: Record<string, string | null>; options: Record<string, unknown> }

export const listImportProfiles = async (organizationId: string, type?: ImportType) => {
  let query = db().from('forge_import_profiles').select('id, import_type, name, mapping, options').eq('organization_id', organizationId).is('archived_at', null)

  if (type) query = query.eq('import_type', type)
  const { data } = await query.order('name')

  return (data || []) as ImportProfile[]
}

export const loadImportProfile = async (organizationId: string, profileId: string | null | undefined) => {
  if (!isUuid(profileId)) return null
  const { data } = await db().from('forge_import_profiles').select('id, import_type, name, mapping, options').eq('organization_id', organizationId).eq('id', profileId).is('archived_at', null).maybeSingle()

  return (data as ImportProfile) || null
}

export const saveImportProfile = async (organizationId: string, userId: string, input: { type: ImportType; name: string; mapping: Record<string, string | null>; options: Record<string, unknown> }) => {
  const { data: existing } = await db().from('forge_import_profiles').select('id').eq('organization_id', organizationId).eq('import_type', input.type).ilike('name', input.name).is('archived_at', null).maybeSingle()

  const query = existing
    ? db().from('forge_import_profiles').update({ mapping: input.mapping, options: input.options, updated_by: userId, updated_at: new Date().toISOString() }).eq('id', existing.id)
    : db().from('forge_import_profiles').insert({ organization_id: organizationId, import_type: input.type, name: input.name, mapping: input.mapping, options: input.options, created_by: userId, updated_by: userId })

  const { data, error } = await query.select('id').single()

  return error ? { error: error.message } : { id: data.id as string, updated: Boolean(existing) }
}

export const archiveImportProfile = async (organizationId: string, userId: string, profileId: string) => {
  const { error } = await db().from('forge_import_profiles').update({ archived_at: new Date().toISOString(), updated_by: userId }).eq('organization_id', organizationId).eq('id', profileId)

  return error ? { error: error.message } : {}
}

/** Earlier completed imports of the same file (same sha256 and type), for the preview's warning. */
export const sameFileImports = async (job: ImportJob) => {
  if (!job.file_sha256) return []

  const { data } = await db()
    .from('forge_import_jobs')
    .select('id, job_number, status, completed_at')
    .eq('organization_id', job.organization_id)
    .eq('import_type', job.import_type)
    .eq('file_sha256', job.file_sha256)
    .neq('id', job.id)
    .in('status', ['completed', 'completed_with_errors', 'partially_rolled_back'])
    .order('created_at', { ascending: false })

  return (data || []) as { id: string; job_number: string; status: string; completed_at: string | null }[]
}

export const userNames = async (ids: (string | null | undefined)[]) => {
  const names = new Map<string, string>()

  for (const chunk of inChunks([...new Set(ids.filter(Boolean) as string[])])) {
    const { data } = await db().from('users').select('user_id, name, email').in('user_id', chunk)

    for (const row of (data || []) as any[]) names.set(row.user_id, row.name || row.email || 'Unknown user')
  }

  return names
}

export const activeLocations = async (organizationId: string) => {
  const { data } = await db().from('locations').select('id, name').eq('organization_id', organizationId).eq('is_active', true).order('name')

  return (data || []) as { id: string; name: string }[]
}

// ---------------------------------------------------------------------------
// The file
// ---------------------------------------------------------------------------

export const sha256 = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex')

/** The file's text; a UTF-8 byte order mark is dropped by the CSV parser. */
export const decodeCsv = (bytes: Uint8Array) => new TextDecoder('utf-8').decode(bytes)

export const XLSX_CONTENT_TYPE = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'

const cleanHeader = (header: string) => header.replace(/^﻿/, '').trim()

/**
 * A file's table: the header row and the data rows (blank rows dropped, as the CSV parser does). For a workbook, the
 * named sheet or else the first visible one; `maxRows` stops reading a workbook early.
 */
export const readImportTable = (bytes: Uint8Array, format: ImportFileFormat, { sheet, maxRows }: { sheet?: string | null; maxRows?: number } = {}) => {
  if (format === 'csv') {
    const table = parseCsv(decodeCsv(bytes))

    return { headers: uniqueHeaders((table[0] || []).map(cleanHeader)), rows: table.slice(1), sheetName: null as string | null, sheets: [] as string[] }
  }

  const workbook = readXlsx(bytes, { sheet: sheet || null, maxRows })
  const table = workbook.rows.filter(row => row.some(cell => cell.trim() !== ''))

  return {
    headers: uniqueHeaders((table[0] || []).map(cleanHeader)),
    rows: table.slice(1),
    sheetName: workbook.sheetName as string | null,
    sheets: workbook.sheets.filter(item => !item.hidden).map(item => item.name)
  }
}

export type StartedImport = { id?: string; error?: string; quarantined?: boolean; scan?: ScanResult; format?: ImportFileFormat; sheetName?: string | null }

const sheetNames = (bytes: Uint8Array) => {
  try {
    return readImportTable(bytes, 'xlsx', { maxRows: 1 }).sheets
  } catch {
    return []
  }
}

/**
 * Upload a file and start a job for it. The file is scanned first: infected or suspicious, it is not stored and the
 * job is created quarantined (evidence only, no file); otherwise it is read (the CSV, or the chosen sheet of a
 * workbook), stored, and the job created with the scan result ('failed' waits for a manager's review).
 */
export const startImport = async ({
  organizationId,
  userId,
  type,
  fileName,
  bytes,
  profileId,
  sheet = null
}: {
  organizationId: string
  userId: string
  type: ImportType
  fileName: string
  bytes: Uint8Array
  profileId: string | null
  sheet?: string | null
}): Promise<StartedImport> => {
  const detected = detectImportFormat(bytes, fileName)

  if ('problem' in detected) return { error: detected.problem }
  const format = detected.format
  const scan = await scanImportFile(bytes, format)

  const base = {
    import_type: type,
    file_name: fileName,
    file_sha256: sha256(bytes),
    file_bytes: bytes.byteLength,
    file_format: format,
    profile_id: profileId || '',
    scan_verdict: scan.verdict,
    scan_engine: scan.engine,
    scan_detail: scan.detail || ''
  }

  if (scan.verdict === 'infected' || scan.verdict === 'suspicious') {
    const created = await importRpc<string>('forge_import_create_job', { p_organization_id: organizationId, p_actor_user_id: userId, p_data: { ...base, headers: [], sheet_name: '' } })

    if (created.error) return { error: created.error }

    return { id: created.data as string, quarantined: true, scan, format }
  }

  const settings = await loadImportSettings(organizationId)
  let table: ReturnType<typeof readImportTable>

  try {
    // Two rows past the largest file (the header and one more), so a workbook that is too large is reported, not cut short.
    table = readImportTable(bytes, format, { sheet, maxRows: settings.max_rows + 2 })
  } catch (error) {
    if (!(error instanceof XlsxError)) throw error
    const names = sheet && /no sheet named/.test(error.message) ? sheetNames(bytes) : []

    return { error: `${error.message}${names.length ? ` Its sheets: ${names.join(', ')}.` : ''}` }
  }

  const { headers, rows } = table
  const named = headers.filter(Boolean)

  if (!headers.length && !rows.length) return { error: format === 'xlsx' ? `The sheet "${table.sheetName}" is empty.` : 'The file is empty.' }
  if (!named.length) return { error: 'The first row must be the column headings.' }
  if (new Set(named.map(header => header.toLowerCase())).size !== named.length) return { error: 'Two columns have the same heading. Rename one and upload the file again.' }
  if (!rows.length) return { error: 'The file has no rows to import.' }
  if (rows.length > settings.max_rows) return { error: `The file has ${format === 'xlsx' ? 'more than ' + settings.max_rows : rows.length} rows; the most an import can take is ${settings.max_rows}.` }

  const storagePath = `${organizationId}/${randomUUID()}.${format}`
  const { error: uploadError } = await storage().upload(BUCKET, storagePath, bytes, format === 'xlsx' ? XLSX_CONTENT_TYPE : 'text/csv')

  if (uploadError) return { error: 'Unable to upload the file.' }

  const created = await importRpc<string>('forge_import_create_job', {
    p_organization_id: organizationId,
    p_actor_user_id: userId,
    p_data: { ...base, storage_path: storagePath, headers, sheet_name: table.sheetName || '' }
  })

  if (created.error) {
    await storage().remove(BUCKET, [storagePath])

    return { error: created.error }
  }

  return { id: created.data as string, quarantined: false, scan, format, sheetName: table.sheetName }
}

/** Read the stored file again (the job's format and sheet). A quarantined job has no file. */
const readTable = async (job: ImportJob) => {
  if (job.status === 'quarantined' || job.scan_verdict === 'infected' || job.scan_verdict === 'suspicious') throw new Error('This file is quarantined.')
  if (!job.storage_path) throw new Error('The file for this import is missing.')
  const { bytes, error } = await storage().download(BUCKET, job.storage_path)

  if (error || !bytes) throw new Error('The file for this import could not be read.')

  try {
    const { headers, rows } = readImportTable(bytes, job.file_format || 'csv', { sheet: job.sheet_name })

    return { headers, rows }
  } catch (error) {
    throw new Error(error instanceof XlsxError ? error.message : 'The file for this import could not be read.')
  }
}

// ---------------------------------------------------------------------------
// Validate (stage)
// ---------------------------------------------------------------------------

type Who = { organizationId: string; userId: string; access: { effective: EffectivePermission[] } }

const contextFor = (who: Who, job: ImportJob, headers: string[], options: ImportOptions): AdapterContext => ({
  organizationId: who.organizationId,
  userId: who.userId,
  access: who.access,
  options,
  headers,
  fileName: job.file_name,
  cache: new Map()
})

export const cleanOptions = (type: ImportType, input: Record<string, unknown> | null | undefined, locationIds: string[]): ImportOptions => {
  const mode: DuplicateMode = input?.duplicate_mode === 'update' ? 'update' : 'skip'
  const location = typeof input?.default_location_id === 'string' && locationIds.includes(input.default_location_id) ? input.default_location_id : null
  const valueMaps = type === 'vehicles' ? {} : cleanValueMaps(input?.value_maps)

  return {
    duplicate_mode: mode,
    ...(Object.keys(valueMaps).length ? { value_maps: valueMaps } : {}),
    ...(location && DEFAULT_LOCATION_TYPES.includes(type) ? { default_location_id: location } : {}),
    ...(type === 'training_completions' && input?.approve_records === true ? { approve_records: true } : {})
  }
}

/** Parse the stored file with a mapping, check and match every row, and stage the result. */
export const stageImport = async (who: Who, job: ImportJob, mapping: Record<string, string | null>, options: ImportOptions) => {
  const { headers, rows } = await readTable(job)
  const type = job.import_type
  const cleanMapping = Object.fromEntries(headers.map(header => [header, mapping[header] ?? null]))

  if (type !== 'vehicles') {
    const problems = mappingProblems(type, cleanMapping)

    if (problems.length) return { error: problems[0] }
    const personal = personalDataProblem(who.access, type, cleanMapping)

    if (personal) return { error: personal }
  }

  const mapped = rows.map((cells, index) => mapImportRow(type, headers, cells, cleanMapping, index + 2))
  const ctx = contextFor(who, job, headers, options)
  const prepared = await IMPORT_ADAPTERS[type].prepare(ctx, mapped)
  const repeats = type === 'vehicles' ? new Map<number, string>() : inFileDuplicates(type, prepared.filter(row => !row.problems.length).map(row => ({ rowNumber: row.rowNumber, mapped: row.matchShape || row.mapped })))

  const staged = prepared.map(row => {
    const repeat = repeats.get(row.rowNumber)
    const problems = repeat ? [...row.problems, repeat] : row.problems

    return {
      row_number: row.rowNumber,
      raw: row.raw,
      mapped: row.mapped,
      problems,
      warnings: row.warnings,
      operation: problems.length ? 'create' : plannedOperation(Boolean(row.existing), options.duplicate_mode, type),
      duplicate_of: row.existing?.id || '',
      duplicate_reason: row.existing?.reason || repeat || ''
    }
  })

  const result = await importRpc<Record<string, unknown>>('forge_import_stage', {
    p_organization_id: who.organizationId,
    p_actor_user_id: who.userId,
    p_job_id: job.id,
    p_mapping: cleanMapping,
    p_options: options,
    p_rows: staged
  })

  if (result.error) return { error: result.error }

  return { data: result.data }
}

// ---------------------------------------------------------------------------
// Run, retry, rollback
// ---------------------------------------------------------------------------

export const transitionImport = (who: Pick<Who, 'organizationId' | 'userId'>, jobId: string, action: string, note: string | null = null) =>
  importRpc<string>('forge_import_transition', { p_organization_id: who.organizationId, p_actor_user_id: who.userId, p_job_id: jobId, p_action: action, p_note: note })

const pendingRows = async (jobId: string, statuses: string[], ascending: boolean) => {
  const { data, error } = await db().from('forge_import_rows').select(ROW_COLUMNS).eq('job_id', jobId).in('status', statuses).order('row_number', { ascending }).limit(IMPORT_BATCH_SIZE)

  if (error) throw new Error('Unable to load import rows: ' + error.message)

  return (data || []) as ImportRow[]
}

const countRows = async (jobId: string, statuses: string[]) => {
  const { count } = await db().from('forge_import_rows').select('id', { count: 'exact', head: true }).eq('job_id', jobId).in('status', statuses)

  return count || 0
}

const plain = (error: unknown) => {
  const message = error instanceof Error ? error.message : String(error || '')

  return message.trim().slice(0, 1000) || 'The row could not be imported.'
}

/**
 * Apply the next batch of pending rows. One row failing is recorded as failed and the run goes on; when no pending
 * row is left the job is finished. Returns what is left so the page can call again.
 */
export const runImportBatch = async (who: Who, job: ImportJob) => {
  const personal = personalDataProblem(who.access, job.import_type, job.mapping || {})

  if (personal) return { error: personal }

  if (job.status === 'validated' || job.status === 'approved') {
    const started = await transitionImport(who, job.id, 'start')

    if (started.error) return { error: started.error }
  } else if (job.status !== 'running') return { error: 'This import is not running.' }

  // The headers were kept on the job at upload; the rows to apply are staged, so the file isn't read again.
  const ctx = contextFor(who, job, job.headers, job.options)
  const adapter = IMPORT_ADAPTERS[job.import_type]
  const rows = await pendingRows(job.id, ['pending'], true)
  let applied = 0

  for (const row of rows) {
    let result: Awaited<ReturnType<typeof adapter.apply>>

    try {
      result = await adapter.apply(ctx, row)
    } catch (error) {
      result = { outcome: 'failed', error: plain(error) }
    }

    const written = await importRpc('forge_import_record_row', {
      p_organization_id: who.organizationId,
      p_job_id: job.id,
      p_row_id: row.id,
      p_outcome: result.outcome,
      p_target_table: result.outcome === 'created' || result.outcome === 'updated' ? targetTable(job.import_type) : null,
      p_target_id: result.outcome === 'created' || result.outcome === 'updated' ? result.targetId : null,
      p_before: result.outcome === 'updated' ? result.before || {} : null,
      p_after: result.outcome === 'created' || result.outcome === 'updated' ? result.after : null,
      p_rollback_class: result.outcome === 'created' || result.outcome === 'updated' ? result.rollbackClass : null,
      p_error: result.outcome === 'failed' || result.outcome === 'skipped' ? result.error || null : null
    })

    // Another run already applied this row (record_row takes a result only while pending).
    if (written.error && !/already applied/.test(written.error)) return { error: written.error }
    applied++
  }

  const left = await countRows(job.id, ['pending'])

  if (left === 0) {
    const finished = await transitionImport(who, job.id, 'finish')

    if (finished.error) return { error: finished.error }
    await writeForgeAudit({
      actorUserId: who.userId,
      organizationId: who.organizationId,
      action: 'import.completed',
      entityType: 'import_job',
      entityId: job.id,
      afterValue: { job_number: job.job_number, import_type: job.import_type, status: finished.data }
    }).catch(() => {})

    return { done: true, applied, left: 0, status: finished.data as string }
  }

  return { done: false, applied, left }
}

/** Put failed rows back to pending (each up to 5 tries); the job runs again. */
export const retryFailedRows = async (who: Pick<Who, 'organizationId' | 'userId'>, job: ImportJob, rowIds?: string[]) => {
  const rows = (await loadImportRows(job.id, { statuses: ['failed'] })).filter(row => !rowIds || rowIds.includes(row.id))
  let queued = 0
  let lastError: string | null = null

  for (const row of rows) {
    const done = await importRpc('forge_import_retry_row', { p_organization_id: who.organizationId, p_actor_user_id: who.userId, p_job_id: job.id, p_row_id: row.id })

    if (done.error) lastError = done.error
    else queued++
  }

  if (!queued) return { error: lastError || 'There are no failed rows to retry.' }

  return { queued, note: lastError }
}

/** Reverse the next batch of applied rows, newest first; finish when none is left. */
export const rollbackImportBatch = async (who: Who, job: ImportJob) => {
  if (job.status !== 'rolling_back') return { error: 'This import is not being rolled back.' }
  const ctx = contextFor(who, job, job.headers, job.options)
  const adapter = IMPORT_ADAPTERS[job.import_type]
  const rows = await pendingRows(job.id, ['created', 'updated'], false)

  for (const row of rows) {
    let result: { reversed: boolean; note: string | null }

    try {
      result = await adapter.rollback(ctx, row)
    } catch (error) {
      result = { reversed: false, note: `Kept: ${plain(error)}` }
    }

    const written = await importRpc('forge_import_record_rollback', {
      p_organization_id: who.organizationId,
      p_job_id: job.id,
      p_row_id: row.id,
      p_reversed: result.reversed,
      p_note: result.note || (result.reversed ? null : 'Kept.')
    })

    if (written.error && !/Only a created or updated row/.test(written.error)) return { error: written.error }
  }

  const left = await countRows(job.id, ['created', 'updated'])

  if (left === 0) {
    const finished = await importRpc<string>('forge_import_finish_rollback', { p_organization_id: who.organizationId, p_actor_user_id: who.userId, p_job_id: job.id })

    if (finished.error) return { error: finished.error }
    await writeForgeAudit({
      actorUserId: who.userId,
      organizationId: who.organizationId,
      action: 'import.rolled_back',
      entityType: 'import_job',
      entityId: job.id,
      afterValue: { job_number: job.job_number, status: finished.data },
      reason: job.rollback_reason
    }).catch(() => {})

    return { done: true, left: 0, status: finished.data as string }
  }

  return { done: false, left }
}

/** The file's first data row, by header, to show beside the mapping. Empty when the file can't be read. */
export const importFileSample = async (job: ImportJob): Promise<Record<string, string>> => (await importFilePreview(null, job, {}, null)).sample

/**
 * The first value of each column and, given who is looking, the mapping and options, the values that need matching
 * by hand (slice 23f), from one read of the file.
 */
export const importFilePreview = async (
  who: Who | null,
  job: ImportJob,
  mapping: Record<string, string | null>,
  options: ImportOptions | null
): Promise<{ sample: Record<string, string>; survey: ValueSurvey }> => {
  let table: { headers: string[]; rows: string[][] }

  try {
    table = await readTable(job)
  } catch {
    return { sample: {}, survey: [] }
  }

  const { headers, rows } = table
  const sample = Object.fromEntries(headers.map((header, index) => [header, (rows[0]?.[index] ?? '').trim().slice(0, 80)]))

  if (!who || !options || job.import_type === 'vehicles') return { sample, survey: [] }
  const cleanMapping = Object.fromEntries(headers.map(header => [header, mapping[header] ?? null]))
  const mapped = rows.map((cells, index) => mapImportRow(job.import_type, headers, cells, cleanMapping, index + 2))

  try {
    return { sample, survey: await surveyImportValues(contextFor(who, job, headers, options), job.import_type, mapped) }
  } catch {
    return { sample, survey: [] }
  }
}

/** Old and new values of the people a checked personnel import would update, or null when they can't be read. */
export const importPersonnelChanges = async (who: Who, job: ImportJob, rows: StagedRow[], showPrivate: boolean) => {
  try {
    return await personnelChanges(contextFor(who, job, job.headers, job.options as ImportOptions), rows, showPrivate)
  } catch (error) {
    console.error('Unable to load the import changes', job.id, error instanceof Error ? error.message : error)

    return null
  }
}

// ---------------------------------------------------------------------------
// Background runs (port slice 23c): the scheduled worker, /api/imports/cron
// ---------------------------------------------------------------------------

/** Hand a running import (or its rollback) to the scheduled worker, or take it back. */
export const setImportBackground = (who: Pick<Who, 'organizationId' | 'userId'>, jobId: string, on: boolean) =>
  importRpc('forge_import_set_background', { p_organization_id: who.organizationId, p_actor_user_id: who.userId, p_job_id: jobId, p_on: on })

/** A pass holds its job this long at most (the lease), so two passes never apply the same rows at once. */
export const BACKGROUND_LEASE_SECONDS = 120

export type BackgroundResult = { jobId: string; jobNumber: string; status: string; passes: number; done: boolean; stopped?: string; skipped?: string }

/**
 * Why the person the worker acts for may no longer continue this job, or null. A run continues as the person who
 * started it (imports.run and the type's permission, company-wide); a rollback as the person who asked for it
 * (imports.manage and the type's permission). Someone no longer active in the company can't continue either.
 */
const backgroundProblem = async (job: ImportJob, actorId: string | null) => {
  if (!actorId) return { problem: 'nobody is recorded as running it' }
  const { data: member } = await db().from('organization_memberships').select('user_id').eq('organization_id', job.organization_id).eq('user_id', actorId).eq('is_active', true).maybeSingle()

  if (!member) return { problem: 'the person who started it is no longer active in the company' }
  const access = await getEffectiveTenantAccess({ organizationId: job.organization_id, userId: actorId })
  const rights = importRights(access)

  if (job.status === 'rolling_back') {
    if (!rights.manage) return { problem: 'the person who asked for the rollback no longer has imports.manage' }
    if (!rights.create[job.import_type]) return { problem: `the person who asked for the rollback no longer has ${IMPORT_TYPE_PERMISSION[job.import_type]}` }
  } else {
    const issue = runProblem(rights, job.import_type, job.options?.duplicate_mode)

    if (issue) return { problem: `the person who started it can no longer run it (${issue.replace(/\.$/, '')})` }
  }

  return { who: { organizationId: job.organization_id, userId: actorId, access } as Who }
}

const stopBackground = (job: ImportJob, reason: string) => importRpc('forge_import_stop_background', { p_organization_id: job.organization_id, p_job_id: job.id, p_reason: reason })

/**
 * Run every job left to the background, a batch at a time, until each is finished or the time budget runs out
 * (the next call picks up where this one stopped). Each pass leases the job first (forge_import_claim_background) and
 * gives the lease back when it ends.
 * A job whose person lost the right to continue it, or whose batch fails, is handed back with the reason in its journal.
 */
export const runBackgroundImports = async ({ budgetMs = 40_000, organizationId, jobIds }: { budgetMs?: number; organizationId?: string; jobIds?: string[] } = {}) => {
  const deadline = Date.now() + budgetMs
  let query = db().from('forge_import_jobs').select(JOB_COLUMNS).eq('run_in_background', true).in('status', ['running', 'rolling_back'])

  if (organizationId) query = query.eq('organization_id', organizationId)
  if (jobIds?.length) query = query.in('id', jobIds)
  const { data, error } = await query.order('background_heartbeat_at', { ascending: true, nullsFirst: true }).limit(100)

  if (error) throw new Error('Unable to load background imports: ' + error.message)
  const results: BackgroundResult[] = []

  for (const queued of (data || []) as ImportJob[]) {
    const result: BackgroundResult = { jobId: queued.id, jobNumber: queued.job_number, status: queued.status, passes: 0, done: false }

    results.push(result)

    if (Date.now() >= deadline) {
      result.skipped = 'out of time; the next run continues it'
      continue
    }

    const claimed = await importRpc<boolean>('forge_import_claim_background', { p_organization_id: queued.organization_id, p_job_id: queued.id, p_lease_seconds: BACKGROUND_LEASE_SECONDS })

    if (claimed.error || !claimed.data) {
      result.skipped = claimed.error || 'another run is working on it'
      continue
    }

    try {
      await continueInBackground(queued, result, deadline)
    } finally {
      await importRpc('forge_import_release_background', { p_organization_id: queued.organization_id, p_job_id: queued.id })
    }
  }

  return { jobs: results.length, finished: results.filter(item => item.done).length, stopped: results.filter(item => item.stopped).length, results }
}

/** One leased pass over a job: check the person, then batches until done, out of time, or a failure. */
const continueInBackground = async (queued: ImportJob, result: BackgroundResult, deadline: number) => {
  const rollback = queued.status === 'rolling_back'
  const actor = await backgroundProblem(queued, rollback ? queued.rollback_requested_by : queued.run_by || queued.created_by)

  if (actor.problem || !actor.who) {
    await stopBackground(queued, actor.problem || 'nobody can continue it')
    result.stopped = actor.problem

    return
  }

  while (Date.now() < deadline) {
      const job = await loadImportJob(queued.organization_id, queued.id)

      // Taken back by someone in the browser, or finished: leave it.
      if (!job || !job.run_in_background || !['running', 'rolling_back'].includes(job.status)) {
        result.status = job?.status || result.status
        result.done = Boolean(job && !['running', 'rolling_back'].includes(job.status))
        break
      }

      let step: { error?: string; done?: boolean; status?: string }

      try {
        step = job.status === 'rolling_back' ? await rollbackImportBatch(actor.who, job) : await runImportBatch(actor.who, job)
      } catch (failure) {
        step = { error: plain(failure) }
      }

      result.passes += 1

      if (step.error) {
        await stopBackground(job, `the batch failed: ${step.error}`)
        result.stopped = step.error
        break
      }

      if (step.done) {
        result.done = true
        result.status = step.status || result.status
        break
      }

      await importRpc('forge_import_heartbeat', { p_organization_id: job.organization_id, p_job_id: job.id })
  }
}

// ---------------------------------------------------------------------------
// Taking over a run (port slice 23e)
// ---------------------------------------------------------------------------

/** The person a running job acts as: who asked for the rollback, or who started the run. */
export const importRunsAs = (job: ImportJob) => (job.status === 'rolling_back' ? job.rollback_requested_by : job.run_by || job.created_by)

/**
 * Whether `who` may take over this job, and why not. Only a running import or rollback can be taken over, only when
 * the person it runs as can no longer continue it (left the company or lost the rights), and only by someone who
 * could continue it themselves.
 */
export const takeOverProblem = async (who: Pick<Who, 'userId'>, job: ImportJob): Promise<{ problem: string } | { reason: string }> => {
  if (!['running', 'rolling_back'].includes(job.status)) return { problem: 'Only a running import or rollback can be taken over.' }
  const current = importRunsAs(job)

  if (current === who.userId) return { problem: 'You already are the person it runs as.' }
  const recorded = await backgroundProblem(job, current)

  if (!recorded.problem) return { problem: 'The person it runs as can still continue it.' }
  const mine = await backgroundProblem(job, who.userId)

  if (mine.problem) return { problem: `You can't continue it: ${mine.problem.replace(/^the person who (started it|asked for the rollback) /, 'you ')}.` }

  return { reason: recorded.problem }
}

/** Record `who` as the person the job runs as from now on (the worker and the browser both continue as them). */
export const takeOverImport = async (who: Pick<Who, 'organizationId' | 'userId'>, job: ImportJob, note: string) => {
  const check = await takeOverProblem(who, job)

  if ('problem' in check) return { error: check.problem }
  const done = await importRpc<string>('forge_import_take_over', { p_organization_id: who.organizationId, p_actor_user_id: who.userId, p_job_id: job.id, p_note: note })

  if (done.error) return { error: done.error }
  await writeForgeAudit({
    actorUserId: who.userId,
    organizationId: who.organizationId,
    action: 'import.taken_over',
    entityType: 'import_job',
    entityId: job.id,
    beforeValue: { runs_as: importRunsAs(job), status: job.status },
    afterValue: { runs_as: who.userId, status: job.status, previous_problem: check.reason },
    reason: note
  }).catch(() => {})

  return { status: done.data as string }
}
