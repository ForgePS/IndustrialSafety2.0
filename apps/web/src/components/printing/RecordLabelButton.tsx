import 'server-only'

import { printGrant, printingDb, printingRights } from '@/lib/forgePrinting'
import { getForgeQrBaseUrl, getForgeQrScanUrl } from '@/lib/forgeQr'
import type { PrintItem } from '@/lib/forgeRecordLabels'

import PrintLabelButton from './PrintLabelButton'

/**
 * Port slice 32c: the Print label button for a module's page. It shows only to people who can print labels (1.0
 * hid its button the same way); the page passes the records' label values (see forgeModuleLabels.ts).
 */
const RecordLabelButton = async (props: {
  module: string
  recordType: string
  items: PrintItem[]
  label?: string
  defaultIncluded?: string[]
  note?: string | null
}) => {
  if (!props.items.length) return null
  const who = await printingRights().catch(() => null)

  if (!who || !printGrant(who)) return null

  return <PrintLabelButton {...props} />
}

export default RecordLabelButton

/** Whether the signed-in person can print labels (for pages that build values only when they'll be used). */
export const canPrintLabels = async () => {
  const who = await printingRights().catch(() => null)

  return Boolean(who && printGrant(who))
}

/** Scan links of a record's active QR codes, by record id; none when the record has no code yet. */
export const qrLinks = async (organizationId: string, targetType: string, targetIds: string[], defaultAction?: string) => {
  const out = new Map<string, string>()

  if (!targetIds.length) return out
  let query = printingDb()
    .from('forge_qr_codes')
    .select('target_id, token, created_at')
    .eq('organization_id', organizationId)
    .eq('target_type', targetType)
    .eq('status', 'active')

  if (defaultAction) query = query.eq('default_action', defaultAction).is('archived_at', null)

  // A long list of ids would make the request too long; a whole list's codes are read and matched here.
  if (targetIds.length <= 50) query = query.in('target_id', targetIds)
  const { data } = await query.order('created_at').limit(10000)
  const wanted = new Set(targetIds)

  for (const row of data || []) if (row.token && wanted.has(row.target_id) && !out.has(row.target_id)) out.set(row.target_id, getForgeQrScanUrl(row.token))

  return out
}

/** A link to a page of 2.0, for records with no QR code of their own (1.0 printed the record's page). */
export const pageLink = (path: string) => getForgeQrBaseUrl() + path
