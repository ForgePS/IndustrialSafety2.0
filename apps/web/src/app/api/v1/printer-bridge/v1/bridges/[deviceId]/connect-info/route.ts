import { apiBase, ok } from '@/lib/forgePrinterBridgeApi'

/** Port slice 32b: where the bridge polls (1.0's GET bridges/:deviceId/connect-info). 2.0 serves polling only. */
export const GET = async (request: Request, { params }: { params: Promise<{ deviceId: string }> }) => {
  const deviceId = decodeURIComponent((await params).deviceId)
  const id = encodeURIComponent(deviceId)

  return ok({
    deviceId,
    pollJobsPath: `/api/v1/printer-bridge/v1/bridges/${id}/jobs`,
    heartbeatPath: `/api/v1/printer-bridge/v1/bridges/${id}/heartbeat`,
    statusPath: '/api/v1/printer-bridge/v1/jobs/{jobId}/status',
    webSocketUrlHint: null,
    apiBaseUrl: apiBase(request),
    note: 'Forge 2.0 serves HTTPS job polling; there is no WebSocket push.'
  })
}
