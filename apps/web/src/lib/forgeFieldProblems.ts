import { createServiceRoleClient } from '@repo/supabase/server'

import { loadReportContext, type ReportContext } from '@/app/scan/[token]/report/reportContext'
import { isId } from '@/lib/fieldOffline/rules'
import { assetWithinScope, getScopedAssets } from '@/lib/forgeAssets'
import type { FieldSession } from '@/lib/forgeField'
import { equipmentScope } from '@/lib/forgeFieldPlaces'
import { compareEquipment } from '@/lib/forgeFieldRules'
import { fetchAllRows } from '@/lib/forgeFetchAll'
import { findQrTokenForLegacyToken } from '@/lib/forgeScanContext'
import { fileIssueReport, type IssueReportResult } from '@/lib/forgeScanIssueReport'
import { ISSUE_PHOTO_MAX } from '@/lib/forgeScanIssues'
import { parseQrActionConfig } from '@/lib/forgeScanRules'

/**
 * Field slice F7b: an equipment problem from the Field app. It is slice 10's scan issue report, reached two ways:
 *
 * - **code:** the QR code the person scanned, with the scan menu's own rule for who may report there;
 * - **asset:** equipment the person may see (assets_equipment.view, within scope) that has a QR code taking reports.
 *
 * Both are worked out again when the report arrives, however long it waited on the phone.
 */

export type ProblemTarget = { assetId?: string | null; code?: string | null }

const db = () => createServiceRoleClient() as any

const NO_CODE = 'This QR code is not active any more, or it belongs to another company.'
const NO_ASSET = 'This equipment is no longer available to you, or it has no QR code that takes problem reports. Report a hazard instead.'

export const problemContext = async (session: FieldSession, { assetId, code }: ProblemTarget): Promise<{ context: ReportContext } | { error: string }> => {
  let context: ReportContext | null = null

  if (code) {
    // Without a connection the phone keeps a 1.0 sticker's token as printed: find the QR copied from it.
    context = await loadReportContext((await findQrTokenForLegacyToken(String(code))) || String(code))
    if (!context || context.qr.organizationId !== session.organizationId) return { error: NO_CODE }
  } else {
    const scope = isId(assetId) ? equipmentScope(session) : null

    if (!scope) return { error: NO_ASSET }

    const { data: asset } = await db().from('forge_assets').select('id, organization_id, custodian_user_id, location_id, division_id').eq('organization_id', session.organizationId).eq('id', assetId).maybeSingle()

    if (!asset || !(await assetWithinScope({ organizationId: session.organizationId, userId: session.userId, scope: scope.permission.scope, asset }))) return { error: NO_ASSET }

    const { data: codes } = await db()
      .from('forge_qr_codes')
      .select('token')
      .eq('organization_id', session.organizationId)
      .eq('target_type', 'asset')
      .eq('target_id', assetId)
      .eq('status', 'active')
      .is('archived_at', null)
      .order('qr_number')
      .limit(10)

    for (const row of (codes || []) as { token: string }[]) {
      const found = await loadReportContext(row.token)

      if (!found?.canReport) continue
      context = found
      break
    }

    if (!context) return { error: NO_ASSET }
  }

  if (!context.canReport || context.viewer.kind !== 'user') return { error: 'You cannot report a problem on this equipment. Report a hazard instead.' }
  if (context.target.type === 'asset' && context.target.status === 'retired') return { error: 'This equipment has been retired, so a problem can’t be reported on it. If it is still a danger, report a hazard.' }

  return { context }
}

export const submitProblem = async (session: FieldSession, input: ProblemTarget & { reportId: string; values: Record<string, unknown>; photoCount: number }): Promise<IssueReportResult> => {
  const found = await problemContext(session, input)

  if ('error' in found) return { ok: false, error: found.error }

  // Photos follow by themselves, so none are named here.
  return fileIssueReport(found.context, { ...input.values, uploadIds: [], reporterName: null }, { reportId: input.reportId, photosToCome: Math.min(Math.max(Math.trunc(input.photoCount) || 0, 0), ISSUE_PHOTO_MAX) })
}

export type ReportableEquipment = { id: string; name: string; number: string; type: string | null; status: string; locationId: string | null; locationName: string | null }

/** The equipment the person may see that takes problem reports. Null when they may not see equipment. */
export const listReportableEquipment = async (session: FieldSession): Promise<ReportableEquipment[] | null> => {
  const scope = equipmentScope(session)

  if (!scope) return null

  const [assets, codes] = await Promise.all([
    getScopedAssets(scope) as Promise<any[]>,
    fetchAllRows(
      () => db().from('forge_qr_codes').select('id, target_id, action_config, expires_at').eq('organization_id', session.organizationId).eq('target_type', 'asset').eq('status', 'active').is('archived_at', null).order('id'),
      'Unable to read QR codes'
    ) as Promise<any[]>
  ])

  const now = Date.now()
  const reportable = new Set(codes.filter(code => (!code.expires_at || Date.parse(code.expires_at) > now) && parseQrActionConfig(code.action_config).reportIssue).map(code => code.target_id))

  return assets
    .filter(asset => asset.status !== 'retired' && reportable.has(asset.id))
    .sort(compareEquipment)
    .map(asset => ({ id: asset.id, name: asset.name, number: asset.asset_number, type: asset.asset_type || null, status: asset.status, locationId: asset.location_id || null, locationName: asset.locations?.name || null }))
}
