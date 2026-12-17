import { NextResponse } from 'next/server'

import { writeForgeAudit } from '@/lib/forgeAudit'
import { loadInspection, rightsAt } from '@/lib/forgeSanitation'
import { inspectionPdf } from '@/lib/forgeSanitationInspectionPdf'
import { isUuid } from '@/lib/forgeSanitationRules'
import { sanitationSession } from '@/lib/forgeSanitationServer'

/**
 * Port slice 30d: a completed inspection as a PDF download, for anyone who can see Sanitation at its location (the
 * same file that is emailed). Downloads are written to the audit log.
 */
export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const who = await sanitationSession()
  const { id } = await params
  const inspection = who && isUuid(id) ? await loadInspection(who.organizationId, id) : null

  if (!who || !inspection || !rightsAt(who.rights, inspection.location_id).view) return NextResponse.json({ error: 'Not found.' }, { status: 404 })
  if (inspection.status !== 'completed') return NextResponse.json({ error: 'Only a completed inspection has a PDF.' }, { status: 409 })

  const { pdf, fileName } = await inspectionPdf({ organizationId: who.organizationId, organizationName: who.organizationName, inspection })

  await writeForgeAudit({
    actorUserId: who.userId,
    organizationId: who.organizationId,
    action: 'sanitation.inspection_pdf_downloaded',
    entityType: 'forge_sanitation_inspection',
    entityId: inspection.id,
    afterValue: { inspection_number: inspection.inspection_number, size: pdf.byteLength }
  })

  return new NextResponse(Buffer.from(pdf), {
    headers: {
      'Content-Type': 'application/pdf',
      'Content-Disposition': `attachment; filename="${fileName}"`,
      'Cache-Control': 'no-store'
    }
  })
}
