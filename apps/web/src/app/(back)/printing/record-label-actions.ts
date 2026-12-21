'use server'

import { revalidatePath } from 'next/cache'

import { writeForgeAudit } from '@/lib/forgeAudit'
import type { LabelField, LabelLayout } from '@/lib/forgeLabelRender'
import { normalizeFields, normalizeLayout } from '@/lib/forgeLabelRender'
import { isUuid } from '@/lib/forgeLabelRules'
import { listMedia } from '@/lib/forgeLabels'
import { addJobEvent, createPrintJob, listPrinters, loadPrinter, printGrant, printingDb, printingRights, reaches } from '@/lib/forgePrinting'
import { cleanCopies, printerAvailable } from '@/lib/forgePrintingRules'
import { cleanSize, cleanValues, includedValues, MAX_BATCH, PRINT_MODULES, recordLayout } from '@/lib/forgeRecordLabels'

/**
 * Port slice 32c: the Print label dialog's server side (1.0's ForgePrintDialog with createPrintJob and
 * createPrintBatch). A module passes a record's display values (its title, details and QR link); this prints them on
 * the standard label, or into a published template, at a printer the person can print to. Several records make a
 * batch: one job per label.
 */

export type DialogPrinter = { id: string; name: string; note: string | null; isDefault: boolean; dpi: number; mediaProfileId: string | null }
export type DialogStock = { id: string; name: string; widthIn: number; heightIn: number }
export type DialogTemplate = { id: string; name: string; category: string; widthIn: number; heightIn: number; dpi: number; layout: LabelLayout; fields: LabelField[] }

export type DialogOptions =
  | { ok: false; error: string }
  | { ok: true; printers: DialogPrinter[]; stock: DialogStock[]; templates: DialogTemplate[] }

/** What the dialog offers this person: their printers (default first), label stock and published templates. */
export const printDialogOptions = async (): Promise<DialogOptions> => {
  const who = await printingRights()
  const grant = who ? printGrant(who) : null

  if (!who || !grant) return { ok: false, error: 'You don’t print labels here.' }
  const now = Date.now()

  const [printers, media, { data: templates }] = await Promise.all([
    listPrinters(who.organizationId, grant, true),
    listMedia(who.organizationId, false),
    printingDb()
      .from('forge_label_templates')
      .select('id, name, category')
      .eq('organization_id', who.organizationId)
      .eq('enabled', true)
      .is('archived_at', null)
      .order('category')
      .order('name')
  ])

  const templateIds = (templates || []).map((row: any) => row.id)

  const { data: versions } = templateIds.length
    ? await printingDb()
        .from('forge_label_template_versions')
        .select('template_id, width_in, height_in, dpi, layout, fields')
        .eq('organization_id', who.organizationId)
        .eq('status', 'published')
        .in('template_id', templateIds)
    : { data: [] }

  return {
    ok: true,
    printers: printers
      .filter(printer => printer.bridge_id)
      .map(printer => ({
        id: printer.id,
        name: printer.display_name || printer.name,
        note: printerAvailable(printer, printer.bridge, now).reason,
        isDefault: printer.is_default,
        dpi: printer.dpi,
        mediaProfileId: printer.media_profile_id
      }))
      .sort((a, b) => Number(b.isDefault) - Number(a.isDefault)),
    stock: media.map(item => ({ id: item.id, name: item.name, widthIn: Number(item.width_in), heightIn: Number(item.height_in) })),
    templates: (templates || []).flatMap((row: any) => {
      const version = (versions || []).find((item: any) => item.template_id === row.id)
      const layout = version ? normalizeLayout(version.layout) : null

      // HTML templates print in 32d.
      if (!version || !layout || layout.kind === 'HTML') return []

      return [
        {
          id: row.id,
          name: row.name,
          category: row.category,
          widthIn: Number(version.width_in),
          heightIn: Number(version.height_in),
          dpi: version.dpi,
          layout,
          fields: normalizeFields(version.fields)
        }
      ]
    })
  }
}

