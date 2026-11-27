import { NextResponse } from 'next/server'

import { csvResponse } from '@/lib/forgeCsv'
import { importSession } from '@/lib/forgeImportAccess'
import { ROW_STATUS_LABELS } from '@/lib/forgeImportRules'
import { loadImportJob, loadImportRows } from '@/lib/forgeImportServer'

/**
 * Port slice 23: the rows of an import that weren't applied (problems found when checking, or failed while running),
 * with the reason and the original cells, so the file can be fixed and imported again.
 */
export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  const who = await importSession()
  const job = who ? await loadImportJob(who.organizationId, id) : null

  if (!who || !job) return NextResponse.json({ error: 'Not found.' }, { status: 404 })
  const rows = await loadImportRows(job.id, { statuses: ['invalid', 'failed', 'rollback_refused'] })
  const headers = job.headers || []

  return csvResponse(
    `${job.job_number}-errors.csv`,
    ['Row', 'Status', 'Problem', ...headers],
    rows.map(row => [row.row_number, ROW_STATUS_LABELS[row.status] || row.status, row.status === 'invalid' ? row.problems.join(' ') : row.status === 'failed' ? row.error : row.rollback_note, ...headers.map(header => row.raw?.[header] ?? '')])
  )
}
