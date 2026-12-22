/**
 * Port slice 32b: printing rules that don't need the database (pure). The bridge's side follows 1.0's Forge Printer
 * Bridge protocol (legacy/forge-platform: industrial-print.service.ts, industrial-public-printer-bridge.controller.ts and
 * forge-printer-bridge/src/Forge.PrinterBridge.Cloud/CloudConnectionClient.cs), so a bridge paired with 1.0 works the
 * same against 2.0.
 */

export const PAIRING_MINUTES = 10

/** A pairing code as 1.0 wrote them: FPB-123-456, from 6 random digits. */
export const pairingCode = (random: Uint8Array) => {
  const n = (((random[0] << 24) | (random[1] << 16) | (random[2] << 8) | random[3]) >>> 0) % 1_000_000
  const digits = String(n).padStart(6, '0')

  return `FPB-${digits.slice(0, 3)}-${digits.slice(3)}`
}

/** A code as typed: trimmed and upper case, so "fpb-123-456 " matches. */
export const normalizePairingCode = (value: unknown) => String(value ?? '').trim().toUpperCase()

export const isPairingCode = (value: unknown) => /^FPB-\d{3}-\d{3}$/.test(normalizePairingCode(value))

export const JOB_STATUSES = [
  'CREATED',
  'RENDERING',
  'QUEUED',
  'BRIDGE_ASSIGNED',
  'DELIVERING',
  'RECEIVED',
  'VALIDATING',
  'WAITING_FOR_PRINTER',
  'SPOOLING',
  'TRANSMITTING',
  'PRINTING',
  'COMPLETED',
  'SENT_TO_PRINTER',
  'FAILED',
  'CANCELLED',
  'EXPIRED',
  'PRINT_RESULT_UNKNOWN'
] as const

export type JobStatus = (typeof JOB_STATUSES)[number]

export const FINAL_STATUSES: readonly JobStatus[] = ['COMPLETED', 'SENT_TO_PRINTER', 'FAILED', 'CANCELLED', 'EXPIRED']
export const SUCCESS_STATUSES: readonly JobStatus[] = ['COMPLETED', 'SENT_TO_PRINTER']

export const isFinal = (status: string) => (FINAL_STATUSES as readonly string[]).includes(status)
export const isSuccess = (status: string) => (SUCCESS_STATUSES as readonly string[]).includes(status)

/** Statuses a bridge may report (it can't put a job back in the queue). */
export const BRIDGE_STATUSES: readonly JobStatus[] = [
  'RECEIVED',
  'VALIDATING',
  'WAITING_FOR_PRINTER',
  'SPOOLING',
  'TRANSMITTING',
  'PRINTING',
  'COMPLETED',
  'SENT_TO_PRINTER',
  'FAILED',
  'CANCELLED',
  'PRINT_RESULT_UNKNOWN'
]

export const STATUS_LABELS: Record<JobStatus, string> = {
  CREATED: 'Created',
  RENDERING: 'Rendering',
  QUEUED: 'Queued',
  BRIDGE_ASSIGNED: 'Queued',
  DELIVERING: 'Sent to bridge',
  RECEIVED: 'At the bridge',
  VALIDATING: 'At the bridge',
  WAITING_FOR_PRINTER: 'Waiting for printer',
  SPOOLING: 'Printing',
  TRANSMITTING: 'Printing',
  PRINTING: 'Printing',
  COMPLETED: 'Printed',
  SENT_TO_PRINTER: 'Sent to printer',
  FAILED: 'Failed',
  CANCELLED: 'Cancelled',
  EXPIRED: 'Expired',
  PRINT_RESULT_UNKNOWN: 'Result unknown'
}

/** What a bridge's status report does to a job. */
export const bridgeStatusChange = (current: string, reported: unknown) => {
  const status = String(reported ?? '').trim().toUpperCase()

  if (!(BRIDGE_STATUSES as readonly string[]).includes(status)) return { action: 'reject' as const, reason: 'Unknown status.' }


  // Already done: acknowledge a repeat of success; anything else after the end is refused.
  if (isFinal(current)) {
    return isSuccess(current) && isSuccess(status) ? { action: 'acknowledge' as const } : { action: 'reject' as const, reason: 'This job is finished.' }
  }

  return { action: 'update' as const, status: status as JobStatus }
}

