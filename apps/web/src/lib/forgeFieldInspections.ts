import { createServiceRoleClient } from '@repo/supabase/server'

import { listRecordEvidence } from '@/lib/forgeEvidence'
import type { EffectivePermission } from '@/lib/forgeEffectiveAccess'
import type { FieldSession } from '@/lib/forgeField'
import { FINISHED_INSPECTION_STATUSES, fieldInspectionGroup, OPEN_INSPECTION_STATUSES } from '@/lib/forgeFieldRules'
import { getFindingCapas } from '@/lib/forgeInspectionCapa'
import { inspectionWithinScope } from '@/lib/forgeInspections'

/**
 * Field slice F3: what the Field app's inspection screens read. Views go through the inspections module's own scope
 * (inspections.view); answering needs inspections.edit and completing inspections.submit, both within their scope,
 * exactly as on the desktop record.
 */

const db = () => createServiceRoleClient() as any

const grantOf = (session: FieldSession, key: string): EffectivePermission | null => session.access.effective.find(item => item.permissionKey === key && item.allowed) || null

const COMPLETED_DAYS = 14

/** Checklist photo descriptions start with this, then the item's id, so the runner can put each photo on its item. */
export const CHECKLIST_PHOTO_PREFIX = 'Checklist photo'
export const checklistPhotoDescription = (itemId: string, prompt: string) => `${CHECKLIST_PHOTO_PREFIX} [${itemId}]: ${prompt}`.slice(0, 500)
export const checklistPhotoItemId = (description: string | null | undefined) => /^Checklist photo \[([0-9a-f-]{36})\]/i.exec(description || '')?.[1] || null

const mayUseInspections = (session: FieldSession) => session.view.moduleRoutes.has('/inspections') && Boolean(grantOf(session, 'inspections.view'))

/** The hub: open inspections the person runs or is assigned, and those they finished in the last two weeks. */
export const listFieldInspections = async (session: FieldSession) => {
  if (!mayUseInspections(session)) return null

  const since = new Date(Date.now() - COMPLETED_DAYS * 86_400_000).toISOString()
  const mine = `inspector_user_id.eq.${session.userId},assigned_to_user_id.eq.${session.userId}`
  const columns = 'id, inspection_number, template_name_snapshot, status, result, inspection_date, completed_at, location_id, locations(name)'

  const [{ data: open, error: openError }, { data: done, error: doneError }] = await Promise.all([
    db().from('forge_inspections').select(columns).eq('organization_id', session.organizationId).or(mine).in('status', OPEN_INSPECTION_STATUSES).order('inspection_date').limit(300),
    db()
      .from('forge_inspections')
      .select(columns)
      .eq('organization_id', session.organizationId)
      .or(mine)
      .in('status', FINISHED_INSPECTION_STATUSES)
      .gte('completed_at', since)
      .order('completed_at', { ascending: false })
      .limit(50)
  ])

  if (openError || doneError) throw new Error('Unable to load inspections: ' + (openError || doneError).message)

  return [...(open || []), ...(done || [])].map((row: any) => ({ ...row, group: fieldInspectionGroup(row, session.todayIso) })).filter(row => row.group)
}

export type FieldInspectionRow = NonNullable<Awaited<ReturnType<typeof listFieldInspections>>>[number]

/** Templates the person can start from, with their question count. */
export const listFieldInspectionTemplates = async (session: FieldSession) => {
  const { data, error } = await db()
    .from('forge_inspection_templates')
    .select('id, name, description, inspection_type, version, forge_inspection_template_items(count)')
    .eq('organization_id', session.organizationId)
    .eq('is_active', true)
    .order('name')

  if (error) throw new Error('Unable to load inspection templates: ' + error.message)

  return (data || []).map((row: any) => ({
    id: row.id as string,
    name: row.name as string,
    description: (row.description as string | null) || null,
    type: (row.inspection_type as string | null) || null,
    questions: Number(row.forge_inspection_template_items?.[0]?.count || 0)
  }))
}

/** One inspection for the runner or its result, or null when it isn't the person's to see. */
export const loadFieldInspection = async (session: FieldSession, inspectionId: string) => {
  const view = mayUseInspections(session) ? grantOf(session, 'inspections.view') : null

  if (!view) return null

  const { data: inspection } = await db().from('forge_inspections').select('*, locations(name)').eq('organization_id', session.organizationId).eq('id', inspectionId).maybeSingle()

  if (!inspection) return null

  const within = (grant: EffectivePermission | null) =>
    grant ? inspectionWithinScope({ organizationId: session.organizationId, userId: session.userId, scope: grant.scope, inspection }) : Promise.resolve(false)

  const [mayView, mayEdit, maySubmit] = await Promise.all([within(view), within(grantOf(session, 'inspections.edit')), within(grantOf(session, 'inspections.submit'))])

  if (!mayView) return null

  const [{ data: items }, { data: findings }, evidence] = await Promise.all([
    db()
      .from('forge_inspection_items')
      .select('id, item_key, section_label, prompt, guidance, response_type, sort_order, is_required, finding_on, code_note, response_value, notes')
      .eq('organization_id', session.organizationId)
      .eq('inspection_id', inspectionId)
      .order('sort_order'),
    db()
      .from('forge_inspection_findings')
      .select('id, inspection_item_id, title, severity, status')
      .eq('organization_id', session.organizationId)
      .eq('inspection_id', inspectionId)
      .order('created_at'),
    listRecordEvidence({ organizationId: session.organizationId, resourceType: 'inspection', resourceId: inspectionId })
  ])

  const capas = findings?.length ? await getFindingCapas({ organizationId: session.organizationId, findingIds: findings.map((finding: any) => finding.id) }) : {}
  const open = OPEN_INSPECTION_STATUSES.includes(inspection.status)

  return {
    inspection,
    items: (items || []) as any[],
    findings: (findings || []).map((finding: any) => ({ ...finding, action: (capas as Record<string, any>)[finding.id] || null })),
    photos: evidence
      .filter(row => row.evidence_type === 'photo')
      .map(row => ({ id: row.id, itemId: checklistPhotoItemId(row.description), fileName: row.file_name })),
    signed: evidence.some(row => row.evidence_type === 'signature'),
    canAnswer: open && mayEdit,
    canComplete: open && mayEdit && maySubmit,
    canUploadPhotos: open && mayEdit && session.view.permissions.has('records.evidence.upload')
  }
}

export type FieldInspection = NonNullable<Awaited<ReturnType<typeof loadFieldInspection>>>
