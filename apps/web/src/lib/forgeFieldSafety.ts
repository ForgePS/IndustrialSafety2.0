import { notFound } from 'next/navigation'
import { createServiceRoleClient } from '@repo/supabase/server'

import type { EffectivePermission } from '@/lib/forgeEffectiveAccess'
import type { FieldSession } from '@/lib/forgeField'
import {
  FIELD_JSA_OPEN_STATUSES,
  isFieldPermitNow,
  lotoAckVersion,
  myPermitRoles,
  signatureImageOf,
  sortFieldJsaRuns,
  type FieldJsaRun,
  type FieldLotoProcedure
} from '@/lib/forgeFieldSafetyRules'
import { jsaWithinScope, loadJsa } from '@/lib/forgeJsa'
import { getLockHolderOptions, getLotoPhotos, getLotoProcedureDetail, getLotoSettings, getScopedLotoProcedures, lotoProcedureWithinScope } from '@/lib/forgeLoto'
import { listLotoAcknowledgmentForms } from '@/lib/forgeLotoAcknowledgments'
import { isOpenLockout, lotoReviewOverdue } from '@/lib/forgeLotoRules'
import { companyLocations, listPermits, loadPermit, loadPermitBundle, loadSpace, permitRights, rightsAt } from '@/lib/forgePermitAccess'

/**
 * Field slice F4 (docs/PORT_F4_FIELD_SAFETY.md): what the Field app's LOTO, JSA and permit screens load. Each reads
 * through the module's own scoped loaders and permission checks; nothing here opens a record the desktop page
 * wouldn't. The person's crew rows are the one addition: being on a JSA crew or named on a permit lets them read and
 * sign it.
 */

const db = () => createServiceRoleClient() as any

export const fieldGrant = (session: FieldSession, key: string): EffectivePermission | null =>
  session.access.effective.find(item => item.permissionKey === key && item.allowed) || null

/** The page's module must be on for the person (its menu entry visible) and one of the permissions held. */
export const requireFieldModule = (session: FieldSession, moduleRoute: string, keys: string[]) => {
  if (!session.view.moduleRoutes.has(moduleRoute)) notFound()

  const grant = keys.map(key => fieldGrant(session, key)).find(Boolean)

  if (!grant) notFound()

  return grant
}

/** The person's personnel record in this company (null when they have none). */
export const myPersonnelId = async (session: FieldSession) => {
  const { data } = await db()
    .from('forge_personnel')
    .select('id')
    .eq('organization_id', session.organizationId)
    .eq('auth_user_id', session.userId)
    .is('archived_at', null)
    .order('created_at')
    .limit(1)

  return ((data || [])[0]?.id as string | undefined) || null
}

/** The person's drawn acknowledgments of some records, keyed by resource id (and version when given). */
const mySignatures = async (session: FieldSession, resourceType: string, acknowledgementType: string, resourceIds: string[]) => {
  if (!resourceIds.length) return [] as Array<{ id: string; resource_id: string; resource_version: string | null; acknowledged_at: string; signature_metadata: unknown }>

  const { data } = await db()
    .from('forge_record_acknowledgements')
    .select('id, resource_id, resource_version, acknowledged_at, signature_metadata')
    .eq('organization_id', session.organizationId)
    .eq('resource_type', resourceType)
    .eq('acknowledgement_type', acknowledgementType)
    .eq('user_id', session.userId)
    .in('resource_id', resourceIds.slice(0, 200))

  return (data || []) as Array<{ id: string; resource_id: string; resource_version: string | null; acknowledged_at: string; signature_metadata: unknown }>
}

// ---------------------------------------------------------------------------------------------------------------------
// LOTO
// ---------------------------------------------------------------------------------------------------------------------

