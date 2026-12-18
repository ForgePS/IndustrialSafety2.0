import { authenticateBridge, fail, ok, readJson } from '@/lib/forgePrinterBridgeApi'
import { printingDb } from '@/lib/forgePrinting'
import { parseBridgePrinters } from '@/lib/forgePrintingRules'

/**
 * Port slice 32b: the printers the bridge sees (1.0's POST bridges/:deviceId/printers). Known printers get their status
 * and details; new ones are added unpublished, at the bridge's location, until someone publishes them.
 */
export const POST = async (request: Request, { params }: { params: Promise<{ deviceId: string }> }) => {
  const auth = await authenticateBridge(request, decodeURIComponent((await params).deviceId))

  if ('error' in auth) return auth.error
  const body = await readJson(request)

  if (body === null) return fail('BAD_REQUEST', 'Send the printers as JSON.')
  const printers = parseBridgePrinters(body)
  const now = new Date().toISOString()
  const db = printingDb()

  const { data: existing } = await db
    .from('forge_printers')
    .select('id, device_identifier, display_name')
    .eq('bridge_id', auth.bridge.id)
    .in('device_identifier', printers.length ? printers.map(p => p.deviceIdentifier) : ['-'])

  const items = []

  for (const p of printers) {
    const known = (existing || []).find((row: any) => row.device_identifier === p.deviceIdentifier)
    const health = p.ribbonOk !== null || p.mediaOk !== null || p.batteryPercent !== null || p.supplyName !== null

    const reported = {
      name: p.name,
      manufacturer: p.manufacturer,
      model: p.model,
      serial_number: p.serialNumber,
      connection_type: p.connectionType,
      transport_type: p.transportType,
      windows_queue_name: p.windowsQueueName,
      bluetooth_device_id: p.bluetoothDeviceId,
      bluetooth_saved_id: p.bluetoothSavedId,
      dpi: p.dpi,
      max_print_width_in: p.maxPrintWidthInches,
      online: p.online ?? false,
      connected: p.connected ?? false,
      ready: p.ready ?? false,
      ribbon_ok: p.ribbonOk,
      media_ok: p.mediaOk,
      battery_percent: p.batteryPercent,
      supply_name: p.supplyName,
      ...(health ? { last_health_at: now } : {}),
      last_seen_at: now
    }

    const capabilities = Object.fromEntries(
      Object.entries({
        supports_bitmap: p.supportsBitmap,
        supports_cut: p.supportsCut,
        supports_feed: p.supportsFeed,
        supports_multiple_copies: p.supportsMultipleCopies
      }).filter(([, value]) => value !== null)
    )


    // Fields the bridge didn't send keep what they were.
    const changes = Object.fromEntries(Object.entries({ ...reported, ...capabilities }).filter(([, value]) => value !== null || !known))

    const { data, error } = known
      ? await db.from('forge_printers').update(changes).eq('id', known.id).select('id, name, enabled').single()
      : await db
          .from('forge_printers')
          .insert({
            ...changes,
            organization_id: auth.bridge.organization_id,
            bridge_id: auth.bridge.id,
            location_id: auth.bridge.location_id,
            device_identifier: p.deviceIdentifier,
            display_name: p.displayName,
            enabled: false
          })
          .select('id, name, enabled')
          .single()

    if (!error) items.push({ id: data.id, deviceIdentifier: p.deviceIdentifier, name: data.name, enabled: data.enabled })
  }

  await db.from('forge_printer_bridges').update({ status: 'ONLINE', last_seen_at: now }).eq('id', auth.bridge.id)

  return ok({ items })
}
