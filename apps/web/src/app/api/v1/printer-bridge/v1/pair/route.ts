import { authFailures, fail, ok, readJson } from '@/lib/forgePrinterBridgeApi'
import { newToken, printingDb, sha256Hex } from '@/lib/forgePrinting'
import { isPairingCode, normalizePairingCode } from '@/lib/forgePrintingRules'

/**
 * Port slice 32b: a bridge pairs with the code someone made on the Bridges page (1.0's POST pair). It gets its access
 * token once; only the token's SHA-256 is kept. Wrong codes from one address are limited, so codes can't be guessed.
 */
export const POST = async (request: Request) => {
  const address = request.headers.get('x-forwarded-for')?.split(',')[0].trim() || 'local'

  if (authFailures.blocked(address)) return fail('TOO_MANY', 'Too many pairing attempts. Wait a few minutes.')
  const body = ((await readJson(request)) || {}) as Record<string, unknown>
  const code = normalizePairingCode(body.pairingCode)
  const deviceId = String(body.deviceId ?? '').trim()

  if (!isPairingCode(code)) {
    authFailures.add(address)

    return fail('BAD_REQUEST', 'Pairing code must look like FPB-123-456.')
  }

  if (!deviceId || deviceId.length > 300 || deviceId.startsWith('pending:')) return fail('BAD_REQUEST', 'deviceId is required.')
  const token = newToken()

  const { data: bridge, error } = await printingDb().rpc('forge_bridge_pair', {
    p_code_hash: sha256Hex(code),
    p_device_id: deviceId,
    p_token_hash: sha256Hex(token),
    p_computer_name: typeof body.computerName === 'string' ? body.computerName : null,
    p_os_version: typeof body.osVersion === 'string' ? body.osVersion : null,
    p_bridge_version: typeof body.bridgeVersion === 'string' ? body.bridgeVersion : null,
    p_name: typeof body.name === 'string' ? body.name : null
  })

  if (error) {
    authFailures.add(address)
    if (/already paired/.test(error.message)) return fail('CONFLICT', 'Device is already paired to another bridge')
    if (/expired/.test(error.message)) return fail('BAD_REQUEST', 'Pairing code expired')

    return fail('NOT_FOUND', 'Pairing code not found or already used')
  }

  const { data: org } = await printingDb().from('organizations').select('name, slug').eq('id', bridge.organization_id).maybeSingle()

  return ok({
    bridgeId: bridge.id,
    deviceId: bridge.device_id,
    accessToken: token,
    tenantId: bridge.organization_id,
    tenantKey: org?.slug ?? null,
    tenantName: org?.name ?? null,
    locationId: bridge.location_id,
    divisionId: null
  })
}
