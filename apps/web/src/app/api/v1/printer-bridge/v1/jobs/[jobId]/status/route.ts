import { authenticateBridge, fail, ok, readJson } from '@/lib/forgePrinterBridgeApi'
import { addJobEvent, printingDb } from '@/lib/forgePrinting'
import { bridgeStatusChange } from '@/lib/forgePrintingRules'

const isUuid = (value: string) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value)

/**
 * Port slice 32b: the bridge reports how a job went (1.0's POST jobs/:jobId/status). Only the job's own bridge can;
 * a repeated success is acknowledged, anything after a job is finished is refused.
 */
export const POST = async (request: Request, { params }: { params: Promise<{ jobId: string }> }) => {
  const auth = await authenticateBridge(request)

  if ('error' in auth) return auth.error
  const { jobId } = await params

  if (!isUuid(jobId)) return fail('NOT_FOUND', 'Print job not found')
  const body = ((await readJson(request)) || {}) as Record<string, unknown>
  const db = printingDb()
  const { data: job } = await db.from('forge_print_jobs').select('id, organization_id, bridge_id, status').eq('id', jobId).maybeSingle()

  if (!job || job.organization_id !== auth.bridge.organization_id) return fail('NOT_FOUND', 'Print job not found')
  if (job.bridge_id !== auth.bridge.id) return fail('FORBIDDEN', 'Job is not assigned to this bridge')
  const change = bridgeStatusChange(job.status, body.status)

  if (change.action === 'acknowledge') return ok({ id: job.id, status: job.status })
  if (change.action === 'reject') return fail(change.reason === 'Unknown status.' ? 'BAD_REQUEST' : 'CONFLICT', change.reason)
  const text = (value: unknown, max: number) => (typeof value === 'string' && value.trim() ? value.trim().slice(0, max) : null)
  const message = text(body.message, 2000) ?? text(body.errorMessage, 2000)
  const patch: Record<string, unknown> = { status: change.status }

  if (change.status === 'FAILED') {
    patch.error_code = text(body.errorCode, 120)
    patch.error_message = text(body.errorMessage, 2000) ?? message
  }

  const { data: updated, error } = await db.from('forge_print_jobs').update(patch).eq('id', job.id).select('id, status').single()

  if (error) return fail('CONFLICT', 'This job is finished.')
  const metadata = body.metadata && typeof body.metadata === 'object' && !Array.isArray(body.metadata) ? (body.metadata as Record<string, unknown>) : {}

  await addJobEvent(job.organization_id, job.id, { event: `job.status.${change.status.toLowerCase()}`, status: change.status, message, source: 'bridge', metadata: JSON.stringify(metadata).length <= 8000 ? metadata : {} })

  return ok({ id: updated.id, status: updated.status })
}
