import { NextResponse } from 'next/server'

import { loadSdsRow, sdsTarget } from '@/lib/forgeChemicalAccess'
import { chemicalSession } from '@/lib/forgeChemicalServer'

/**
 * Port slice 22: open a safety data sheet (any revision) for someone with a chemical permission (chemicals.view or
 * more): an uploaded file through a short-lived signed link, the Document Control document's current file, or the
 * manufacturer's link.
 */
export async function GET(_request: Request, { params }: { params: Promise<{ sdsId: string }> }) {
  const { sdsId } = await params
  const notFound = () => NextResponse.json({ error: 'Not found.' }, { status: 404 })
  const who = await chemicalSession()

  if (!who) return notFound()
  const sds = await loadSdsRow(who.organizationId, sdsId)

  if (!sds) return notFound()
  const url = await sdsTarget(who.organizationId, sds)

  if (!url) return NextResponse.json({ error: 'Unable to open the safety data sheet.' }, { status: 500 })

  return NextResponse.redirect(url)
}
