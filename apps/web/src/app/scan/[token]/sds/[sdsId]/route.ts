import { NextResponse } from 'next/server'

import { loadSdsRow, sdsTarget } from '@/lib/forgeChemicalAccess'
import { recordScanEvent, resolveScanViewer } from '@/lib/forgeScanContext'

import { loadScanSdsContext } from '../data'

/**
 * Port slice 22: open a current SDS from a location QR, no login. Only a current SDS of a chemical listed for that
 * location (approved, with containers in use there) opens.
 */
export async function GET(_request: Request, { params }: { params: Promise<{ token: string; sdsId: string }> }) {
  const { token, sdsId } = await params
  const notFound = () => NextResponse.json({ error: 'Not found.' }, { status: 404 })
  const loaded = await loadScanSdsContext(token)

  if (loaded.kind === 'unavailable') return notFound()
  const viewer = await resolveScanViewer(loaded.qr)
  const entry = loaded.kind === 'ok' ? loaded.entries.find(item => item.sds?.id === sdsId) : undefined

  if (!entry) {
    // A sheet that isn't listed for this QR's location: logged as denied, never opened.
    await recordScanEvent({ qr: loaded.qr, action: 'open_sds', viewer, result: 'denied', metadata: { reason: 'not_listed' } })

    return notFound()
  }

  const sds = await loadSdsRow(loaded.qr.organizationId, sdsId)

  if (!sds || !sds.is_current) return notFound()
  const url = await sdsTarget(loaded.qr.organizationId, sds)

  if (!url) {
    await recordScanEvent({ qr: loaded.qr, action: 'open_sds', viewer, result: 'failed', recordType: 'chemical', recordId: entry.chemicalId, metadata: { sds_id: sdsId } })

    return NextResponse.json({ error: 'Unable to open the safety data sheet.' }, { status: 500 })
  }

  await recordScanEvent({ qr: loaded.qr, action: 'open_sds', viewer, recordType: 'chemical', recordId: entry.chemicalId, metadata: { sds_id: sdsId, product: entry.productName } })

  return NextResponse.redirect(url)
}
