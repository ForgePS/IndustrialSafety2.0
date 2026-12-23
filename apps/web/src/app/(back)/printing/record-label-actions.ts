'use server'

import { revalidatePath } from 'next/cache'

import { writeForgeAudit } from '@/lib/forgeAudit'
import type { LabelField, LabelLayout } from '@/lib/forgeLabelRender'
import { normalizeFields, normalizeLayout } from '@/lib/forgeLabelRender'
import { isUuid } from '@/lib/forgeLabelRules'
import { listMedia } from '@/lib/forgeLabels'
import { addJobEvent, createPrintJob, printGrant, printingDb, printingRights, reaches } from '@/lib/forgePrinting'
import { cleanCopies, isDirectPrinter, printerAvailable } from '@/lib/forgePrintingRules'
import type { Destinations } from '@/lib/forgePrintRouting'
import { destinations, directRun, printerName, resolveDestination } from '@/lib/forgePrintRouting'
import type { DirectRun } from '@/lib/forgePrintRoutingRules'
import { cleanSize, cleanValues, includedValues, MAX_BATCH, PRINT_MODULES, recordLayout, sharedPlace } from '@/lib/forgeRecordLabels'

/**
 * Port slice 32c: the Print label dialog's server side (1.0's ForgePrintDialog with createPrintJob and
 * createPrintBatch). A module passes a record's display values (its title, details and QR link); this prints them on
 * the standard label, or into a published template, at a printer the person can print to. Several records make a
 * batch: one job per label.
 */

export type DialogStock = { id: string; name: string; widthIn: number; heightIn: number }
export type DialogTemplate = { id: string; name: string; category: string; widthIn: number; heightIn: number; dpi: number; layout: LabelLayout; fields: LabelField[] }

export type DialogOptions =
  | { ok: false; error: string }
  | ({ ok: true; stock: DialogStock[]; templates: DialogTemplate[] } & Destinations)

/** What the dialog offers this person: their printers (default first), label stock and published templates. */
export const printDialogOptions = async (): Promise<DialogOptions> => {
  const who = await printingRights()

  if (!who || !printGrant(who)) return { ok: false, error: 'You don’t print labels here.' }

  const [places, media, { data: templates }] = await Promise.all([
    destinations(who),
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
    ...places,
    stock: media.map(item => ({ id: item.id, name: item.name, widthIn: Number(item.width_in), heightIn: Number(item.height_in) })),
    templates: (templates || []).flatMap((row: any) => {
      const version = (versions || []).find((item: any) => item.template_id === row.id)
      const layout = version ? normalizeLayout(version.layout) : null

      if (!version || !layout) return []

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

type Result = { error?: string; message?: string; jobId?: string; batchId?: string; warning?: string; failed?: string[]; direct?: DirectRun }

export type RoutePreview =
  | { ok: false; error: string }
  | { ok: true; printerId: string; printerName: string; reason: string | null; note: string | null; direct: boolean; savedId: string | null; offer: { id: string; name: string } | null }

/** Slice 32d: the printer a choice ends up at, shown before printing: a group's, routing's, or a fallback's. */
export const previewRoute = async (input: Record<string, unknown>): Promise<RoutePreview> => {
  const who = await printingRights()

  if (!who) return { ok: false, error: 'You don’t print labels here.' }
  const text = (value: unknown) => (typeof value === 'string' && value ? value.slice(0, 64) : null)

  const place = await resolveDestination(
    who,
    input.target,
    { module: text(input.module), recordType: text(input.recordType), locationId: text(input.locationId), divisionId: text(input.divisionId) },
    input.acceptFallback === true
  )

  if (place.error !== null) return { ok: false, error: place.error }
  const { printer } = place

  return {
    ok: true,
    printerId: printer.id,
    printerName: printerName(printer),
    reason: place.reason,
    note: printerAvailable(printer, printer.bridge).reason,
    direct: isDirectPrinter(printer),
    savedId: isDirectPrinter(printer) ? printer.bluetooth_saved_id : null,
    offer: place.offer ? { id: place.offer.id, name: printerName(place.offer) } : null
  }
}

/**
 * Prints one record's label, or a batch (one label per record, in order from "start at"). The standard label uses the
 * size chosen; a template prints at its own size.
 */
export const printRecordLabels = async (input: Record<string, unknown>): Promise<Result> => {
  const who = await printingRights()

  if (!who || !printGrant(who)) return { error: 'You don’t print labels here.' }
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
      values: cleanValues(row.values),
      locationId: isUuid(row.locationId) ? String(row.locationId) : undefined,
      divisionId: isUuid(row.divisionId) ? String(row.divisionId) : undefined
    }
  })

  const run = items.filter(item => item.index >= startAt)

  if (!run.length) return { error: 'Nothing to print.' }
  if (rawItems.length > MAX_BATCH) return { error: `Print at most ${MAX_BATCH} labels at once.` }

  // Slice 32d: the printer chosen, one of a group's, or the one routing picks. One batch goes to one printer.
  const place = await resolveDestination(who, input.target, { module: moduleKey, recordType, ...sharedPlace(items) }, input.acceptFallback === true)

  if (place.error !== null) return { error: place.error }
  const { printer } = place

  if (printer.id !== input.expectedPrinterId) return { error: `These labels now go to ${printerName(printer)}. Check the printer, then print again.` }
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
  const jobIds: string[] = []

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
    else jobIds.push(result.id)
  }

  const firstJob = jobIds[0] || null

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
    afterValue: { module: moduleKey, record_type: recordType, labels: run.length - failed.length, copies, printer: printerName(printer), routing_rule: place.ruleId, printer_group: place.groupId, instead_of: place.insteadOf }
  })
  revalidatePath('/printing', 'layout')
  const availability = printerAvailable(printer, printer.bridge)

  return {
    jobId: batchId ? undefined : firstJob,
    batchId: batchId || undefined,
    failed: failed.length ? failed : undefined,
    direct: directRun(printer, jobIds, copies),
    message: batchId ? `${run.length - failed.length} labels sent to ${printerName(printer)}.` : `Sent to ${printerName(printer)}.`,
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
