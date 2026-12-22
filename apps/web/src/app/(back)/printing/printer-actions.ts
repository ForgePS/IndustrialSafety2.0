'use server'

import { randomBytes, randomUUID } from 'node:crypto'

import { revalidatePath } from 'next/cache'

import { writeForgeAudit } from '@/lib/forgeAudit'
import { loadMedia, loadTemplate, pickVersion } from '@/lib/forgeLabels'
import { isUuid } from '@/lib/forgeLabelRules'
import type { PrintingRights } from '@/lib/forgePrinting'
import { addJobEvent, byteaToBuffer, canSeeJob, createPrintJob, loadBridge, loadJob, loadPrinter, printingDb, printingRights, reaches, sha256Hex } from '@/lib/forgePrinting'
import { canCancel, cleanCopies, PAIRING_MINUTES, pairingCode, printerAvailable, takesJobs, testLayout } from '@/lib/forgePrintingRules'
import { directRun, printerName, resolveDestination } from '@/lib/forgePrintRouting'
import type { DirectRun } from '@/lib/forgePrintRoutingRules'

/**
 * Port slice 32b: printer bridges, printers and print jobs. Each action finds the person's rights again: printing.manage
 * at the bridge's or printer's location to change them, printing.print there to print, and a job's own requester or
 * printing.manage at its location to cancel or reprint it.
 */

type Result = { error?: string; message?: string; id?: string; code?: string; expiresAt?: string; warning?: string; direct?: DirectRun }

const NO_RIGHT = 'You do not have permission to do that here.'

const db = printingDb

const audit = (who: PrintingRights, action: string, entityType: string, entityId: string, afterValue: Record<string, unknown> | null) =>
  writeForgeAudit({ actorUserId: who.userId, organizationId: who.organizationId, action, entityType, entityId, afterValue })

const refresh = () => revalidatePath('/printing', 'layout')

const text = (value: unknown, max: number) => (typeof value === 'string' ? value.trim().slice(0, max) : '')

const locationOf = async (who: PrintingRights, value: unknown) => {
  if (!value) return { id: null as string | null, error: null }
  if (!isUuid(value)) return { id: null, error: 'Choose a location.' }
  const { data } = await db().from('locations').select('id').eq('organization_id', who.organizationId).eq('id', value).maybeSingle()

  return data ? { id: data.id as string, error: null } : { id: null, error: 'Choose a location.' }
}

// ---------------------------------------------------------------------------
// Bridges
// ---------------------------------------------------------------------------

/** A bridge waiting to pair, and its pairing code (shown once, good for 10 minutes and once). */
export const createPairingCode = async (input: Record<string, unknown>): Promise<Result> => {
  const who = await printingRights()

  if (!who?.manage) return { error: NO_RIGHT }
  const location = await locationOf(who, input.locationId)

  if (location.error) return { error: location.error }
  if (!reaches(who.manage, location.id)) return { error: location.id ? NO_RIGHT : 'Choose the location the bridge serves.' }
  const id = randomUUID()

  const { error } = await db()
    .from('forge_printer_bridges')
    .insert({ id, organization_id: who.organizationId, location_id: location.id, name: text(input.name, 200) || 'Printer Bridge', device_id: 'pending:' + id, status: 'PAIRING', created_by: who.userId })

  if (error) return { error: 'Unable to start pairing. Try again.' }

  // A fresh code, different from any other open one.
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const code = pairingCode(randomBytes(4))
    const expiresAt = new Date(Date.now() + PAIRING_MINUTES * 60 * 1000).toISOString()

    const { error: codeError } = await db()
      .from('forge_bridge_pairing_codes')
      .insert({ organization_id: who.organizationId, bridge_id: id, code_hash: sha256Hex(code), expires_at: expiresAt, created_by: who.userId })

    if (!codeError) {
      await audit(who, 'printer_bridge.pairing_started', 'printer_bridge', id, { location_id: location.id })
      refresh()

      return { id, code, expiresAt, message: 'Pairing code ready.' }
    }
  }

  await db().from('forge_printer_bridges').delete().eq('id', id)

  return { error: 'Unable to make a pairing code. Try again.' }
}

