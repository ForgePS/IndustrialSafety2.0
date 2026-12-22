import 'server-only'

import { isUuid } from '@/lib/forgeLabelRules'
import type { Bridge, Printer, PrintingRights } from '@/lib/forgePrinting'
import { listPrinters, printGrant, printingDb } from '@/lib/forgePrinting'
import { isDirectPrinter, printerAvailable, takesJobs } from '@/lib/forgePrintingRules'
import type { DirectRun, RouteContext, RoutingRule } from '@/lib/forgePrintRoutingRules'
import { pickDefault, pickMember, pickRule } from '@/lib/forgePrintRoutingRules'

/**
 * Port slice 32d: printer groups and routing rules on the server. A label goes to the printer or group the person chose,
 * or ("auto") to the one a routing rule names, else the default printer. Whatever picks it, the printer must be one the
 * person can print to.
 */

export type UsablePrinter = Printer & { bridge: Bridge | null }

export const printerName = (printer: { display_name: string | null; name: string }) => printer.display_name || printer.name

export type PrinterGroup = { id: string; name: string; location_id: string | null; enabled: boolean; printerIds: string[] }

export const listGroups = async (organizationId: string): Promise<PrinterGroup[]> => {
  const { data, error } = await printingDb()
    .from('forge_printer_groups')
    .select('id, name, location_id, enabled, forge_printer_group_members(printer_id, position)')
    .eq('organization_id', organizationId)
    .order('name')

  if (error) throw new Error('Unable to load printer groups.')

  return (data || []).map((row: any) => ({
    id: row.id,
    name: row.name,
    location_id: row.location_id,
    enabled: row.enabled,
    printerIds: (row.forge_printer_group_members || []).sort((a: any, b: any) => a.position - b.position).map((member: any) => member.printer_id)
  }))
}

const RULE_COLUMNS = 'id, name, priority, enabled, location_id, division_id, source_module, record_type, printer_id, group_id'

export const listRules = async (organizationId: string): Promise<RoutingRule[]> => {
  const { data, error } = await printingDb().from('forge_print_routing_rules').select(RULE_COLUMNS).eq('organization_id', organizationId).order('priority', { ascending: false }).order('name')

  if (error) throw new Error('Unable to load routing rules.')

  return data || []
}

/** Published printers the person can print to. */
export const usablePrinters = async (who: PrintingRights): Promise<UsablePrinter[]> => {
  const grant = printGrant(who)

  return grant ? (await listPrinters(who.organizationId, grant, true)).filter(takesJobs) : []
}

export type PrinterOption = { id: string; name: string; note: string | null; isDefault: boolean; dpi: number; mediaProfileId: string | null; direct: boolean; savedId: string | null }

export type Destinations = { printers: PrinterOption[]; groups: { id: string; name: string }[]; hasRules: boolean }

/** What a print form offers: printers (default first), groups with a printer the person can use, and routing rules. */
export const destinations = async (who: PrintingRights): Promise<Destinations> => {
  const [printers, groups, rules] = await Promise.all([usablePrinters(who), listGroups(who.organizationId), listRules(who.organizationId)])
  const ids = new Set(printers.map(printer => printer.id))
  const now = Date.now()

  return {
    printers: printers
      .map(printer => ({
        id: printer.id,
        name: printerName(printer),
        note: printerAvailable(printer, printer.bridge, now).reason,
        isDefault: printer.is_default,
        dpi: printer.dpi,
        mediaProfileId: printer.media_profile_id,
        direct: isDirectPrinter(printer),
        savedId: isDirectPrinter(printer) ? printer.bluetooth_saved_id : null
      }))
      .sort((a, b) => Number(b.isDefault) - Number(a.isDefault)),
    groups: groups.filter(group => group.enabled && group.printerIds.some(id => ids.has(id))).map(group => ({ id: group.id, name: group.name })),
    hasRules: rules.some(rule => rule.enabled)
  }
}