/** Jobs people can cancel: not yet finished. */
export const canCancel = (status: string) => !isFinal(status)

/** A bridge counts as online when it was heard from in the last two minutes (it checks in every 30 seconds). */
export const BRIDGE_ONLINE_SECONDS = 120

export const bridgeOnline = (bridge: { status: string; enabled: boolean; last_seen_at: string | null }, now = Date.now()) =>
  bridge.enabled &&
  bridge.status !== 'DISABLED' &&
  bridge.status !== 'PAIRING' &&
  Boolean(bridge.last_seen_at) &&
  now - Date.parse(bridge.last_seen_at as string) <= BRIDGE_ONLINE_SECONDS * 1000

/** Slice 32d: a Brady paired straight to a browser over Bluetooth, with no bridge: the browser prints its jobs. */
export const isDirectPrinter = (printer: { bridge_id: string | null; transport_type: string }) => !printer.bridge_id && printer.transport_type === 'BRADY_WEB_BLUETOOTH'

/** Printers jobs can be sent to: through a bridge, or over Bluetooth. */
export const takesJobs = (printer: { bridge_id: string | null; transport_type: string }) => Boolean(printer.bridge_id) || isDirectPrinter(printer)

/** Whether a printer can take a job now (published, and its bridge on and heard from). A Bluetooth printer always can. */
export const printerAvailable = (
  printer: { enabled: boolean; archived_at: string | null; ready: boolean; bridge_id?: string | null; transport_type?: string },
  bridge: { status: string; enabled: boolean; last_seen_at: string | null } | null,
  now = Date.now()
) => {
  if (!printer.enabled || printer.archived_at) return { ok: false, reason: 'Not published.' }
  if (isDirectPrinter({ bridge_id: printer.bridge_id ?? (bridge ? 'bridge' : null), transport_type: printer.transport_type || '' })) return { ok: true, reason: null }
  if (!bridge) return { ok: false, reason: 'No bridge.' }
  if (!bridgeOnline(bridge, now)) return { ok: false, reason: 'Its bridge is offline; the job waits until it is back.' }
  if (!printer.ready) return { ok: true, reason: 'The printer reports it is not ready; the job waits for it.' }

  return { ok: true, reason: null }
}

// ---------------------------------------------------------------------------
// The bridge's printer list
// ---------------------------------------------------------------------------

export type BridgePrinter = {
  deviceIdentifier: string
  name: string
  displayName: string | null
  manufacturer: string | null
  model: string | null
  serialNumber: string | null
  connectionType: string | null
  transportType: string
  windowsQueueName: string | null
  bluetoothDeviceId: string | null
  bluetoothSavedId: string | null
  dpi: number
  maxPrintWidthInches: number | null
  supportsBitmap: boolean | null
  supportsCut: boolean | null
  supportsFeed: boolean | null
  supportsMultipleCopies: boolean | null
  online: boolean | null
  connected: boolean | null
  ready: boolean | null
  ribbonOk: boolean | null
  mediaOk: boolean | null
  batteryPercent: number | null
  supplyName: string | null
}

const text = (value: unknown, max: number) => (typeof value === 'string' && value.trim() ? value.trim().slice(0, max) : null)
const flag = (value: unknown) => (typeof value === 'boolean' ? value : null)

/** 1.0's default transport for a connection: Bluetooth goes through the Brady companion, the rest through Windows. */
export const transportFor = (connectionType: string | null) =>
  ['BLUETOOTH_BLE', 'BLUETOOTH'].includes(String(connectionType || '').toUpperCase()) ? 'BRADY_WEB_BLUETOOTH' : 'WINDOWS_SPOOLER'