/** A new code for a bridge that hasn't paired yet, or one being paired again. */
export const renewPairingCode = async (bridgeId: string): Promise<Result> => {
  const who = await printingRights()
  const bridge = who && isUuid(bridgeId) ? await loadBridge(who.organizationId, bridgeId) : null

  if (!who || !bridge || !reaches(who.manage, bridge.location_id)) return { error: NO_RIGHT }
  await db().from('forge_bridge_pairing_codes').update({ consumed_at: new Date().toISOString() }).eq('bridge_id', bridge.id).is('consumed_at', null)

  for (let attempt = 0; attempt < 5; attempt += 1) {
    const code = pairingCode(randomBytes(4))
    const expiresAt = new Date(Date.now() + PAIRING_MINUTES * 60 * 1000).toISOString()

    const { error } = await db()
      .from('forge_bridge_pairing_codes')
      .insert({ organization_id: who.organizationId, bridge_id: bridge.id, code_hash: sha256Hex(code), expires_at: expiresAt, created_by: who.userId })

    if (!error) {
      await audit(who, 'printer_bridge.pairing_code', 'printer_bridge', bridge.id, null)
      refresh()

      return { id: bridge.id, code, expiresAt, message: 'New pairing code ready.' }
    }
  }

  return { error: 'Unable to make a pairing code. Try again.' }
}

export const updateBridge = async (bridgeId: string, input: Record<string, unknown>): Promise<Result> => {
  const who = await printingRights()
  const bridge = who && isUuid(bridgeId) ? await loadBridge(who.organizationId, bridgeId) : null

  if (!who || !bridge || !reaches(who.manage, bridge.location_id)) return { error: NO_RIGHT }
  const location = await locationOf(who, input.locationId)

  if (location.error) return { error: location.error }
  if (!reaches(who.manage, location.id)) return { error: NO_RIGHT }
  const enabled = input.enabled !== false
  const name = text(input.name, 200)

  if (!name) return { error: 'Give the bridge a name.' }
  const status = !enabled ? 'DISABLED' : bridge.status === 'DISABLED' ? 'OFFLINE' : bridge.status
  const { error } = await db().from('forge_printer_bridges').update({ name, location_id: location.id, enabled, status }).eq('id', bridge.id)

  if (error) return { error: 'Unable to save the bridge.' }
  await audit(who, 'printer_bridge.updated', 'printer_bridge', bridge.id, { name, location_id: location.id, enabled })
  refresh()

  return { message: enabled ? 'Bridge saved.' : 'Bridge turned off. It can’t collect jobs until it’s turned on.' }
}

/** Removes a bridge: its token stops working, its printers are archived and its waiting jobs cancelled. */
export const removeBridge = async (bridgeId: string): Promise<Result> => {
  const who = await printingRights()
  const bridge = who && isUuid(bridgeId) ? await loadBridge(who.organizationId, bridgeId) : null

  if (!who || !bridge || !reaches(who.manage, bridge.location_id)) return { error: NO_RIGHT }
  const now = new Date().toISOString()

  const { error } = await db()
    .from('forge_printer_bridges')
    .update({ archived_at: now, enabled: false, status: 'DISABLED', access_token_hash: null, device_id: 'removed:' + bridge.id })
    .eq('id', bridge.id)

  if (error) return { error: 'Unable to remove the bridge.' }
  await db().from('forge_bridge_pairing_codes').update({ consumed_at: now }).eq('bridge_id', bridge.id).is('consumed_at', null)
  await db().from('forge_printers').update({ archived_at: now, enabled: false, is_default: false }).eq('bridge_id', bridge.id).is('archived_at', null)

  const { data: waiting } = await db()
    .from('forge_print_jobs')
    .update({ status: 'CANCELLED', cancelled_by: who.userId, cancel_reason: 'The bridge was removed.' })
    .eq('bridge_id', bridge.id)
    .in('status', ['QUEUED', 'BRIDGE_ASSIGNED', 'DELIVERING'])
    .select('id')

  for (const job of waiting || []) await addJobEvent(who.organizationId, job.id, { event: 'job.cancelled', status: 'CANCELLED', message: 'The bridge was removed.', source: 'user', actorUserId: who.userId })
  await audit(who, 'printer_bridge.removed', 'printer_bridge', bridge.id, { name: bridge.name })
  refresh()

  return { message: 'Bridge removed. Its printers are archived.' }
}

