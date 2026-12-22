import 'server-only'

import { createHash, randomBytes } from 'node:crypto'

import { createServiceRoleClient } from '@repo/supabase/server'

import type { EffectivePermission } from '@/lib/forgeEffectiveAccess'
import type { LabelField, LabelLayout } from '@/lib/forgeLabelRender'
import { builtInValues, labelValues, normalizeLayout, renderLabel } from '@/lib/forgeLabelRender'
import { takesJobs } from '@/lib/forgePrintingRules'
import { LEGACY_DOCUMENTS_BUCKET, storage } from '@/lib/platform/storage'
import { getTenantScopeAssignments } from '@/lib/forgeScope'

/**
 * Port slice 32b: printers, printer bridges and print jobs on the server. Rights follow the person's locations:
 * printing.print to print to a printer at a location, printing.manage to pair bridges, publish printers and handle every
 * job there. Jobs hold their label as a PNG, rendered once here; the bridge downloads it with a one-time link.
 */

const db = () => createServiceRoleClient() as any

export const printingDb = db

export const sha256Hex = (value: string | Uint8Array) => createHash('sha256').update(value).digest('hex')

export const newToken = () => randomBytes(32).toString('base64url')

// ---------------------------------------------------------------------------
// Rights
// ---------------------------------------------------------------------------

type Access = { effective: EffectivePermission[] }

export type Grant = { locations: string[] | null }

/** Locations a permission reaches (null: everywhere), or null without it. */
export const grantFor = async (organizationId: string, userId: string, access: Access, key: string): Promise<Grant | null> => {
  const grant = access.effective.find(item => item.permissionKey === key && item.allowed)

  if (!grant) return null
  if (grant.scope === 'organization') return { locations: null }

  return { locations: ((await getTenantScopeAssignments({ organizationId, userId })).locationIds || []) as string[] }
}

/** Whether a grant reaches a location; a printer or bridge without a location needs a company-wide grant. */
export const reaches = (grant: Grant | null, locationId: string | null | undefined) =>
  Boolean(grant) && (grant!.locations === null || (Boolean(locationId) && grant!.locations!.includes(locationId as string)))

const NO_ROWS = '00000000-0000-0000-0000-000000000000'

export const inGrant = (query: any, grant: Grant, column = 'location_id') =>
  grant.locations === null ? query : query.in(column, grant.locations.length ? grant.locations : [NO_ROWS])

export const listLocations = async (organizationId: string) => {
  const { data } = await db().from('locations').select('id, name').eq('organization_id', organizationId).eq('is_active', true).order('name')

  return (data || []) as { id: string; name: string }[]
}

// ---------------------------------------------------------------------------
// Bridges and printers
// ---------------------------------------------------------------------------

export type Bridge = {
  id: string
  name: string
  location_id: string | null
  device_id: string
  status: string
  enabled: boolean
  computer_name: string | null
  os_version: string | null
  bridge_version: string | null
  registered_at: string | null
  last_seen_at: string | null
  archived_at: string | null
}

export type Printer = {
  id: string
  bridge_id: string | null
  location_id: string | null
  media_profile_id: string | null
  device_identifier: string
  name: string
  display_name: string | null
  manufacturer: string | null
  model: string | null
  connection_type: string | null
  transport_type: string
  windows_queue_name: string | null
  dpi: number
  online: boolean
  connected: boolean
  ready: boolean
  ribbon_ok: boolean | null
  media_ok: boolean | null
  battery_percent: number | null
  supply_name: string | null
  last_seen_at: string | null
  last_health_at: string | null
  enabled: boolean
  is_default: boolean
  archived_at: string | null
  fallback_printer_id: string | null
  bluetooth_saved_id: string | null
}

const BRIDGE_COLUMNS = 'id, name, location_id, device_id, status, enabled, computer_name, os_version, bridge_version, registered_at, last_seen_at, archived_at'

const PRINTER_COLUMNS =
  'id, bridge_id, location_id, media_profile_id, device_identifier, name, display_name, manufacturer, model, connection_type, transport_type, windows_queue_name, dpi, online, connected, ready, ribbon_ok, media_ok, battery_percent, supply_name, last_seen_at, last_health_at, enabled, is_default, archived_at, fallback_printer_id, bluetooth_saved_id'

export const listBridges = async (organizationId: string, grant: Grant): Promise<Bridge[]> => {
  const { data, error } = await inGrant(db().from('forge_printer_bridges').select(BRIDGE_COLUMNS).eq('organization_id', organizationId).is('archived_at', null), grant).order('name')

  if (error) throw new Error('Unable to load printer bridges.')

  return data || []
}

