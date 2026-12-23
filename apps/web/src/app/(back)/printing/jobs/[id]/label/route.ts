import { NextResponse } from 'next/server'

import { isUuid } from '@/lib/forgeLabelRules'
import { canSeeJob, jobLabel, loadJob, printingRights } from '@/lib/forgePrinting'

/** Port slice 32b: a job's label for the people who can see the job (the bridge has its own link); 1.0's, if copied. */
export const GET = async (_request: Request, { params }: { params: Promise<{ id: string }> }) => {
  const who = await printingRights()
  const { id } = await params
  const job = who && isUuid(id) ? await loadJob(who.organizationId, id) : null

  if (!who || !job || !canSeeJob(job, who.userId, who.manage)) return new NextResponse('Not found', { status: 404 })
  const label = await jobLabel(job.id)

  if (!label) return new NextResponse('Not found', { status: 404 })

  return new NextResponse(new Uint8Array(label.bytes), { headers: { 'Content-Type': label.contentType, 'Cache-Control': 'private, no-store' } })
}