// ---------------------------------------------------------------------------
// Printers
// ---------------------------------------------------------------------------

export const updatePrinter = async (printerId: string, input: Record<string, unknown>): Promise<Result> => {
  const who = await printingRights()
  const printer = who && isUuid(printerId) ? await loadPrinter(who.organizationId, printerId) : null

  if (!who || !printer || !reaches(who.manage, printer.location_id)) return { error: NO_RIGHT }
  const location = await locationOf(who, input.locationId)

  if (location.error) return { error: location.error }
  if (!reaches(who.manage, location.id)) return { error: NO_RIGHT }
  const mediaId = input.mediaProfileId ? String(input.mediaProfileId) : null

  if (mediaId && (!isUuid(mediaId) || !(await loadMedia(who.organizationId, mediaId)))) return { error: 'Choose a media profile.' }
  const fallbackId = input.fallbackPrinterId ? String(input.fallbackPrinterId) : null

  // The fallback (1.0's) is another printer this person manages; people are offered it when this one can't print.
  if (fallbackId) {
    const fallback = isUuid(fallbackId) && fallbackId !== printer.id ? await loadPrinter(who.organizationId, fallbackId) : null

    if (!fallback || (fallbackId !== printer.fallback_printer_id && !reaches(who.manage, fallback.location_id))) return { error: 'Choose another printer as the fallback.' }
  }

  const enabled = input.enabled === true
  const isDefault = enabled && input.isDefault === true

  const patch = {
    display_name: text(input.displayName, 300) || null,
    location_id: location.id,
    media_profile_id: mediaId,
    enabled,
    is_default: isDefault,
    fallback_printer_id: fallbackId
  }

  // One default printer per location.
  if (isDefault) {
    let others = db().from('forge_printers').update({ is_default: false }).eq('organization_id', who.organizationId).eq('is_default', true).neq('id', printer.id)

    others = location.id ? others.eq('location_id', location.id) : others.is('location_id', null)
    await others
  }

  const { error } = await db().from('forge_printers').update(patch).eq('id', printer.id)

  if (error) return { error: 'Unable to save the printer.' }
  await audit(who, 'printer.updated', 'printer', printer.id, patch)
  refresh()

  return { message: enabled ? 'Printer saved. People at its location can print to it.' : 'Printer saved. It isn’t published, so no one can print to it.' }
}

export const archivePrinter = async (printerId: string): Promise<Result> => {
  const who = await printingRights()
  const printer = who && isUuid(printerId) ? await loadPrinter(who.organizationId, printerId) : null

  if (!who || !printer || !reaches(who.manage, printer.location_id)) return { error: NO_RIGHT }
  const { error } = await db().from('forge_printers').update({ archived_at: new Date().toISOString(), enabled: false, is_default: false }).eq('id', printer.id)

  if (error) return { error: 'Unable to remove the printer.' }
  await audit(who, 'printer.archived', 'printer', printer.id, null)
  refresh()

  return { message: 'Printer removed. If its bridge still sees it, it comes back unpublished.' }
}