export const loadBridge = async (organizationId: string, id: string): Promise<Bridge | null> => {
  const { data } = await db().from('forge_printer_bridges').select(BRIDGE_COLUMNS).eq('organization_id', organizationId).eq('id', id).is('archived_at', null).maybeSingle()

  return data || null
}

/** Printers in a grant, with their bridge; `published` keeps only the ones people can print to. */
export const listPrinters = async (organizationId: string, grant: Grant, published = false): Promise<(Printer & { bridge: Bridge | null })[]> => {
  let query = inGrant(db().from('forge_printers').select(PRINTER_COLUMNS).eq('organization_id', organizationId).is('archived_at', null), grant)

  if (published) query = query.eq('enabled', true)
  const { data, error } = await query.order('name')

  if (error) throw new Error('Unable to load printers.')
  const bridgeIds = [...new Set((data || []).map((row: Printer) => row.bridge_id).filter(Boolean))]

  const { data: bridges } = bridgeIds.length
    ? await db().from('forge_printer_bridges').select(BRIDGE_COLUMNS).in('id', bridgeIds)
    : { data: [] }

  return (data || []).map((row: Printer) => ({ ...row, bridge: (bridges || []).find((bridge: Bridge) => bridge.id === row.bridge_id) || null }))
}

export const loadPrinter = async (organizationId: string, id: string) => {
  const { data } = await db().from('forge_printers').select(PRINTER_COLUMNS).eq('organization_id', organizationId).eq('id', id).is('archived_at', null).maybeSingle()

  if (!data) return null
  const bridge = data.bridge_id ? await loadBridge(organizationId, data.bridge_id) : null

  return { ...(data as Printer), bridge }
}

// ---------------------------------------------------------------------------
// Rendering and jobs
// ---------------------------------------------------------------------------

/** The label as a PNG at its DPI: the SVG drawn at width × DPI pixels. */
export const labelPng = async (svg: string, widthIn: number, dpi: number) => {
  const { Resvg } = await import('@resvg/resvg-js')

  const resvg = new Resvg(svg, {
    fitTo: { mode: 'width', value: Math.max(1, Math.round(widthIn * dpi)) },
    background: '#ffffff',
    font: { loadSystemFonts: true, defaultFontFamily: 'DejaVu Sans' }
  })

  return Buffer.from(resvg.render().asPng())
}

const pad = (n: number) => String(n).padStart(2, '0')

/** Today and now for {{date.current}} and {{time.current}}, in the server's clock (UTC in the container). */
export const nowValues = (now = new Date()) =>
  builtInValues(`${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`, `${pad(now.getHours())}:${pad(now.getMinutes())}`)

export type NewJob = {
  organizationId: string
  userId: string
  printer: Printer & { bridge: Bridge | null }
  labelName: string
  layout: LabelLayout
  fields: LabelField[]
  entered: Record<string, string>
  widthIn: number
  heightIn: number
  dpi?: number
  copies: number
  templateId?: string | null
  templateVersionId?: string | null
  templateVersion?: number | null
  isTest?: boolean
  reprintOfId?: string | null
  reprintReason?: string | null
  sourceModule?: string | null
  sourceRecordId?: string | null

  /** Slice 32c: the kind of record, and the batch the label is part of. */
  recordType?: string | null
  batchId?: string | null
  batchIndex?: number | null

  /** Slice 32c: the record's values kept on the job, for a label laid out before printing (the standard label). */
  recordedValues?: Record<string, string>

  /** Values to print as they are (a reprint), instead of filling defaults and built-ins again. */
  exactValues?: Record<string, string>
}

