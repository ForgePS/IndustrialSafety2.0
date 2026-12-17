import 'server-only'

import { randomUUID } from 'node:crypto'

import { NextResponse } from 'next/server'

import { printingDb, sha256Hex } from '@/lib/forgePrinting'

/**
 * Port slice 32b: helpers for the Forge Printer Bridge API (apps/web/src/app/api/v1/printer-bridge/v1). Same paths,
 * headers and JSON as 1.0 (industrial-public-printer-bridge.controller.ts): answers are { data, meta }, errors
 * { error: { code, message } }, and a bridge signs every call with X-Bridge-Device-Id and X-Bridge-Access-Token.
 */

const ids = () => {
  const requestId = randomUUID()

  return { requestId, correlationId: requestId }
}

export const ok = (data: unknown, status = 200) => NextResponse.json({ data, meta: ids() }, { status, headers: { 'Cache-Control': 'no-store' } })

const STATUS: Record<string, number> = { BAD_REQUEST: 400, UNAUTHORIZED: 401, FORBIDDEN: 403, NOT_FOUND: 404, CONFLICT: 409, TOO_MANY: 429, INTERNAL_ERROR: 500 }

export const fail = (code: keyof typeof STATUS, message: string) =>
  NextResponse.json({ error: { code, message, details: [], ...ids() } }, { status: STATUS[code], headers: { 'Cache-Control': 'no-store' } })

export const readJson = async (request: Request): Promise<unknown> => {
  try {
    const text = await request.text()

    if (text.length > 512 * 1024) return null

    return text ? JSON.parse(text) : {}
  } catch {
    return null
  }
}

export type BridgeRow = { id: string; organization_id: string; location_id: string | null; status: string; enabled: boolean; bridge_version: string | null }

/**
 * The bridge behind a call: its device id (header, matching the path when there is one) and access token must match a
 * bridge that is on. Returns the bridge or the error to send.
 */
export const authenticateBridge = async (request: Request, pathDeviceId?: string): Promise<{ bridge: BridgeRow } | { error: NextResponse }> => {
  const deviceId = String(request.headers.get('x-bridge-device-id') ?? pathDeviceId ?? '').trim()
  const token = String(request.headers.get('x-bridge-access-token') ?? '').trim()

  if (!deviceId || !token) return { error: fail('UNAUTHORIZED', 'X-Bridge-Device-Id and X-Bridge-Access-Token required') }
  if (pathDeviceId && pathDeviceId !== deviceId) return { error: fail('FORBIDDEN', 'Device id header does not match path') }

  const { data } = await printingDb()
    .from('forge_printer_bridges')
    .select('id, organization_id, location_id, status, enabled, bridge_version, access_token_hash')
    .eq('device_id', deviceId)
    .is('archived_at', null)
    .maybeSingle()

  if (!data || !data.access_token_hash || data.access_token_hash !== sha256Hex(token)) return { error: fail('UNAUTHORIZED', 'Invalid bridge credentials') }
  if (!data.enabled || data.status === 'DISABLED') return { error: fail('FORBIDDEN', 'Bridge is disabled') }
  
return { bridge: { id: data.id, organization_id: data.organization_id, location_id: data.location_id, status: data.status, enabled: data.enabled, bridge_version: data.bridge_version } }
}

/**
 * The address the bridge called, up to the API (with 2.0's /v2 when served there), so download links go back the same
 * way: behind the load balancer, the forwarded host and protocol.
 */
export const apiBase = (request: Request) => {
  const url = new URL(request.url)
  const host = request.headers.get('x-forwarded-host')?.split(',')[0].trim() || request.headers.get('host') || url.host
  const proto = request.headers.get('x-forwarded-proto')?.split(',')[0].trim() || url.protocol.replace(':', '')
  const at = url.pathname.indexOf('/api/v1/printer-bridge/v1')
  const prefix = at > 0 ? url.pathname.slice(0, at) : process.env.BASEPATH || ''

  return `${proto}://${host}${prefix}`
}

/**
 * Failed pairing attempts per address, in this server's memory: 10 in 10 minutes blocks the address for the rest of
 * the window. Pairing codes are 6 digits and live 10 minutes, so this keeps guessing out of reach.
 */
const FAILURE_WINDOW_MS = 10 * 60 * 1000
const MAX_FAILURES = 10
const failures = new Map<string, number[]>()

export const authFailures = {
  add(address: string) {
    const now = Date.now()
    const recent = (failures.get(address) || []).filter(at => now - at < FAILURE_WINDOW_MS)

    recent.push(now)
    failures.set(address, recent)
    if (failures.size > 5000) for (const key of [...failures.keys()].slice(0, 1000)) failures.delete(key)
  },
  blocked(address: string) {
    const now = Date.now()

    return (failures.get(address) || []).filter(at => now - at < FAILURE_WINDOW_MS).length >= MAX_FAILURES
  }
}