/** The printers a bridge reports (an array, or { printers: [...] }), cleaned; entries without an id are left out. */
export const parseBridgePrinters = (body: unknown): BridgePrinter[] => {
  const list = Array.isArray(body) ? body : Array.isArray((body as any)?.printers) ? (body as any).printers : []

  return list.slice(0, 100).flatMap((raw: unknown) => {
    const p = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>
    const deviceIdentifier = text(p.deviceIdentifier, 500)

    if (!deviceIdentifier) return []
    const connectionType = text(p.connectionType, 32)?.toUpperCase() || null
    const dpi = Number(p.dpi)
    const battery = Number(p.batteryPercent)
    const width = Number(p.maxPrintWidthInches)

    return [
      {
        deviceIdentifier,
        name: text(p.name, 300) || deviceIdentifier.slice(0, 300),
        displayName: text(p.displayName, 300),
        manufacturer: text(p.manufacturer, 120),
        model: text(p.model, 200),
        serialNumber: text(p.serialNumber, 120),
        connectionType,
        transportType: text(p.transportType, 64)?.toUpperCase() || transportFor(connectionType),
        windowsQueueName: text(p.windowsQueueName, 500),
        bluetoothDeviceId: text(p.bluetoothDeviceId, 500),
        bluetoothSavedId: text(p.bluetoothSavedId, 500),
        dpi: Number.isInteger(dpi) && dpi >= 72 && dpi <= 1200 ? dpi : 300,
        maxPrintWidthInches: Number.isFinite(width) && width > 0 && width <= 24 ? width : null,
        supportsBitmap: flag(p.supportsBitmap),
        supportsCut: flag(p.supportsCut),
        supportsFeed: flag(p.supportsFeed),
        supportsMultipleCopies: flag(p.supportsMultipleCopies),
        online: flag(p.online),
        connected: flag(p.connected),
        ready: flag(p.ready),
        ribbonOk: flag(p.ribbonOk),
        mediaOk: flag(p.mediaOk),
        batteryPercent: p.batteryPercent == null || !Number.isFinite(battery) ? null : Math.max(0, Math.min(100, Math.round(battery))),
        supplyName: text(p.supplyName, 200)
      }
    ]
  })
}

// ---------------------------------------------------------------------------
// What a bridge receives for a job (1.0's buildBridgeClaimJobPayload)
// ---------------------------------------------------------------------------

export const claimPayload = (input: {
  job: {
    id: string
    organization_id: string
    bridge_id: string | null
    printer_id: string | null
    template_id: string | null
    template_version: number | null
    width_in: number | string
    height_in: number | string
    dpi: number
    artifact_type: string
    artifact_sha256: string | null
    copies: number
    orientation: string
    requested_by: string | null
    expires_at: string | null
    status: string
  }
  printer: {
    windows_queue_name: string | null
    device_identifier: string | null
    bluetooth_device_id: string | null
    bluetooth_saved_id: string | null
    name: string
    display_name: string | null
  } | null
  artifactUrl: string
}) => {
  const { job, printer } = input

  return {
    jobId: job.id,
    tenantId: job.organization_id,
    bridgeId: job.bridge_id,
    printerId: job.printer_id,
    windowsQueueName: printer?.windows_queue_name ?? null,
    deviceIdentifier: printer?.device_identifier ?? null,
    bluetoothDeviceId: printer?.bluetooth_device_id ?? null,
    bluetoothSavedId: printer?.bluetooth_saved_id ?? null,
    printerName: printer?.display_name || printer?.name || null,
    template: job.template_id ? { id: job.template_id, version: job.template_version ?? 1 } : null,
    media: { widthInches: Number(job.width_in), heightInches: Number(job.height_in) },
    render: { dpi: job.dpi, artifactType: job.artifact_type, artifactUrl: input.artifactUrl, sha256: job.artifact_sha256 ?? '' },
    settings: { copies: job.copies, orientation: job.orientation || 'AUTO', cutMode: null },
    requestedBy: job.requested_by,
    expiresAt: job.expires_at ? new Date(job.expires_at).toISOString() : null,
    status: job.status
  }
}

/** Copies, between 1 and 100. */
export const cleanCopies = (value: unknown) => {
  const n = Math.floor(Number(value))

  return Number.isFinite(n) ? Math.max(1, Math.min(100, n)) : 1
}

/** The test label 1.0 printed from a printer's page. */
export const testLayout = (printerName: string) => ({
  kind: 'FIELDS' as const,
  brand: 'Forge Printer Test',
  title: printerName,
  subtitle: '{{datetime.current}}',
  lines: ['If you can read this, the printer and its bridge work.'],
  qrPayload: 'FORGE-TEST-PRINT',
  caption: '',
  footerLines: []
})
