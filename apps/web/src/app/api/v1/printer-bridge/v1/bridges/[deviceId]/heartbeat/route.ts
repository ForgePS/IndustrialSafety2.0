import { authenticateBridge, ok, readJson } from '@/lib/forgePrinterBridgeApi'
import { printingDb } from '@/lib/forgePrinting'

/** Port slice 32b: the bridge checks in every 30 seconds (1.0's POST bridges/:deviceId/heartbeat). */
export const POST = async (request: Request, { params }: { params: Promise<{ deviceId: string }> }) => {
  const auth = await authenticateBridge(request, decodeURIComponent((await params).deviceId))

  if ('error' in auth) return auth.error
  const body = ((await readJson(request)) || {}) as Record<string, unknown>
  const version = typeof body.version === 'string' && body.version.trim() ? body.version.trim().slice(0, 64) : auth.bridge.bridge_version

  const { data } = await printingDb()
    .from('forge_printer_bridges')
    .update({ status: body.status === 'OFFLINE' ? 'OFFLINE' : 'ONLINE', bridge_version: version, last_seen_at: new Date().toISOString() })
    .eq('id', auth.bridge.id)
    .select('id, status, last_seen_at')
    .single()

  return ok({ bridgeId: data.id, status: data.status, lastSeenAt: data.last_seen_at, printers: body.printers ?? null })
}
