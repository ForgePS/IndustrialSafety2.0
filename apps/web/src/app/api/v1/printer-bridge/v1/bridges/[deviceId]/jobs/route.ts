import { apiBase, authenticateBridge, ok } from '@/lib/forgePrinterBridgeApi'
import { newToken, printingDb } from '@/lib/forgePrinting'
import { claimPayload } from '@/lib/forgePrintingRules'

const LINK_MINUTES = 15

/**
 * Port slice 32b: the bridge collects its jobs (1.0's GET bridges/:deviceId/jobs?limit=). Each comes with a link to its
 * PNG, good for 15 minutes, and the PNG's SHA-256 for the bridge to check.
 */
export const GET = async (request: Request, { params }: { params: Promise<{ deviceId: string }> }) => {
  const auth = await authenticateBridge(request, decodeURIComponent((await params).deviceId))

  if ('error' in auth) return auth.error
  const limit = Math.max(1, Number(new URL(request.url).searchParams.get('limit') ?? 10) || 10)
  const db = printingDb()
  const { data: jobs, error } = await db.rpc('forge_bridge_claim_jobs', { p_bridge_id: auth.bridge.id, p_limit: limit })

  await db.from('forge_printer_bridges').update({ last_seen_at: new Date().toISOString() }).eq('id', auth.bridge.id)
  if (error || !jobs?.length) return ok({ items: [] })

  const printerIds = [...new Set(jobs.map((job: any) => job.printer_id).filter(Boolean))]

  const { data: printers } = printerIds.length
    ? await db.from('forge_printers').select('id, windows_queue_name, device_identifier, bluetooth_device_id, bluetooth_saved_id, name, display_name').in('id', printerIds)
    : { data: [] }

  const base = apiBase(request)
  const { data: links } = await db.from('forge_print_job_artifacts').select('job_id, download_token, download_expires_at').in('job_id', jobs.map((job: any) => job.id))
  const items = []

  for (const job of jobs) {
    // The job's link stays the same while it is good (the bridge may still be downloading it); a new one after that.
    const link = (links || []).find((row: any) => row.job_id === job.id)
    let token = link?.download_token as string | null

    if (!token || !link?.download_expires_at || Date.parse(link.download_expires_at) < Date.now() + 60 * 1000) {
      token = newToken()
      await db
        .from('forge_print_job_artifacts')
        .update({ download_token: token, download_expires_at: new Date(Date.now() + LINK_MINUTES * 60 * 1000).toISOString() })
        .eq('job_id', job.id)
    }

    items.push(
      claimPayload({
        job,
        printer: (printers || []).find((printer: any) => printer.id === job.printer_id) || null,
        artifactUrl: `${base}/api/v1/printer-bridge/v1/artifacts/${job.id}.png?token=${token}`
      })
    )
  }

  return ok({ items })
}
