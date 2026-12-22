'use server'

import { revalidatePath } from 'next/cache'

import { writeForgeAudit } from '@/lib/forgeAudit'
import { isUuid } from '@/lib/forgeLabelRules'
import type { PrintingRights } from '@/lib/forgePrinting'
import { loadPrinter, printingDb, printingRights, reaches } from '@/lib/forgePrinting'
import { FINAL_STATUSES, isDirectPrinter } from '@/lib/forgePrintingRules'
import { listGroups } from '@/lib/forgePrintRouting'
import type { DirectRun } from '@/lib/forgePrintRoutingRules'
import { cleanQuantity, cleanSupply, DIRECT_STATUSES } from '@/lib/forgePrintRoutingRules'
import { MAX_BATCH, PRINT_MODULES } from '@/lib/forgeRecordLabels'

/**
 * Port slice 32d: printer groups, routing rules, print supplies and Bluetooth printers. All need printing.manage.
 * Groups, supplies and Bluetooth printers belong to a location; a rule for the whole company needs printing.manage for
 * the whole company.
 */

type Result = { error?: string; message?: string; id?: string }

const NO_RIGHT = 'You do not have permission to do that here.'
const db = printingDb

const audit = (who: PrintingRights, action: string, entityType: string, entityId: string, afterValue: Record<string, unknown> | null) =>
  writeForgeAudit({ actorUserId: who.userId, organizationId: who.organizationId, action, entityType, entityId, afterValue })

const refresh = () => revalidatePath('/printing', 'layout')
const text = (value: unknown, max: number) => (typeof value === 'string' ? value.trim().slice(0, max) : '')
const ids = (value: unknown, max: number) => [...new Set((Array.isArray(value) ? value : []).filter(isUuid) as string[])].slice(0, max)

/** The id when it's a row of this company, null when none was given, undefined when it isn't one. */
const ownId = async (who: PrintingRights, table: 'locations' | 'divisions', value: unknown): Promise<string | null | undefined> => {
  if (!value) return null
  if (!isUuid(value)) return undefined
  const { data } = await db().from(table).select('id').eq('organization_id', who.organizationId).eq('id', value).maybeSingle()

  return data?.id
}

// ---------------------------------------------------------------------------
// Groups
// ---------------------------------------------------------------------------

export const savePrinterGroup = async (groupId: string | null, input: Record<string, unknown>): Promise<Result> => {
  const who = await printingRights()

  if (!who?.manage) return { error: NO_RIGHT }
  const existing = groupId ? (await listGroups(who.organizationId)).find(group => group.id === groupId) : null

  if (groupId && (!existing || !reaches(who.manage, existing.location_id))) return { error: NO_RIGHT }
  const name = text(input.name, 200)
  const locationId = await ownId(who, 'locations', input.locationId)
  const printerIds = ids(input.printerIds, 50)
  const enabled = input.enabled !== false

  if (!name) return { error: 'Name the group.' }
  if (locationId === undefined) return { error: 'Choose a location.' }
  if (!reaches(who.manage, locationId)) return { error: locationId ? NO_RIGHT : 'Choose the location the group is for.' }
  if (!printerIds.length) return { error: 'Add a printer to the group.' }

  for (const id of printerIds) {
    if (existing?.printerIds.includes(id)) continue
    const printer = await loadPrinter(who.organizationId, id)

    if (!printer || !reaches(who.manage, printer.location_id)) return { error: 'Choose printers you manage.' }
  }

  const { data, error } = await db().rpc('forge_printer_group_save', {
    p_organization_id: who.organizationId,
    p_group_id: groupId,
    p_name: name,
    p_location_id: locationId,
    p_enabled: enabled,
    p_printer_ids: printerIds,
    p_user_id: who.userId
  })

  if (error) return { error: 'Unable to save the group.' }
  await audit(who, groupId ? 'printer_group.updated' : 'printer_group.created', 'printer_group', data, { name, location_id: locationId, printers: printerIds, enabled })
  refresh()

  return { id: data, message: 'Group saved.' }
}

export const deletePrinterGroup = async (groupId: string): Promise<Result> => {
  const who = await printingRights()
  const group = who ? (await listGroups(who.organizationId)).find(item => item.id === groupId) : null

  if (!who || !group || !reaches(who.manage, group.location_id)) return { error: NO_RIGHT }
  const { count, error: countError } = await db().from('forge_print_routing_rules').select('id', { count: 'exact', head: true }).eq('group_id', groupId)

  if (countError) return { error: 'Unable to delete the group.' }
  if (count) return { error: 'Routing rules send labels to this group. Change them first.' }
  const { error } = await db().from('forge_printer_groups').delete().eq('organization_id', who.organizationId).eq('id', groupId)

  if (error) return { error: 'Unable to delete the group.' }
  await audit(who, 'printer_group.deleted', 'printer_group', groupId, { name: group.name })
  refresh()

  return { message: 'Group deleted.' }
}