/** Procedures in the person's loto.view scope, with whether each machine is locked out now, and the open lockouts. */
export const loadFieldLoto = async (session: FieldSession, grant: EffectivePermission) => {
  const procedures = (await getScopedLotoProcedures({ organizationId: session.organizationId, userId: session.userId, permission: grant })) as any[]
  const ids = procedures.map(row => row.id)

  const { data: lockouts } = ids.length
    ? await db()
        .from('forge_loto_applications')
        .select('id, lockout_number, procedure_id, status, work_description, started_at, forge_loto_application_locks(id, removed_at)')
        .eq('organization_id', session.organizationId)
        .in('status', ['in_progress', 'verified'])
        .in('procedure_id', ids.slice(0, 500))
        .order('started_at', { ascending: false })
    : { data: [] }

  const open = (lockouts || []) as any[]
  const lockedProcedures = new Set(open.map(row => row.procedure_id))
  const byId = new Map(procedures.map(row => [row.id, row]))

  const rows: FieldLotoProcedure[] = procedures.map(row => ({
    id: row.id,
    procedureNumber: row.procedure_number || null,
    title: row.title || 'LOTO procedure',
    status: row.status,
    revision: row.revision_number ?? null,
    assetNumber: row.forge_assets?.asset_number || null,
    assetName: row.forge_assets?.name || null,
    locationId: row.forge_assets?.location_id || null,
    locationName: row.forge_assets?.locations?.name || null,
    lockedOut: lockedProcedures.has(row.id)
  }))

  return {
    procedures: rows,
    lockouts: open.map(row => {
      const procedure = byId.get(row.procedure_id)

      return {
        id: row.id as string,
        number: (row.lockout_number as string) || 'Lockout',
        status: row.status as string,
        work: (row.work_description as string) || null,
        startedAt: row.started_at as string,
        locksOn: ((row.forge_loto_application_locks || []) as any[]).filter(lock => !lock.removed_at).length,
        equipment: [procedure?.forge_assets?.asset_number, procedure?.forge_assets?.name].filter(Boolean).join(' · ') || procedure?.title || 'Equipment',
        locationId: (procedure?.forge_assets?.location_id as string) || null
      }
    })
  }
}

/** One procedure for the field: content, photos, the open lockout, the person's sign-off and what they may do. */
export const loadFieldLotoProcedure = async (session: FieldSession, grant: EffectivePermission, procedureId: string) => {
  const { organizationId, userId } = session

  const { data: procedure } = await db()
    .from('forge_loto_procedures')
    .select('*, forge_assets(id, asset_number, name, location_id, division_id, locations(name))')
    .eq('organization_id', organizationId)
    .eq('id', procedureId)
    .maybeSingle()

  if (!procedure) return null
  if (!(await lotoProcedureWithinScope({ organizationId, userId, scope: grant.scope, procedure }))) return null

  const executeGrant = fieldGrant(session, 'loto.execute')
  const canExecute = executeGrant ? await lotoProcedureWithinScope({ organizationId, userId, scope: executeGrant.scope, procedure }) : false

  const [detail, photos, signatures, settings, holders, policyForms] = await Promise.all([
    getLotoProcedureDetail({ organizationId, procedureId }),
    getLotoPhotos({ organizationId, procedureIds: [procedureId] }),
    mySignatures(session, 'loto_procedure', 'procedure_read', [procedureId]),
    getLotoSettings(organizationId),
    canExecute && executeGrant ? getLockHolderOptions({ organizationId, userId, permission: executeGrant }) : Promise.resolve({ options: [], trainingRequired: null }),
    session.view.moduleRoutes.has('/forms') && fieldGrant(session, 'forms.submit') ? listLotoAcknowledgmentForms(organizationId).catch(() => []) : Promise.resolve([])
  ])

  const version = lotoAckVersion(procedure.revision_number)
  const mine = signatures.find(row => (row.resource_version || '') === version) || null
  const openLockout = (detail.applications as any[]).find(row => isOpenLockout(row.status)) || null

  return {
    procedure,
    energySources: detail.energySources as any[],
    steps: detail.steps as any[],
    photos,
    openLockout: openLockout ? { id: openLockout.id as string, number: (openLockout.lockout_number as string) || 'Lockout', status: openLockout.status as string } : null,
    recentLockouts: (detail.applications as any[]).filter(row => !isOpenLockout(row.status)).slice(0, 5),
    signedAt: mine?.acknowledged_at || null,
    signatureImage: mine ? signatureImageOf(mine.signature_metadata) : null,
    previousRevisionSigned: !mine && signatures.length > 0,
    canExecute,
    holders,
    reviewOverdue: lotoReviewOverdue(procedure, session.todayIso),
    trainingRequired: settings.require_authorized_training ? settings.forge_training_courses?.title || 'authorized employee' : null,
    policyForm: (policyForms as Array<{ id: string; title: string; status: string; currentVersion: number }>).find(form => form.status === 'active' && form.currentVersion > 0) || null
  }
}

// ---------------------------------------------------------------------------------------------------------------------
// JSAs
// ---------------------------------------------------------------------------------------------------------------------

const RUN_SELECT = 'id, jsa_id, execution_number, status, started_at, location_id, stop_reason, locations(name), forge_jsas(id, title, jsa_number, organization_id, created_by, prepared_by_personnel_id, location_id, division_id)'

