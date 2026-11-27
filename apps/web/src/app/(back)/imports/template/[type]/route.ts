import { NextResponse } from 'next/server'

import { csvResponse } from '@/lib/forgeCsv'
import { FLEET_TEMPLATE_HEADERS } from '@/lib/forgeFleetImportRules'
import { importSession } from '@/lib/forgeImportAccess'
import type { ImportType } from '@/lib/forgeImportRules'
import { importTemplateHeaders, IMPORT_TYPES } from '@/lib/forgeImportRules'

/** Port slice 23: an empty CSV template for an import type (the fleet template for vehicles). It opens in Excel too; save it as CSV or .xlsx (slice 23c). */
export async function GET(_request: Request, { params }: { params: Promise<{ type: string }> }) {
  const { type } = await params

  if (!(IMPORT_TYPES as readonly string[]).includes(type) || !(await importSession())) return NextResponse.json({ error: 'Not found.' }, { status: 404 })
  const headers = type === 'vehicles' ? FLEET_TEMPLATE_HEADERS : importTemplateHeaders(type as ImportType)

  return csvResponse(`import-template-${type.replace(/_/g, '-')}.csv`, headers, [])
}