// ---------------------------------------------------------------------------
// Routing rules
// ---------------------------------------------------------------------------

const loadRule = async (who: PrintingRights, ruleId: string) => {
  if (!isUuid(ruleId)) return null
  const { data } = await db().from('forge_print_routing_rules').select('id, name, location_id').eq('organization_id', who.organizationId).eq('id', ruleId).maybeSingle()

  return data && reaches(who.manage, data.location_id) ? data : null
}

export const saveRoutingRule = async (ruleId: string | null, input: Record<string, unknown>): Promise<Result> => {
  const who = await printingRights()

  if (!who?.manage) return { error: NO_RIGHT }
  if (ruleId && !(await loadRule(who, ruleId))) return { error: NO_RIGHT }
  const name = text(input.name, 200)
  const priority = input.priority === '' ? NaN : Number(input.priority)
  const [locationId, divisionId] = await Promise.all([ownId(who, 'locations', input.locationId), ownId(who, 'divisions', input.divisionId)])
  const moduleKey = text(input.module, 64) || null
  const target = String(input.target || '')
  const groupId = target.startsWith('group:') ? target.slice(6) : null

  if (!name) return { error: 'Name the rule.' }
  if (!Number.isInteger(priority) || priority < 0 || priority > 1000) return { error: 'The priority is a whole number from 0 to 1000.' }
  if (locationId === undefined || divisionId === undefined) return { error: 'Choose a location and division from the list.' }
  if (!reaches(who.manage, locationId)) return { error: locationId ? NO_RIGHT : 'Choose the location the rule is for.' }
  if (moduleKey && !Object.hasOwn(PRINT_MODULES, moduleKey)) return { error: 'Choose a module from the list.' }

  if (groupId) {
    const group = (await listGroups(who.organizationId)).find(item => item.id === groupId)

    if (!group || !reaches(who.manage, group.location_id)) return { error: 'Choose a group you manage.' }
  } else {
    const printer = isUuid(target) ? await loadPrinter(who.organizationId, target) : null

    if (!printer || !reaches(who.manage, printer.location_id)) return { error: 'Choose the printer or group the labels go to.' }
  }

  const row = {
    name,
    priority,
    enabled: input.enabled !== false,
    location_id: locationId,
    division_id: divisionId,
    source_module: moduleKey,
    record_type: text(input.recordType, 64) || null,
    printer_id: groupId ? null : target,
    group_id: groupId,
    updated_at: new Date().toISOString()
  }

  const query = ruleId
    ? db().from('forge_print_routing_rules').update(row).eq('organization_id', who.organizationId).eq('id', ruleId)
    : db().from('forge_print_routing_rules').insert({ ...row, organization_id: who.organizationId, created_by: who.userId })

  const { data, error } = await query.select('id').single()

  if (error) return { error: 'Unable to save the rule.' }
  await audit(who, ruleId ? 'print_routing_rule.updated' : 'print_routing_rule.created', 'print_routing_rule', data.id, row)
  refresh()

  return { id: data.id, message: 'Rule saved.' }
}

export const deleteRoutingRule = async (ruleId: string): Promise<Result> => {
  const who = await printingRights()
  const rule = who ? await loadRule(who, ruleId) : null

  if (!who || !rule) return { error: NO_RIGHT }
  const { error } = await db().from('forge_print_routing_rules').delete().eq('organization_id', who.organizationId).eq('id', ruleId)

  if (error) return { error: 'Unable to delete the rule.' }
  await audit(who, 'print_routing_rule.deleted', 'print_routing_rule', ruleId, { name: rule.name })
  refresh()

  return { message: 'Rule deleted.' }
}

// ---------------------------------------------------------------------------
// Supplies
// ---------------------------------------------------------------------------

/** A supply is managed where its printer is; one for all printers, or none, needs the whole company. */
const loadSupply = async (who: PrintingRights, supplyId: string) => {
  if (!isUuid(supplyId)) return null
  const { data } = await db().from('forge_print_supplies').select('*, forge_printers(location_id)').eq('organization_id', who.organizationId).eq('id', supplyId).maybeSingle()

  return data && reaches(who.manage, data.forge_printers?.location_id) ? data : null
}