/** Renders the label, then stores the job, its PNG and its first event. Returns the job id or a message. */
export const createPrintJob = async (job: NewJob): Promise<{ id: string; error: null } | { id: null; error: string }> => {
  const { values, missing } = job.exactValues ? { values: job.exactValues, missing: [] } : labelValues(job.fields, job.entered, nowValues())

  if (missing.length) return { id: null, error: 'Fill in ' + missing.join(', ') + '.' }
  if (!takesJobs(job.printer)) return { id: null, error: 'This printer has no bridge to print through.' }
  const dpi = job.dpi || job.printer.dpi || 300
  const rendered = renderLabel(normalizeLayout(job.layout), { widthIn: job.widthIn, heightIn: job.heightIn, dpi }, values)

  if (!rendered.printable) return { id: null, error: "This label can't print yet." }
  let png: Buffer

  try {
    png = await labelPng(rendered.svg, job.widthIn, dpi)
  } catch {
    return { id: null, error: 'Unable to render the label. Try again.' }
  }

  const { data, error } = await db()
    .from('forge_print_jobs')
    .insert({
      organization_id: job.organizationId,
      printer_id: job.printer.id,
      bridge_id: job.printer.bridge_id,
      location_id: job.printer.location_id,
      template_id: job.templateId ?? null,
      template_version_id: job.templateVersionId ?? null,
      template_version: job.templateVersion ?? null,
      label_name: job.labelName.slice(0, 300),
      field_values: job.recordedValues || values,
      width_in: job.widthIn,
      height_in: job.heightIn,
      dpi,
      copies: job.copies,
      artifact_type: 'PNG',
      artifact_sha256: sha256Hex(png),
      is_test: Boolean(job.isTest),
      source_module: job.sourceModule ?? null,
      source_record_id: job.sourceRecordId ?? null,
      record_type: job.recordType ?? null,
      batch_id: job.batchId ?? null,
      batch_index: job.batchIndex ?? null,
      reprint_of_id: job.reprintOfId ?? null,
      reprint_reason: job.reprintReason ?? null,
      requested_by: job.userId,
      status: 'QUEUED'
    })
    .select('id')
    .single()

  if (error) return { id: null, error: 'Unable to queue the label. Try again.' }

  const { error: artifactError } = await db()
    .from('forge_print_job_artifacts')
    .insert({ job_id: data.id, organization_id: job.organizationId, content_type: 'image/png', bytes: '\\x' + png.toString('hex') })

  if (artifactError) {
    await db().from('forge_print_jobs').update({ status: 'FAILED', error_message: 'The label could not be stored.' }).eq('id', data.id)

    return { id: null, error: 'Unable to queue the label. Try again.' }
  }

  await addJobEvent(job.organizationId, data.id, {
    event: job.reprintOfId ? 'job.reprinted' : job.isTest ? 'job.test' : 'job.queued',
    status: 'QUEUED',
    message: job.reprintReason || null,
    source: 'user',
    actorUserId: job.userId,
    metadata: { copies: job.copies, printer: job.printer.display_name || job.printer.name }
  })

  return { id: data.id, error: null }
}

export const addJobEvent = (
  organizationId: string,
  jobId: string,
  event: { event: string; status?: string | null; message?: string | null; source: 'user' | 'bridge' | 'system'; actorUserId?: string | null; metadata?: Record<string, unknown> }
) =>
  db()
    .from('forge_print_job_events')
    .insert({
      organization_id: organizationId,
      job_id: jobId,
      event: event.event,
      status: event.status ?? null,
      message: event.message ? String(event.message).slice(0, 2000) : null,
      source: event.source,
      actor_user_id: event.actorUserId ?? null,
      metadata: event.metadata || {}
    })

/** Bytes of a bytea column as PostgREST returns them (\x hex). */
export const byteaToBuffer = (value: unknown) => {
  if (typeof value === 'string' && value.startsWith('\\x')) return Buffer.from(value.slice(2), 'hex')
  if (typeof value === 'string') return Buffer.from(value, 'base64')

  return Buffer.alloc(0)
}

/**
 * A job's label: the one 2.0 rendered, or for a job copied from 1.0 (port slice 32e), the one 1.0 rendered, read where
 * 1.0 stored it. Null when neither is kept.
 */
export const jobLabel = async (jobId: string): Promise<{ bytes: Buffer; contentType: string } | null> => {
  const { data } = await db().from('forge_print_job_artifacts').select('bytes, content_type').eq('job_id', jobId).maybeSingle()

  if (data) return { bytes: byteaToBuffer(data.bytes), contentType: data.content_type }
  const { data: job } = await db().from('forge_print_jobs').select('legacy_artifact_key, artifact_type').eq('id', jobId).maybeSingle()

  if (!job?.legacy_artifact_key) return null
  const { bytes } = await storage().download(LEGACY_DOCUMENTS_BUCKET, job.legacy_artifact_key)

  return bytes?.length ? { bytes: Buffer.from(bytes), contentType: job.artifact_type === 'PDF' ? 'application/pdf' : 'image/png' } : null
}

export type PrintJob = {
  id: string
  batch_id?: string | null
  batch_index?: number | null
  record_type?: string | null
  printer_id: string | null
  bridge_id: string | null
  location_id: string | null
  template_id: string | null
  template_version: number | null
  label_name: string
  field_values: Record<string, string>
  width_in: number
  height_in: number
  dpi: number
  copies: number
  status: string
  is_test: boolean
  reprint_of_id: string | null
  reprint_reason: string | null
  requested_by: string | null
  queued_at: string
  expires_at: string
  completed_at: string | null
  failed_at: string | null
  cancelled_at: string | null
  cancel_reason: string | null
  error_code: string | null
  error_message: string | null
  source_module: string | null
  source_record_id: string | null
}

