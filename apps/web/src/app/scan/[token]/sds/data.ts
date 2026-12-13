import { createServiceRoleClient } from '@repo/supabase/server'

import { currentSdsByChemical } from '@/lib/forgeChemicalAccess'
import { selectAllPages, selectInChunks } from '@/lib/forgeInChunks'
import type { ScanQr, ScanTarget } from '@/lib/forgeScanContext'
import { loadScanQr, loadScanTarget } from '@/lib/forgeScanContext'

/**
 * Port slice 22: the safety data sheets a location QR shows (right-to-know, 1910.1200(g)(8)): approved or restricted
 * chemicals with containers in use at the location, each with its current SDS. Only what an SDS index needs: product
 * name, manufacturer, signal word, pictograms and the SDS itself. Loaded fresh from the token every time.
 */

const db = () => createServiceRoleClient() as any

export type ScanSdsEntry = {
  chemicalId: string
  productName: string
  manufacturer: string | null
  signalWord: string
  pictograms: string[]
  sds: { id: string; revisionDate: string; language: string } | null
}

/** The chemicals in use at a location, for the location QR's SDS list. No permission check: the QR is the authority. */
export const locationSdsEntries = async (organizationId: string, locationId: string): Promise<ScanSdsEntry[]> => {
  // A request returns at most 1,000 rows: read the containers page by page, up to the same 10,000 as before.
  const { data: containerRows } = await selectAllPages<any>((from, to) =>
    db().from('forge_chemical_containers').select('chemical_id').eq('organization_id', organizationId).eq('location_id', locationId).eq('status', 'in_use').order('id').range(from, to)
  )

  const containers = (containerRows || []).slice(0, 10000)

  const ids = [...new Set<string>(((containers || []) as any[]).map(row => row.chemical_id))]

  if (!ids.length) return []

  const { data: chemicals } = await selectInChunks<any>(ids, slice =>
    db()
      .from('forge_chemicals')
      .select('id, product_name, manufacturer, signal_word, pictograms, status')
      .eq('organization_id', organizationId)
      .in('id', slice)
      .in('status', ['approved', 'restricted'])
      .order('id')
  )

  const sds = await currentSdsByChemical(
    organizationId,
    ((chemicals || []) as any[]).map(row => row.id)
  )

  return ((chemicals || []) as any[])
    .map(row => {
      const current = sds.get(row.id)

      return {
        chemicalId: row.id as string,
        productName: row.product_name as string,
        manufacturer: (row.manufacturer as string) || null,
        signalWord: row.signal_word as string,
        pictograms: (row.pictograms || []) as string[],
        sds: current ? { id: current.id, revisionDate: current.revision_date, language: current.language } : null
      }
    })
    .sort((a, b) => a.productName.localeCompare(b.productName))
}

/** Whether a location QR offers the SDS list: there is at least one approved chemical in use there. */
export const locationHasSds = async (organizationId: string, locationId: string) => (await locationSdsEntries(organizationId, locationId)).length > 0

export type ScanSdsContext = { kind: 'unavailable' } | { kind: 'not_location'; qr: ScanQr; target: ScanTarget } | { kind: 'ok'; qr: ScanQr; target: ScanTarget & { type: 'location' }; entries: ScanSdsEntry[] }

export const loadScanSdsContext = async (token: string): Promise<ScanSdsContext> => {
  const qr = await loadScanQr(String(token || ''))

  if (!qr) return { kind: 'unavailable' }
  const target = await loadScanTarget(qr)

  if (!target) return { kind: 'unavailable' }
  if (target.type !== 'location') return { kind: 'not_location', qr, target }

  return { kind: 'ok', qr, target, entries: await locationSdsEntries(qr.organizationId, target.locationId) }
}
