import { NextResponse } from 'next/server'

import { isUuid } from '@/lib/forgeLabelRules'
import { byteaToBuffer, canSeeJob, loadJob, printingDb, printingRights } from '@/lib/forgePrinting'

/** Port slice 32b: a job's label PNG for the people who can see the job (the bridge has its own link). */
export const GET = async (_request: Request, { params }: { params: Promise<{ id: string }> }) => {
  const who = await printingRights()
  const { id } = await params
  const job = who && isUuid(id) ? await loadJob(who.organizationId, id) : null

  if (!who || !job || !canSeeJob(job, who.userId, who.manage)) return new NextResponse('Not found', { status: 404 })
  const { data } = await printingDb().from('forge_print_job_artifacts').select('bytes, content_type').eq('job_id', job.id).maybeSingle()

  if (!data) return new NextResponse('Not found', { status: 404 })
  const bytes = byteaToBuffer(data.bytes)

  return new NextResponse(new Uint8Array(bytes), { headers: { 'Content-Type': data.content_type, 'Cache-Control': 'private, no-store' } })
}