export const JOB_COLUMNS =
  'id, printer_id, bridge_id, location_id, template_id, template_version, label_name, field_values, width_in, height_in, dpi, copies, status, is_test, reprint_of_id, reprint_reason, requested_by, queued_at, expires_at, completed_at, failed_at, cancelled_at, cancel_reason, error_code, error_message, source_module, source_record_id, record_type, batch_id, batch_index'

/** Jobs the person may see: their own, plus every job at the locations printing.manage reaches. */
export const visibleJobsQuery = (organizationId: string, userId: string, manage: Grant | null) => {
  const query = db().from('forge_print_jobs').select(JOB_COLUMNS).eq('organization_id', organizationId)

  if (manage?.locations === null) return query
  if (manage?.locations?.length) return query.or(`requested_by.eq.${userId},location_id.in.(${manage.locations.join(',')})`)

  return query.eq('requested_by', userId)
}

export const canSeeJob = (job: Pick<PrintJob, 'requested_by' | 'location_id'>, userId: string, manage: Grant | null) =>
  job.requested_by === userId || reaches(manage, job.location_id)

export const loadJob = async (organizationId: string, id: string): Promise<PrintJob | null> => {
  const { data } = await db().from('forge_print_jobs').select(JOB_COLUMNS).eq('organization_id', organizationId).eq('id', id).maybeSingle()

  return data ? { ...data, width_in: Number(data.width_in), height_in: Number(data.height_in) } : null
}

/** Names of people, for lists. */
export const peopleNames = async (ids: string[]) => {
  const unique = [...new Set(ids.filter(Boolean))]

  if (!unique.length) return new Map<string, string>()
  const { data } = await db().from('users').select('user_id, name, email').in('user_id', unique)

  return new Map<string, string>((data || []).map((row: any) => [row.user_id, row.name || row.email || 'Someone']))
}

// ---------------------------------------------------------------------------
// The signed-in person
// ---------------------------------------------------------------------------

/** The person's printing rights: print and manage by location, templates company-wide. Null without printing.view. */
export const printingRights = async () => {
  const { tenantPermissionOrNull } = await import('@/lib/forgeLotoServer')
  const context = await tenantPermissionOrNull('printing.view')

  if (!context) return null
  const organizationId = context.activeOrganization.id as string
  const userId = context.user.id as string

  const [print, manage] = await Promise.all([
    grantFor(organizationId, userId, context.access, 'printing.print'),
    grantFor(organizationId, userId, context.access, 'printing.manage')
  ])

  return {
    organizationId,
    userId,
    print,
    manage,
    templates: context.access.effective.some(item => item.permissionKey === 'printing.templates' && item.allowed)
  }
}

export type PrintingRights = NonNullable<Awaited<ReturnType<typeof printingRights>>>

/** Where the person can print: printing.print or printing.manage locations together. */
export const printGrant = (who: Pick<PrintingRights, 'print' | 'manage'>): Grant | null => {
  if (!who.print && !who.manage) return null
  if (who.print?.locations === null || who.manage?.locations === null) return { locations: null }

  return { locations: [...new Set([...(who.print?.locations || []), ...(who.manage?.locations || [])])] }
}

// ---------------------------------------------------------------------------
// Slice 32c: print batches
// ---------------------------------------------------------------------------

export type PrintBatch = {
  id: string
  printer_id: string | null
  location_id: string | null
  name: string
  source_module: string | null
  record_type: string | null
  copies_per_item: number
  stop_on_fail: boolean
  total_jobs: number
  completed_jobs: number
  failed_jobs: number
  cancelled_jobs: number
  status: string
  requested_by: string | null
  created_at: string
  finished_at: string | null
}

export const BATCH_COLUMNS =
  'id, printer_id, location_id, name, source_module, record_type, copies_per_item, stop_on_fail, total_jobs, completed_jobs, failed_jobs, cancelled_jobs, status, requested_by, created_at, finished_at'

/** Batches the person may see: their own, plus every batch at the locations printing.manage reaches. */
export const visibleBatchesQuery = (organizationId: string, userId: string, manage: Grant | null) => {
  const query = db().from('forge_print_batches').select(BATCH_COLUMNS).eq('organization_id', organizationId)

  if (manage?.locations === null) return query
  if (manage?.locations?.length) return query.or(`requested_by.eq.${userId},location_id.in.(${manage.locations.join(',')})`)

  return query.eq('requested_by', userId)
}

export const loadBatch = async (organizationId: string, id: string): Promise<PrintBatch | null> => {
  const { data } = await db().from('forge_print_batches').select(BATCH_COLUMNS).eq('organization_id', organizationId).eq('id', id).maybeSingle()

  return data || null
}
