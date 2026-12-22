import { NextResponse } from 'next/server'

import { csvResponse } from '@/lib/forgeCsv'
import { importSession, maySeePersonalData } from '@/lib/forgeImportAccess'
import { personalHeaders, ROW_STATUS_LABELS } from '@/lib/forgeImportRules'
import { loadImportJob, loadImportRows } from '@/lib/forgeImportServer'

/**
 * Port slice 23: the rows of an import that weren't applied (problems found when checking, or failed while running),
 * with the reason and the original cells, so the file can be fixed and imported again. Columns of private personnel data
 * are left out for someone without personnel.view_sensitive.
 */
export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  const who = await importSession()
  const job = who ? await loadImportJob(who.organizationId, id) : null

  if (!who || !job) return NextResponse.json({ error: 'Not found.' }, { status: 404 })
  const rows = await loadImportRows(job.id, { statuses: ['invalid', 'failed', 'rollback_refused'] })
  const hidden = maySeePersonalData(who.access) ? new Set<string>() : personalHeaders(job.import_type, job.headers || [], job.mapping || {})
  const headers = (job.headers || []).filter(header => !hidden.has(header))

  return csvResponse(
    `${job.job_number}-errors.csv`,
    ['Row', 'Status', 'Problem', ...headers],
    rows.map(row => [row.row_number, ROW_STATUS_LABELS[row.status] || row.status, row.status === 'invalid' ? row.problems.join(' ') : row.status === 'failed' ? row.error : row.rollback_note, ...headers.map(header => row.raw?.[header] ?? '')])
  )
}