export const savePrintSupply = async (supplyId: string | null, input: Record<string, unknown>): Promise<Result> => {
  const who = await printingRights()

  if (!who?.manage) return { error: NO_RIGHT }
  if (supplyId && !(await loadSupply(who, supplyId))) return { error: NO_RIGHT }
  const cleaned = cleanSupply(input)

  if (cleaned.error !== null) return { error: cleaned.error }
  const target = String(input.printer || '')
  const allPrinters = target === 'all'
  const printer = isUuid(target) ? await loadPrinter(who.organizationId, target) : null
  const quantity = cleanQuantity(input.quantity)

  if (!allPrinters && !printer) return { error: 'Choose the printer that uses it.' }
  if (!reaches(who.manage, printer?.location_id)) return { error: allPrinters ? 'Only someone who manages printers for the whole company can track a supply for all of them.' : NO_RIGHT }
  if (!supplyId && !quantity) return { error: 'Enter how many it holds now.' }
  const wanted = ids(input.alertUserIds, 50)

  const { data: members } = wanted.length
    ? await db().from('organization_memberships').select('user_id').eq('organization_id', who.organizationId).eq('is_active', true).in('user_id', wanted)
    : { data: [] }

  const row = {
    ...cleaned.values,
    printer_id: printer?.id ?? null,
    all_printers: allPrinters,
    alert_user_ids: [...new Set((members || []).map((member: any) => member.user_id))]
  }

  const query = supplyId
    ? db().from('forge_print_supplies').update(row).eq('organization_id', who.organizationId).eq('id', supplyId)
    : db()
        .from('forge_print_supplies')
        .insert({ ...row, organization_id: who.organizationId, starting_quantity: quantity, estimated_remaining: quantity, created_by: who.userId })

  const { data, error } = await query.select('id').single()

  if (error) return { error: 'Unable to save the supply.' }
  await audit(who, supplyId ? 'print_supply.updated' : 'print_supply.created', 'print_supply', data.id, row)
  refresh()

  return { id: data.id, message: 'Supply saved.' }
}

/** A new roll or ribbon: the count starts again (1.0's Replace). */
export const replacePrintSupply = async (supplyId: string, quantity: unknown): Promise<Result> => {
  const who = await printingRights()
  const supply = who ? await loadSupply(who, supplyId) : null

  if (!who || !supply) return { error: NO_RIGHT }
  const amount = cleanQuantity(quantity)

  if (!amount) return { error: 'Enter how many the new one holds.' }

  const { error } = await db()
    .from('forge_print_supplies')
    .update({ starting_quantity: amount, estimated_remaining: amount, units_consumed: 0, last_replaced_at: new Date().toISOString() })
    .eq('id', supply.id)

  if (error) return { error: 'Unable to save the supply.' }
  await audit(who, 'print_supply.replaced', 'print_supply', supply.id, { quantity: amount, left_before: supply.estimated_remaining, used_before: supply.units_consumed })
  refresh()

  return { message: `${supply.name} replaced: ${amount} ${supply.unit}.` }
}

/** Corrects the estimate to what is really left. */
export const correctPrintSupply = async (supplyId: string, remaining: unknown): Promise<Result> => {
  const who = await printingRights()
  const supply = who ? await loadSupply(who, supplyId) : null

  if (!who || !supply) return { error: NO_RIGHT }
  const amount = cleanQuantity(remaining)

  if (amount === null) return { error: 'Enter how many are left.' }

  const { error } = await db()
    .from('forge_print_supplies')
    .update({ estimated_remaining: amount, starting_quantity: Math.max(amount, supply.starting_quantity) })
    .eq('id', supply.id)

  if (error) return { error: 'Unable to save the supply.' }
  await audit(who, 'print_supply.corrected', 'print_supply', supply.id, { estimated_remaining: amount, was: supply.estimated_remaining })
  refresh()

  return { message: 'Count corrected.' }
}

export const deletePrintSupply = async (supplyId: string): Promise<Result> => {
  const who = await printingRights()
  const supply = who ? await loadSupply(who, supplyId) : null

  if (!who || !supply) return { error: NO_RIGHT }
  const { error } = await db().from('forge_print_supplies').delete().eq('id', supply.id)

  if (error) return { error: 'Unable to delete the supply.' }
  await audit(who, 'print_supply.deleted', 'print_supply', supply.id, { name: supply.name })
  refresh()

  return { message: 'Supply deleted.' }
}

// ---------------------------------------------------------------------------
// Bluetooth
// ---------------------------------------------------------------------------

