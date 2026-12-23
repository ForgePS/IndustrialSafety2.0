import { createServiceRoleClient } from '@repo/supabase/server'

import { assetWithinScope, getScopedAssets } from '@/lib/forgeAssets'
import { getScopedCorrectiveActions } from '@/lib/forgeCorrectiveActions'
import type { EffectivePermission } from '@/lib/forgeEffectiveAccess'
import type { FieldSession } from '@/lib/forgeField'
import { compareEquipment, OPEN_ACTION_STATUSES, OPEN_INSPECTION_STATUSES } from '@/lib/forgeFieldRules'
import { getScopedIncidents } from '@/lib/forgeIncidents'
import { getScopedInspections } from '@/lib/forgeInspections'
import { getLotoProceduresForAsset, getScopedLockouts } from '@/lib/forgeLoto'
import { listObservations } from '@/lib/forgeObservations'
import { listPermits, permitRights } from '@/lib/forgePermitAccess'
import { OPEN_STATUSES as OPEN_PERMIT_STATUSES } from '@/lib/forgePermitRules'
import { parseQrActionConfig } from '@/lib/forgeScanRules'

/**
 * Field slice F2: what the Field app's equipment and location pages read. Every list goes through its module's scoped
 * loader with the person's own view permission, so a page never shows a record the person couldn't open on the full
 * site. A module the company doesn't have, or the person can't see, is left out.
 */

const db = () => createServiceRoleClient() as any

const grantOf = (session: FieldSession, key: string): EffectivePermission | null => session.access.effective.find(item => item.permissionKey === key && item.allowed) || null

/** A module's list, when its menu entry is visible and the person has its view permission. */
const scopeFor = (session: FieldSession, route: string, key: string) => {
  const permission = session.view.moduleRoutes.has(route) ? grantOf(session, key) : null

  return permission ? { organizationId: session.organizationId, userId: session.userId, permission } : null
}

const quietly = async <T>(label: string, load: () => Promise<T>): Promise<T | null> => {
  try {
    return await load()
  } catch (error) {
    console.error(`[field] ${label} could not be loaded`, error)

    return null
  }
}

const ASSET_COLUMNS = 'id, organization_id, asset_number, name, asset_type, status, serial_number, manufacturer, model, location_id, division_id, custodian_user_id, locations(name)'

export const equipmentScope = (session: FieldSession) => scopeFor(session, '/assets', 'assets_equipment.view')

/** May change this asset's service status here: the scan menu's rule for signed-in members, within their asset scope. */
const mayChangeService = (session: FieldSession) => Boolean(grantOf(session, 'qr_management.service_status') || grantOf(session, 'assets_equipment.edit'))

// ---------------------------------------------------------------------------------------------------------------------
// Equipment
// ---------------------------------------------------------------------------------------------------------------------

export const listFieldEquipment = async (session: FieldSession) => {
  const scope = equipmentScope(session)

  if (!scope) return null

  const assets = (await getScopedAssets(scope)) as any[]

  return assets.sort(compareEquipment)
}

/** One asset for its Field page, or null when it isn't the person's to see. */
export const loadFieldEquipment = async (session: FieldSession, assetId: string) => {
  const scope = equipmentScope(session)

  if (!scope) return null

  const { data: asset } = await db().from('forge_assets').select(ASSET_COLUMNS).eq('organization_id', session.organizationId).eq('id', assetId).maybeSingle()

  if (!asset || !(await assetWithinScope({ organizationId: session.organizationId, userId: session.userId, scope: scope.permission.scope, asset }))) return null

  const showLoto = session.view.moduleRoutes.has('/loto') && Boolean(grantOf(session, 'loto.view'))
  const showInspections = Boolean(scopeFor(session, '/inspections', 'inspections.view'))

  const [history, qrCodes, inspections, issues, procedures] = await Promise.all([
    quietly('status history', async () => {
      const { data } = await db()
        .from('forge_asset_status_history')
        .select('id, from_status, to_status, reason, source, actor_name, changed_at')
        .eq('organization_id', session.organizationId)
        .eq('asset_id', assetId)
        .order('changed_at', { ascending: false })
        .limit(10)

      return (data || []) as any[]
    }),
    quietly('QR codes', async () => {
      const { data } = await db()
        .from('forge_qr_codes')
        .select('id, qr_number, token, name, default_action, action_config, expires_at')
        .eq('organization_id', session.organizationId)
        .eq('target_type', 'asset')
        .eq('target_id', assetId)
        .eq('status', 'active')
        .is('archived_at', null)
        .order('qr_number')

      return (data || []) as any[]
    }),
    showInspections
      ? quietly('inspections', async () => {
          const { data } = await db()
            .from('forge_inspections')
            .select('id, inspection_number, template_name_snapshot, status, result, inspection_date, completed_at')
            .eq('organization_id', session.organizationId)
            .eq('asset_id', assetId)
            .order('inspection_date', { ascending: false })
            .limit(5)

          return (data || []) as any[]
        })
      : Promise.resolve(null),
    quietly('issues', async () => {
      const { data } = await db()
        .from('forge_qr_issue_reports')
        .select('id, title, priority, immediate_hazard, created_at, corrective_action_id')
        .eq('organization_id', session.organizationId)
        .eq('asset_id', assetId)
        .order('created_at', { ascending: false })
        .limit(20)

      const rows = (data || []) as any[]
      const actionIds = rows.map(row => row.corrective_action_id).filter(Boolean)

      if (!actionIds.length) return []

      const { data: actions } = await db()
        .from('forge_corrective_actions')
        .select('id, action_number, status, due_at')
        .eq('organization_id', session.organizationId)
        .in('id', actionIds)
        .in('status', OPEN_ACTION_STATUSES.concat('pending_verification'))

      const open = new Map<string, any>((actions || []).map((action: any) => [action.id, action]))

      return rows.filter(row => open.has(row.corrective_action_id)).map(row => ({ ...row, action: open.get(row.corrective_action_id) }))
    }),
    showLoto ? quietly('LOTO procedures', () => getLotoProceduresForAsset({ organizationId: session.organizationId, assetId })) : Promise.resolve(null)
  ])

  const reason = history?.find(row => row.to_status === 'out_of_service')?.reason || null

  const canChangeService =
    mayChangeService(session) &&
    (await assetWithinScope({
      organizationId: session.organizationId,
      userId: session.userId,
      scope: (grantOf(session, 'qr_management.service_status') || grantOf(session, 'assets_equipment.edit'))?.scope || null,
      asset
    }))

  return {
    asset,
    outOfServiceReason: asset.status === 'out_of_service' ? reason : null,
    history: history || [],
    qrCodes: qrCodes || [],
    canReportProblem: (qrCodes || []).some(qr => (!qr.expires_at || Date.parse(qr.expires_at) > Date.now()) && parseQrActionConfig(qr.action_config).reportIssue),
    inspections,
    issues: issues || [],
    procedures: procedures ? (procedures as any[]).filter(procedure => procedure.status === 'approved') : null,
    canChangeService
  }
}