/** 1.0's test print: a small label with the printer's name and the time, at its media's size (2 × 1 in otherwise). */
export const testPrint = async (printerId: string): Promise<Result> => {
  const who = await printingRights()
  const printer = who && isUuid(printerId) ? await loadPrinter(who.organizationId, printerId) : null

  if (!who || !printer || !reaches(who.manage, printer.location_id)) return { error: NO_RIGHT }
  const media = printer.media_profile_id ? await loadMedia(who.organizationId, printer.media_profile_id) : null


  // Test prints go even to unpublished printers, so a new printer can be checked before people use it.
  const result = await createPrintJob({
    organizationId: who.organizationId,
    userId: who.userId,
    printer,
    labelName: 'Test print',
    layout: testLayout(printer.display_name || printer.name),
    fields: [],
    entered: {},
    widthIn: media?.width_in ?? 2,
    heightIn: media?.height_in ?? 1,
    copies: 1,
    isTest: true
  })

  if (result.error !== null) return { error: result.error }
  refresh()

  const direct = directRun(printer, [result.id], 1)

  if (direct) return { id: result.id, direct }

  return { id: result.id, message: printer.enabled ? 'Test print queued.' : 'Test print queued. The printer isn’t published, so it waits until it is.' }
}

// ---------------------------------------------------------------------------
// Printing and jobs
// ---------------------------------------------------------------------------

/** Prints a template's published version (or a chosen version, for people who manage templates) to a printer. */
export const printToPrinter = async (input: Record<string, unknown>): Promise<Result> => {
  const who = await printingRights()

  if (!who || (!who.print && !who.manage)) return { error: NO_RIGHT }
  const templateId = String(input.templateId || '')

  if (!isUuid(templateId)) return { error: "That template wasn't found." }

  // Slice 32d: the printer chosen, one of a group's, or the one routing picks.
  const [loaded, place] = await Promise.all([loadTemplate(who.organizationId, templateId), resolveDestination(who, input.target, {}, input.acceptFallback === true)])

  if (!loaded || loaded.template.archived_at || !loaded.template.enabled) return { error: "That template can't print." }
  if (place.error !== null) return { error: place.error }
  const { printer } = place

  if (printer.id !== input.expectedPrinterId) return { error: `This label now goes to ${printerName(printer)}. Check the printer, then print again.` }
  const asked = typeof input.version === 'string' && input.version && who.templates ? input.version : null
  const version = asked ? pickVersion(loaded, asked) : loaded.published

  if (!version) return { error: 'This template has no published version.' }

  const entered = Object.fromEntries(
    Object.entries((input.values && typeof input.values === 'object' ? input.values : {}) as Record<string, unknown>).map(([key, value]) => [key.slice(0, 120), String(value ?? '').slice(0, 4000)])
  )

  const result = await createPrintJob({
    organizationId: who.organizationId,
    userId: who.userId,
    printer,
    labelName: loaded.template.name,
    layout: version.layout,
    fields: version.fields,
    entered,
    widthIn: version.width_in,
    heightIn: version.height_in,
    dpi: version.dpi,
    copies: cleanCopies(input.copies),
    templateId: loaded.template.id,
    templateVersionId: version.id,
    templateVersion: version.version
  })

  if (result.error !== null) return { error: result.error }
  const availability = printerAvailable(printer, printer.bridge)

  refresh()
  const direct = directRun(printer, [result.id], cleanCopies(input.copies))

  if (direct) return { id: result.id, direct }

  return { id: result.id, message: 'Sent to ' + printerName(printer) + '.', warning: availability.reason || undefined }
}

const jobFor = async (who: PrintingRights, jobId: string) => {
  const job = isUuid(jobId) ? await loadJob(who.organizationId, jobId) : null

  return job && canSeeJob(job, who.userId, who.manage) ? job : null
}