export type Resolved =
  | { error: string }
  | {
      error: null
      printer: UsablePrinter

      /** Why this printer, for people. */
      reason: string | null

      /** The printer to offer instead, when this one can't print now. */
      offer: UsablePrinter | null
      ruleId: string | null
      groupId: string | null

      /** The printer this one stands in for, once its fallback was accepted. */
      insteadOf: string | null
    }

/** Where a label goes. `target` is "auto", "group:<id>" or a printer's id. */
export const resolveDestination = async (who: PrintingRights, target: unknown, context: RouteContext, acceptFallback = false): Promise<Resolved> => {
  const printers = await usablePrinters(who)
  const byId = new Map(printers.map(printer => [printer.id, printer]))
  const now = Date.now()
  const available = (printer: UsablePrinter) => printerAvailable(printer, printer.bridge, now).ok
  const wanted = String(target || '')
  let printer: UsablePrinter | null = null
  let reason: string | null = null
  let ruleId: string | null = null
  let groupId: string | null = null

  const fromGroup = async (id: string, because: string | null): Promise<string | null> => {
    const group = isUuid(id) ? (await listGroups(who.organizationId)).find(item => item.id === id) : null

    if (!group || !group.enabled) return 'That printer group isn’t in use.'
    const members = group.printerIds.flatMap(memberId => byId.get(memberId) || [])
    const picked = pickMember(members, available)

    if (!picked) return `You can’t print to any printer in ${group.name}.`
    printer = picked.printer
    groupId = group.id
    reason = (because ? because + ' ' : '') + (picked.skipped.length ? `${picked.skipped.map(printerName).join(', ')} can’t print now, so ${group.name} uses ${printerName(picked.printer)}.` : `First in ${group.name}.`)

    return null
  }

  if (wanted === 'auto') {
    let divisionId = context.divisionId || null

    // A record without its own division has its location's.
    if (!divisionId && isUuid(context.locationId)) {
      const { data } = await printingDb().from('locations').select('division_id').eq('organization_id', who.organizationId).eq('id', context.locationId).maybeSingle()

      divisionId = data?.division_id || null
    }

    const rule = pickRule(await listRules(who.organizationId), { ...context, divisionId })

    if (rule) {
      ruleId = rule.id
      const because = `Routing rule “${rule.name}”.`

      if (rule.group_id) {
        const problem = await fromGroup(rule.group_id, because)

        if (problem) return { error: `${because} ${problem} Choose a printer.` }
      } else {
        printer = byId.get(rule.printer_id as string) || null
        if (!printer) return { error: `${because} You can’t print to its printer. Choose another.` }
        reason = because
      }
    } else {
      printer = pickDefault(printers, context.locationId)
      if (!printer) return { error: 'No routing rule or default printer fits this label. Choose a printer.' }
      reason = 'The default printer.'
    }
  } else if (wanted.startsWith('group:')) {
    const problem = await fromGroup(wanted.slice(6), null)

    if (problem) return { error: problem }
  } else {
    printer = byId.get(wanted) || null
    if (!printer) return { error: 'Choose a published printer you can print to.' }
  }

  const chosen = printer as UsablePrinter | null

  if (!chosen) return { error: 'Choose a printer.' }

  // 1.0's fallback printer: offered when the printer can't print now, used when the person accepts.
  const spare = !available(chosen) && chosen.fallback_printer_id ? byId.get(chosen.fallback_printer_id) || null : null
  const offer = spare && available(spare) ? spare : null

  if (offer && acceptFallback) return { error: null, printer: offer, reason: `Instead of ${printerName(chosen)}, which can’t print now.`, offer: null, ruleId, groupId, insteadOf: printerName(chosen) }

  return { error: null, printer: chosen, reason, offer, ruleId, groupId, insteadOf: null }
}

/** What the browser needs to print jobs over Bluetooth itself, or nothing for a printer with a bridge. */
export const directRun = (printer: UsablePrinter, jobIds: string[], copies: number): DirectRun | undefined =>
  isDirectPrinter(printer) && jobIds.length ? { jobIds, copies, printerId: printer.id, printerName: printerName(printer), savedId: printer.bluetooth_saved_id } : undefined