type Result = { error?: string; message?: string; jobId?: string; batchId?: string; warning?: string; failed?: string[] }

/**
 * Prints one record's label, or a batch (one label per record, in order from "start at"). The standard label uses the
 * size chosen; a template prints at its own size.
 */
export const printRecordLabels = async (input: Record<string, unknown>): Promise<Result> => {
  const who = await printingRights()

  if (!who || !printGrant(who)) return { error: 'You don’t print labels here.' }
  const printerId = String(input.printerId || '')
  const printer = isUuid(printerId) ? await loadPrinter(who.organizationId, printerId) : null

  if (!printer || !printer.enabled || !printer.bridge_id) return { error: 'Choose a published printer.' }
  if (!reaches(who.print, printer.location_id) && !reaches(who.manage, printer.location_id)) return { error: 'You can’t print to that printer.' }
  const moduleKey = String(input.module || '')

  if (!PRINT_MODULES[moduleKey]) return { error: 'This label can’t print from here.' }
  const recordType = String(input.recordType || '').slice(0, 64) || null
  const rawItems = Array.isArray(input.items) ? input.items : []
  const startAt = Math.max(1, Math.floor(Number(input.startAt) || 1))

  const items = rawItems.slice(0, MAX_BATCH).map((raw, index) => {
    const row = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>

    return {
      index: index + 1,
      recordId: typeof row.recordId === 'string' ? row.recordId.slice(0, 200) : null,
      title: typeof row.title === 'string' ? row.title.slice(0, 300) : '',
      values: cleanValues(row.values)
    }
  })

  const run = items.filter(item => item.index >= startAt)

  if (!run.length) return { error: 'Nothing to print.' }
  if (rawItems.length > MAX_BATCH) return { error: `Print at most ${MAX_BATCH} labels at once.` }
  const included = Array.isArray(input.included) ? input.included.filter((key): key is string => typeof key === 'string').slice(0, 60) : []
  const copies = cleanCopies(input.copies)

  // The label: a published template, or the standard label at the size chosen.
  let template: { id: string; name: string; versionId: string; version: number; widthIn: number; heightIn: number; dpi: number; layout: LabelLayout; fields: LabelField[] } | null = null

  if (input.templateId) {
    const templateId = String(input.templateId)

    const { data: row } = isUuid(templateId)
      ? await printingDb().from('forge_label_templates').select('id, name, enabled, archived_at').eq('organization_id', who.organizationId).eq('id', templateId).maybeSingle()
      : { data: null }

    const { data: version } = row
      ? await printingDb().from('forge_label_template_versions').select('id, version, width_in, height_in, dpi, layout, fields').eq('template_id', row.id).eq('status', 'published').maybeSingle()
      : { data: null }

    if (!row || !row.enabled || row.archived_at || !version) return { error: 'That template can’t print.' }
    template = {
      id: row.id,
      name: row.name,
      versionId: version.id,
      version: version.version,
      widthIn: Number(version.width_in),
      heightIn: Number(version.height_in),
      dpi: version.dpi,
      layout: normalizeLayout(version.layout),
      fields: normalizeFields(version.fields)
    }
  }

  const size = template ? { widthIn: template.widthIn, heightIn: template.heightIn } : cleanSize(input.widthIn, input.heightIn)

  if (!size) return { error: 'Choose a label size between 0.5 and 12 inches.' }
  const qrScale = Number(input.qrScale) || 1
  const textScale = Number(input.textScale) || 1
  const moduleName = PRINT_MODULES[moduleKey]
  let batchId: string | null = null

  if (items.length > 1) {
    const { data: batch, error } = await printingDb()
      .from('forge_print_batches')
      .insert({
        organization_id: who.organizationId,
        printer_id: printer.id,
        location_id: printer.location_id,
        name: `${run.length} ${moduleName} labels`,
        source_module: moduleKey,
        record_type: recordType,
        copies_per_item: copies,
        stop_on_fail: input.stopOnFail === true,
        requested_by: who.userId
      })
      .select('id')
      .single()

    if (error) return { error: 'Unable to start the batch. Try again.' }
    batchId = batch.id
  }

  const failed: string[] = []
  let firstJob: string | null = null

  for (const item of run) {
    const values = includedValues(item.values, included, item.title || moduleName)

    const result = await createPrintJob({
      organizationId: who.organizationId,
      userId: who.userId,
      printer,
      labelName: (values.title || values.name || item.title || moduleName + ' label').slice(0, 300),
      layout: template ? template.layout : recordLayout(values, { module: moduleName, qrScale, textScale }),
      fields: template ? template.fields : [],

      // A template fills its fields and placeholders from the record; the standard label is laid out already.
      entered: template ? values : {},
      recordedValues: template ? undefined : values,
      widthIn: size.widthIn,
      heightIn: size.heightIn,
      dpi: template?.dpi,
      copies,
      templateId: template?.id ?? null,
      templateVersionId: template?.versionId ?? null,
      templateVersion: template?.version ?? null,
      sourceModule: moduleKey,
      sourceRecordId: item.recordId,
      recordType,
      batchId,
      batchIndex: batchId ? item.index : null
    })

    if (result.error !== null) failed.push(`${item.title || 'Label ' + item.index}: ${result.error}`)
    else firstJob = firstJob || result.id
  }

  if (batchId && !firstJob) {
    await printingDb().from('forge_print_batches').delete().eq('id', batchId)

    return { error: 'No label could be queued. ' + failed.slice(0, 3).join(' ') }
  }

  if (!firstJob) return { error: failed[0]?.replace(/^[^:]*: /, '') || 'Unable to queue the label.' }
  await writeForgeAudit({
    actorUserId: who.userId,
    organizationId: who.organizationId,
    action: batchId ? 'print_batch.created' : 'print_job.created',
    entityType: batchId ? 'print_batch' : 'print_job',
    entityId: (batchId || firstJob) as string,
    afterValue: { module: moduleKey, record_type: recordType, labels: run.length - failed.length, copies, printer: printer.display_name || printer.name }
  })
  revalidatePath('/printing', 'layout')
  const availability = printerAvailable(printer, printer.bridge)

  return {
    jobId: batchId ? undefined : firstJob,
    batchId: batchId || undefined,
    failed: failed.length ? failed : undefined,
    message: batchId ? `${run.length - failed.length} labels sent to ${printer.display_name || printer.name}.` : `Sent to ${printer.display_name || printer.name}.`,
    warning: availability.reason || undefined
  }
}