export const cancelJob = async (jobId: string, reason: string): Promise<Result> => {
  const who = await printingRights()
  const job = who ? await jobFor(who, jobId) : null

  if (!who || !job) return { error: "That print job wasn't found." }
  if (!canCancel(job.status)) return { error: 'This job is finished, so it can’t be cancelled.' }
  const why = text(reason, 1000) || null

  const { error } = await db()
    .from('forge_print_jobs')
    .update({ status: 'CANCELLED', cancelled_by: who.userId, cancel_reason: why })
    .eq('id', job.id)
    .eq('status', job.status)

  if (error) return { error: 'This job changed while you were looking. Refresh and try again.' }
  await addJobEvent(who.organizationId, job.id, { event: 'job.cancelled', status: 'CANCELLED', message: why, source: 'user', actorUserId: who.userId })
  refresh()

  return { message: 'Print job cancelled. If the bridge already had it, the label may still print.' }
}

/** Prints the same label again, exactly as it was, to the same printer or another; a printed label needs a reason. */
export const reprintJob = async (jobId: string, input: Record<string, unknown>): Promise<Result> => {
  const who = await printingRights()
  const job = who ? await jobFor(who, jobId) : null

  if (!who || !job) return { error: "That print job wasn't found." }
  const reason = text(input.reason, 1000)

  if (['COMPLETED', 'SENT_TO_PRINTER'].includes(job.status) && !reason) return { error: 'Say why this label is printed again.' }
  const printerId = isUuid(input.printerId) ? String(input.printerId) : job.printer_id
  const printer = printerId ? await loadPrinter(who.organizationId, printerId) : null

  if (!printer || !printer.enabled || !takesJobs(printer)) return { error: 'Choose a published printer.' }
  if (!reaches(who.print, printer.location_id) && !reaches(who.manage, printer.location_id)) return { error: 'You can’t print to that printer.' }
  const { data: artifact } = await db().from('forge_print_job_artifacts').select('bytes, content_type').eq('job_id', job.id).maybeSingle()

  if (!artifact) return { error: 'This job’s label is no longer kept, so it can’t be reprinted. Print it again from its template.' }
  const bytes = byteaToBuffer(artifact.bytes)
  const { data: full } = await db().from('forge_print_jobs').select('template_version_id, orientation').eq('id', job.id).single()

  const { data: created, error } = await db()
    .from('forge_print_jobs')
    .insert({
      organization_id: who.organizationId,
      printer_id: printer.id,
      bridge_id: printer.bridge_id,
      location_id: printer.location_id,
      template_id: job.template_id,
      template_version_id: full?.template_version_id ?? null,
      template_version: job.template_version,
      label_name: job.label_name,
      field_values: job.field_values || {},
      width_in: job.width_in,
      height_in: job.height_in,
      dpi: job.dpi,
      copies: cleanCopies(input.copies ?? job.copies),
      orientation: full?.orientation || 'AUTO',
      artifact_type: 'PNG',
      artifact_sha256: sha256Hex(bytes),
      is_test: job.is_test,
      source_module: job.source_module,
      source_record_id: job.source_record_id,
      reprint_of_id: job.id,
      reprint_reason: reason || null,
      requested_by: who.userId,
      status: 'QUEUED'
    })
    .select('id')
    .single()

  if (error) return { error: 'Unable to queue the reprint. Try again.' }

  const { error: artifactError } = await db()
    .from('forge_print_job_artifacts')
    .insert({ job_id: created.id, organization_id: who.organizationId, content_type: artifact.content_type, bytes: '\\x' + bytes.toString('hex') })

  if (artifactError) {
    await db().from('forge_print_jobs').update({ status: 'FAILED', error_message: 'The label could not be stored.' }).eq('id', created.id)

    return { error: 'Unable to queue the reprint. Try again.' }
  }

  await addJobEvent(who.organizationId, created.id, { event: 'job.reprinted', status: 'QUEUED', message: reason || null, source: 'user', actorUserId: who.userId, metadata: { reprint_of: job.id } })
  await audit(who, 'print_job.reprinted', 'print_job', created.id, { reprint_of: job.id, reason: reason || null })
  refresh()

  const direct = directRun(printer, [created.id], cleanCopies(input.copies ?? job.copies))

  return direct ? { id: created.id, direct } : { id: created.id, message: 'Reprint queued.' }
}
