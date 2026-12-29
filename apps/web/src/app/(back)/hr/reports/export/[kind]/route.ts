import { NextResponse } from 'next/server'

import { csvResponse } from '@/lib/forgeCsv'
import { hrSession } from '@/lib/forgeHr'
import { HR_REPORTS } from '@/lib/forgeHrReports'

export const dynamic = 'force-dynamic'

/** Slice 49: one HR report as CSV. Each download is audited with how many rows it held. */
export const GET = async (_request: Request, { params }: { params: Promise<{ kind: string }> }) => {
  const session = await hrSession()
  const { kind } = await params
  const report = HR_REPORTS.find(item => item.key === kind)

  if (!session || !report || !session.rights[report.right])
    return NextResponse.json({ error: 'Not found.' }, { status: 404 })
  const { header, rows } = await report.build(session)

  await session.audit('report.exported', 'organization', session.organizationId, {
    report: report.key,
    rows: rows.length
  })

  return csvResponse(`hr-${report.key}-${session.today}.csv`, header, rows)
}