/** Saves a Brady paired in the browser; pairing it again updates the same printer. It is published right away. */
export const registerBluetoothPrinter = async (input: Record<string, unknown>): Promise<Result> => {
  const who = await printingRights()

  if (!who?.manage) return { error: NO_RIGHT }
  const savedId = text(input.savedId, 500)
  const locationId = await ownId(who, 'locations', input.locationId)

  if (!savedId) return { error: 'The printer didn’t give its id. Turn it off and on, then pair again.' }
  if (locationId === undefined) return { error: 'Choose a location.' }
  if (!reaches(who.manage, locationId)) return { error: locationId ? NO_RIGHT : 'Choose the location the printer is at.' }

  const { data: existing } = await db()
    .from('forge_printers')
    .select('id, location_id')
    .eq('organization_id', who.organizationId)
    .eq('bluetooth_saved_id', savedId)
    .is('bridge_id', null)
    .is('archived_at', null)
    .maybeSingle()

  if (existing && !reaches(who.manage, existing.location_id)) return { error: 'That printer is already paired at a location you don’t manage.' }
  const name = text(input.name, 300) || 'Brady printer'
  const seen = { name, model: text(input.model, 200) || null, online: true, connected: true, ready: true, enabled: true, last_seen_at: new Date().toISOString() }

  // Its default flag stays only where it was: another location may have its own default.
  const query = existing
    ? db()
        .from('forge_printers')
        .update({ ...seen, location_id: locationId, ...(existing.location_id === locationId ? {} : { is_default: false }) })
        .eq('id', existing.id)
    : db()
        .from('forge_printers')
        .insert({
          ...seen,
          organization_id: who.organizationId,
          location_id: locationId,
          bridge_id: null,
          manufacturer: 'Brady',
          connection_type: 'BLUETOOTH_BLE',
          transport_type: 'BRADY_WEB_BLUETOOTH',
          device_identifier: savedId,
          bluetooth_saved_id: savedId,
          dpi: 300
        })

  const { data, error } = await query.select('id').single()

  if (error) return { error: 'Unable to save the printer.' }
  await audit(who, 'printer.bluetooth_paired', 'printer', data.id, { name, location_id: locationId, again: Boolean(existing) })
  refresh()

  return { id: data.id, message: existing ? 'Printer paired again.' : 'Printer paired. People at its location can print to it from a browser with Bluetooth.' }
}

const isDone = (status: string) => (FINAL_STATUSES as readonly string[]).includes(status)

/** Unfinished Bluetooth jobs the person may report on: their own, or ones where they manage printers. */
const openDirectJobs = async (who: PrintingRights, wanted: string[]) => {
  if (!wanted.length) return []

  const { data } = await db()
    .from('forge_print_jobs')
    .select('id, status, copies, requested_by, location_id, forge_printers(id, name, display_name, bridge_id, transport_type, bluetooth_saved_id)')
    .eq('organization_id', who.organizationId)
    .is('bridge_id', null)
    .in('id', wanted)

  return (data || []).filter(
    (job: any) => !isDone(job.status) && job.forge_printers && isDirectPrinter(job.forge_printers) && (job.requested_by === who.userId || reaches(who.manage, job.location_id))
  )
}

/** The browser reports how Bluetooth jobs went (1.0's authenticated job status). Finished jobs are left alone. */
export const reportDirectJobs = async (jobIds: string[], status: string, message?: string): Promise<{ error?: string; updated?: number }> => {
  const who = await printingRights()

  if (!who || !(DIRECT_STATUSES as readonly string[]).includes(status)) return { error: NO_RIGHT }
  const open = (await openDirectJobs(who, ids(jobIds, MAX_BATCH))).filter((job: any) => job.status !== status).map((job: any) => job.id)

  if (!open.length) return { updated: 0 }
  const why = text(message, 2000) || null

  const { data: updated, error } = await db()
    .from('forge_print_jobs')
    .update({ status, ...(status === 'FAILED' ? { error_code: 'DIRECT_BLUETOOTH_PRINT_FAILED', error_message: why } : {}) })
    .in('id', open)
    .not('status', 'in', `(${FINAL_STATUSES.join(',')})`)
    .select('id')

  if (error) return { error: 'Unable to record how the labels printed.' }

  if (updated?.length) {
    await db()
      .from('forge_print_job_events')
      .insert(
        updated.map((job: any) => ({
          organization_id: who.organizationId,
          job_id: job.id,
          event: 'job.status.' + status.toLowerCase(),
          status,
          message: why,
          source: 'user',
          actor_user_id: who.userId,
          metadata: { bluetooth: true }
        }))
      )
  }

  if (status !== 'PRINTING') refresh()

  return { updated: updated?.length || 0 }
}

/** Picks a Bluetooth job up again: the browser was closed, or the printer stopped, before the label printed. */
export const resumeDirectJob = async (jobId: string): Promise<Result & { direct?: DirectRun }> => {
  const who = await printingRights()
  const job = who ? (await openDirectJobs(who, ids([jobId], 1)))[0] : null

  if (!job) return { error: 'This job can’t print over Bluetooth any more.' }
  const printer = job.forge_printers

  return { direct: { jobIds: [job.id], copies: job.copies, printerId: printer.id, printerName: printer.display_name || printer.name, savedId: printer.bluetooth_saved_id } }
}