/** My crew rows on a set of runs (by login, or by my personnel record when the row has no login). */
const myCrewRows = async (session: FieldSession, personnelId: string | null, executionIds?: string[]) => {
  let query = db()
    .from('forge_jsa_execution_participants')
    .select('id, execution_id, user_id, personnel_id, role, acknowledged_at, requires_acknowledgement')
    .eq('organization_id', session.organizationId)
    .or(personnelId ? `user_id.eq.${session.userId},and(user_id.is.null,personnel_id.eq.${personnelId})` : `user_id.eq.${session.userId}`)

  if (executionIds) query = query.in('execution_id', executionIds)

  const { data, error } = await query.limit(500)

  if (error) throw new Error('Unable to load your JSA crews: ' + error.message)

  return (data || []) as Array<{ id: string; execution_id: string; user_id: string | null; personnel_id: string | null; role: string | null; acknowledged_at: string | null; requires_acknowledgement: boolean }>
}

/**
 * Open JSA runs for the Field list: the ones the person is on the crew of, plus open runs of JSAs their jsa_jha.view
 * scope reaches. The location filter is applied by the page.
 */
export const loadFieldJsaRuns = async (session: FieldSession) => {
  const personnelId = await myPersonnelId(session)
  const crew = await myCrewRows(session, personnelId)
  const viewGrant = fieldGrant(session, 'jsa_jha.view')

  const [{ data: mineRuns }, { data: scopedRuns }] = await Promise.all([
    crew.length
      ? db().from('forge_jsa_executions').select(RUN_SELECT).eq('organization_id', session.organizationId).in('id', [...new Set(crew.map(row => row.execution_id))]).in('status', FIELD_JSA_OPEN_STATUSES)
      : Promise.resolve({ data: [] }),
    viewGrant
      ? db().from('forge_jsa_executions').select(RUN_SELECT).eq('organization_id', session.organizationId).in('status', FIELD_JSA_OPEN_STATUSES).order('started_at', { ascending: false }).limit(150)
      : Promise.resolve({ data: [] })
  ])

  const crewByRun = new Map(crew.map(row => [row.execution_id, row]))
  const runs = new Map<string, any>()

  for (const run of (mineRuns || []) as any[]) runs.set(run.id, run)

  const scopeCache = new Map<string, boolean>()

  for (const run of (scopedRuns || []) as any[]) {
    if (runs.has(run.id) || !run.forge_jsas) continue

    if (!scopeCache.has(run.jsa_id)) {
      scopeCache.set(run.jsa_id, await jsaWithinScope({ organizationId: session.organizationId, userId: session.userId, scope: viewGrant?.scope || null, jsa: run.forge_jsas }))
    }

    if (scopeCache.get(run.jsa_id)) runs.set(run.id, run)
  }

  return sortFieldJsaRuns(
    [...runs.values()].map((run): FieldJsaRun & { number: string | null; jsaNumber: string | null; locationName: string | null; stopReason: string | null } => {
      const mine = crewByRun.get(run.id)

      return {
        id: run.id,
        status: run.status,
        title: run.forge_jsas?.title || 'JSA',
        number: run.execution_number || null,
        jsaNumber: run.forge_jsas?.jsa_number || null,
        locationId: run.location_id || run.forge_jsas?.location_id || null,
        locationName: run.locations?.name || null,
        startedAt: run.started_at || null,
        stopReason: run.stop_reason || null,
        mine: Boolean(mine),
        needsMySignature: Boolean(mine && mine.requires_acknowledgement !== false && !mine.acknowledged_at && !['completed', 'canceled'].includes(run.status))
      }
    })
  )
}