export type FieldEquipment = NonNullable<Awaited<ReturnType<typeof loadFieldEquipment>>>

// ---------------------------------------------------------------------------------------------------------------------
// Location
// ---------------------------------------------------------------------------------------------------------------------

const RECENT_DAYS = 7

const daysAgoIso = (days: number) => new Date(Date.now() - days * 86_400_000).toISOString()

/** A location's Field overview: what's open there now. Null when the location isn't one the person can pick. */
export const loadFieldLocation = async (session: FieldSession, locationId: string) => {
  const location = session.locations.find(item => item.id === locationId)

  if (!location) return null

  const here = (row: any) => row?.location_id === locationId
  const since = daysAgoIso(RECENT_DAYS)
  const inspectionsScope = scopeFor(session, '/inspections', 'inspections.view')
  const actionsScope = scopeFor(session, '/corrective-actions', 'corrective_actions.view')
  const lotoScope = scopeFor(session, '/loto', 'loto.view')
  const incidentsScope = scopeFor(session, '/incidents', 'incidents.view')
  const observationsScope = scopeFor(session, '/observations', 'observations.view')
  const equipment = equipmentScope(session)
  const showPermits = session.view.moduleRoutes.has('/permits')

  const [inspections, actions, lockouts, permits, incidents, observations, assets] = await Promise.all([
    inspectionsScope ? quietly('inspections', async () => (await getScopedInspections(inspectionsScope)).filter((row: any) => here(row) && OPEN_INSPECTION_STATUSES.includes(row.status))) : null,
    actionsScope ? quietly('corrective actions', async () => (await getScopedCorrectiveActions(actionsScope)).filter((row: any) => here(row) && OPEN_ACTION_STATUSES.includes(row.status))) : null,
    lotoScope ? quietly('lockouts', async () => (await getScopedLockouts({ ...lotoScope, view: 'open' })).filter((row: any) => row.forge_assets?.location_id === locationId)) : null,
    showPermits
      ? quietly('permits', async () => {
          const rights = await permitRights(session.organizationId, session.userId, session.access)

          return ((await listPermits({ organizationId: session.organizationId, rights, open: true })) as any[]).filter(
            row => here(row) && OPEN_PERMIT_STATUSES.includes(row.status)
          )
        })
      : null,
    incidentsScope ? quietly('incidents', async () => (await getScopedIncidents(incidentsScope)).filter((row: any) => here(row) && String(row.occurred_at || row.created_at) >= since)) : null,
    observationsScope ? quietly('observations', async () => ((await listObservations(observationsScope)) as any[]).filter(row => here(row) && String(row.occurred_at || row.created_at) >= since)) : null,
    equipment ? quietly('equipment', async () => ((await getScopedAssets(equipment)) as any[]).filter(here)) : null
  ])

  return {
    location,
    recentDays: RECENT_DAYS,
    inspections,
    actions,
    lockouts,
    permits,
    incidents,
    observations,
    equipment: assets ? { total: assets.length, outOfService: assets.filter(asset => asset.status === 'out_of_service') } : null
  }
}