/** Cancels a batch's labels that haven't printed; the person who sent it, or printing.manage where it prints. */
export const cancelBatch = async (batchId: string): Promise<Result> => {
  const who = await printingRights()

  if (!who || !isUuid(batchId)) return { error: "That batch wasn't found." }
  const { data: batch } = await printingDb().from('forge_print_batches').select('id, requested_by, location_id').eq('organization_id', who.organizationId).eq('id', batchId).maybeSingle()

  if (!batch || (batch.requested_by !== who.userId && !reaches(who.manage, batch.location_id))) return { error: "That batch wasn't found." }

  const { data: jobs } = await printingDb()
    .from('forge_print_jobs')
    .update({ status: 'CANCELLED', cancelled_by: who.userId, cancel_reason: 'The batch was cancelled.' })
    .eq('batch_id', batch.id)
    .in('status', ['CREATED', 'RENDERING', 'QUEUED', 'BRIDGE_ASSIGNED'])
    .select('id')

  for (const job of jobs || []) await addJobEvent(who.organizationId, job.id, { event: 'job.cancelled', status: 'CANCELLED', message: 'The batch was cancelled.', source: 'user', actorUserId: who.userId })
  await writeForgeAudit({ actorUserId: who.userId, organizationId: who.organizationId, action: 'print_batch.cancelled', entityType: 'print_batch', entityId: batch.id, afterValue: { cancelled: (jobs || []).length } })
  revalidatePath('/printing', 'layout')

  return { message: (jobs || []).length ? `${(jobs || []).length} labels cancelled. Labels the bridge already had may still print.` : 'Nothing left to cancel.' }
}