/** One run for the Field screen, when the person is on its crew or the JSA is in their jsa_jha.view scope. */
export const loadFieldJsaRun = async (session: FieldSession, executionId: string) => {
  const { organizationId, userId } = session

  const { data: run } = await db().from('forge_jsa_executions').select(RUN_SELECT).eq('organization_id', organizationId).eq('id', executionId).maybeSingle()

  if (!run || !run.forge_jsas) return null

  const personnelId = await myPersonnelId(session)
  const [mine] = await myCrewRows(session, personnelId, [run.id])
  const viewGrant = fieldGrant(session, 'jsa_jha.view')
  const executeGrant = fieldGrant(session, 'jsa_jha.execute')
  const inViewScope = viewGrant ? await jsaWithinScope({ organizationId, userId, scope: viewGrant.scope, jsa: run.forge_jsas }) : false

  if (!mine && !inViewScope) return null

  const canExecute = executeGrant ? await jsaWithinScope({ organizationId, userId, scope: executeGrant.scope, jsa: run.forge_jsas }) : false

  // Crew members read the JSA they sign even when their own view scope wouldn't reach it.
  const jsa = await loadJsa({ organizationId, jsaId: run.jsa_id, userId, permission: (viewGrant || executeGrant) as EffectivePermission, skipScopeCheck: true })

  if (!jsa) return null

  const [{ data: permits }, { data: crew }, signatures] = await Promise.all([
    db()
      .from('forge_jsa_permit_requirements')
      .select('id, permit_type_key, required, conditional_requirement, verification_requirements')
      .eq('organization_id', organizationId)
      .eq('jsa_id', run.jsa_id)
      .order('sort_order'),
    db()
      .from('forge_jsa_execution_participants')
      .select('id, role, user_id, personnel_id, acknowledged_at, requires_acknowledgement, forge_personnel!forge_jsa_execution_participants_personnel_id_fkey(first_name, last_name)')
      .eq('organization_id', organizationId)
      .eq('execution_id', run.id)
      .order('created_at'),
    mySignatures(session, 'jsa', 'execution_briefing', [run.jsa_id])
  ])

  const mySignature = signatures.find(row => row.resource_version === run.id) || null

  return {
    run,
    jsa,
    permits: (permits || []) as { id: string; permit_type_key: string; required: boolean; conditional_requirement: string | null; verification_requirements: string | null }[],
    crew: ((crew || []) as any[]).map(row => ({
      id: row.id as string,
      name: row.forge_personnel ? `${row.forge_personnel.first_name || ''} ${row.forge_personnel.last_name || ''}`.trim() || 'Crew member' : 'Crew member',
      role: (row.role as string) || null,
      signedAt: (row.acknowledged_at as string) || null,
      isMe: row.id === mine?.id
    })),
    participant: mine ? { acknowledgedAt: mine.acknowledged_at, requiresAcknowledgement: mine.requires_acknowledgement !== false } : null,
    signatureImage: mySignature ? signatureImageOf(mySignature.signature_metadata) : null,
    canExecute
  }
}

// ---------------------------------------------------------------------------------------------------------------------
// Permits
// ---------------------------------------------------------------------------------------------------------------------

/** Today's permits the person can see, with their own roles on each. */
export const loadFieldPermits = async (session: FieldSession) => {
  const rights = await permitRights(session.organizationId, session.userId, session.access)

  const [rows, locations, personnelId] = await Promise.all([
    listPermits({ organizationId: session.organizationId, rights, open: true }),
    companyLocations(session.organizationId),
    myPersonnelId(session)
  ])

  const now = new Date()
  const permits = (rows as any[]).filter(row => isFieldPermitNow(row, now))
  const ids = permits.map(row => row.id)

  const { data: people } =
    personnelId && ids.length
      ? await db().from('forge_permit_people').select('permit_id, role').eq('organization_id', session.organizationId).eq('personnel_id', personnelId).is('removed_at', null).in('permit_id', ids.slice(0, 500))
      : { data: [] }

  const rolesByPermit = new Map<string, string[]>()

  for (const row of (people || []) as any[]) rolesByPermit.set(row.permit_id, [...(rolesByPermit.get(row.permit_id) || []), row.role])

  const locationName = new Map(locations.map((location: any) => [location.id, location.name]))

  return permits.map(row => ({
    ...row,
    locationName: (locationName.get(row.location_id) as string) || null,
    myRoles: rolesByPermit.get(row.id) || []
  }))
}

/** One permit for the Field screen: the bundle the desktop page uses, plus the person's place on it and signature. */
export const loadFieldPermit = async (session: FieldSession, permitId: string) => {
  const rights = await permitRights(session.organizationId, session.userId, session.access)
  const permit = await loadPermit(session.organizationId, rights, permitId)

  if (!permit) return null

  const [bundle, locations, space, personnelId, signatures] = await Promise.all([
    loadPermitBundle(session.organizationId, permit),
    companyLocations(session.organizationId),
    permit.space_id ? loadSpace(session.organizationId, permit.space_id) : Promise.resolve(null),
    myPersonnelId(session),
    mySignatures(session, 'permit', 'permit_briefing', [permit.id])
  ])

  const me = myPermitRoles(
    bundle.people.map(person => ({ id: person.id, role: person.role, personnelId: person.personnel_id, removedAt: person.removed_at || null })),
    personnelId
  )

  const { data: signed } = await db()
    .from('forge_record_acknowledgements')
    .select('personnel_id, acknowledged_at')
    .eq('organization_id', session.organizationId)
    .eq('resource_type', 'permit')
    .eq('resource_id', permit.id)
    .eq('acknowledgement_type', 'permit_briefing')

  return {
    permit,
    bundle,
    rightsHere: rightsAt(rights, permit.location_id),
    locationName: (locations.find((location: any) => location.id === permit.location_id)?.name as string) || null,
    space,
    me,
    signedAt: signatures[0]?.acknowledged_at || null,
    signatureImage: signatures[0] ? signatureImageOf(signatures[0].signature_metadata) : null,
    signedPersonnel: new Map(((signed || []) as any[]).filter(row => row.personnel_id).map(row => [row.personnel_id as string, row.acknowledged_at as string]))
  }
}
