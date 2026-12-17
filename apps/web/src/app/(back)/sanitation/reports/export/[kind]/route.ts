import { NextResponse } from 'next/server'

import { writeForgeAudit } from '@/lib/forgeAudit'
import { csvResponse } from '@/lib/forgeCsv'
import { companyTimeZone, viewGrant } from '@/lib/forgeSanitation'
import { reportTable } from '@/lib/forgeSanitationReports'
import { exportFileName, isExportKind, MAX_EXPORT_ROWS, parseReportRange, reportDateTime } from '@/lib/forgeSanitationReportRules'
import { isUuid } from '@/lib/forgeSanitationRules'
import { sanitationSession } from '@/lib/forgeSanitationServer'

/**
 * Port slice 30d: one kind of sanitation record as CSV (1.0's export/:kind). Anyone with a sanitation permission
 * exports the records at their locations; ?location narrows to one of them and ?from/?to (YYYY-MM-DD, in the company's
 * time zone) to a date range. Each export is written to the audit log.
 */
export async function GET(request: Request, { params }: { params: Promise<{ kind: string }> }) {
  const who = await sanitationSession()
  const { kind } = await params

  if (!who || !isExportKind(kind)) return NextResponse.json({ error: 'Not found.' }, { status: 404 })
  const grant = viewGrant(who.rights)

  if (!grant) return NextResponse.json({ error: 'Not found.' }, { status: 404 })
  const search = new URL(request.url).searchParams
  const timeZone = await companyTimeZone(who.organizationId)
  const { range, error } = parseReportRange(search.get('from'), search.get('to'), timeZone)

  if (error) return NextResponse.json({ error }, { status: 400 })
  const location = search.get('location')
  const locationId = isUuid(location) ? location : null

  const table = await reportTable({ kind, organizationId: who.organizationId, grant, locationId, range, limit: MAX_EXPORT_ROWS })

  await writeForgeAudit({
    actorUserId: who.userId,
    organizationId: who.organizationId,
    action: 'sanitation.exported',
    entityType: 'sanitation_export',
    entityId: kind,
    afterValue: { kind, rows: table.rows.length, total: table.total, location_id: locationId, from: range?.from || null, to: range?.to || null }
  })

  const today = reportDateTime(new Date().toISOString(), timeZone).slice(0, 10)

  return csvResponse(exportFileName(kind, today, range), table.header, table.rows)
}
