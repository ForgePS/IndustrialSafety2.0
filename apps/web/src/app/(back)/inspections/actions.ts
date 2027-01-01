'use server'

import { revalidatePath } from 'next/cache'
import { createServiceRoleClient } from '@repo/supabase/server'
import { getEffectiveForm } from '@/lib/forgeForms'
import { getEffectiveLookup } from '@/lib/forgeLookups'
import { createCapaForFinding, createCapasForInspectionFindings } from '@/lib/forgeInspectionCapa'
import { findingNeedsCapa, isEditableInspectionFindingStatus } from '@/lib/forgeInspectionCapaRules'
import { inspectionWithinScope } from '@/lib/forgeInspections'
import { createRecordLink } from '@/lib/forgeRecordLinks'
import { createRisk } from '@/lib/forgeRiskRegister'
import { answerNeedsNotes, answerReason, scanFindingTitle, unraisedItems } from '@/lib/forgeScanInspectionRules'
import { personnelRecordWithinScope } from '@/lib/forgeScope'
import { requireTenantPermission } from '@/lib/forgeTenantAuth'

export type InspectionFormValues = Record<string, string | boolean | null>

const cleanText = (value: unknown) => {
  if (typeof value !== 'string') return null
  const cleaned = value.trim()
  return cleaned ? cleaned : null
}

const writeActivity = async ({
  supabase,
  organizationId,
  inspectionId,
  actorUserId,
  activityType,
  message,
  metadata = {}
}: {
  supabase: any
  organizationId: string
  inspectionId: string
  actorUserId: string
  activityType: string
  message?: string | null
  metadata?: Record<string, unknown>
}) => {
  await supabase.from('forge_inspection_activity').insert({
    organization_id: organizationId,
    inspection_id: inspectionId,
    activity_type: activityType,
    message: message || null,
    actor_user_id: actorUserId,
    metadata
  })
}

const writeAudit = async ({
  supabase,
  actorUserId,
  organizationId,
  action,
  entityType,
  entityId,
  before,
  after
}: {
  supabase: any
  actorUserId: string
  organizationId: string
  action: string
  entityType: string
  entityId: string
  before?: unknown
  after?: unknown
}) => {
  await supabase.from('forge_creator_audit_log').insert({
    actor_user_id: actorUserId,
    organization_id: organizationId,
    action,
    entity_type: entityType,
    entity_id: entityId,
    before_value: before ?? null,
    after_value: after ?? null
  })
}

const validateForm = async ({
  organizationId,
  values
}: {
  organizationId: string
  values: InspectionFormValues
}) => {
  const form = await getEffectiveForm({ organizationId, formKey: 'inspections.general' })
  if (!form) return { error: 'General Inspection form is not configured.' }

  for (const field of form.fields) {
    const value = values[field.key]
    if (field.required && (value == null || value === '')) {
      return { error: field.label + ' is required.' }
    }

    if (field.fieldType === 'select' && field.lookupOptions.length && value) {
      if (!field.lookupOptions.some(option => option.key === value)) {
        return { error: field.label + ' contains an invalid option.' }
      }
    }
  }

  return { form }
}

const validateLocationDivision = async ({
  supabase,
  organizationId,
  locationId,
  divisionId
}: {
  supabase: any
  organizationId: string
  locationId: string | null
  divisionId: string | null
}) => {
  if (locationId) {
    const { data } = await supabase.from('locations').select('id').eq('organization_id', organizationId).eq('id', locationId).eq('is_active', true).maybeSingle()
    if (!data) return 'Selected Location does not belong to this company.'
  }

  if (divisionId) {
    const { data } = await supabase.from('divisions').select('id').eq('organization_id', organizationId).eq('id', divisionId).eq('is_active', true).maybeSingle()
    if (!data) return 'Selected Division does not belong to this company.'
  }

  return null
}

const buildInspectionPayload = (values: InspectionFormValues) => ({
  template_id: cleanText(values.template_id),
  inspection_date: cleanText(values.inspection_date),
  location_id: cleanText(values.location_id),
  division_id: cleanText(values.division_id),
  inspector_personnel_id: cleanText(values.inspector_personnel_id),
  result: cleanText(values.result),
  notes: cleanText(values.notes)
})

export const createInspection = async (values: InspectionFormValues) => {
  const context = await requireTenantPermission('inspections.create')
  const organizationId = context.activeOrganization.id
  const validation = await validateForm({ organizationId, values })
  if ('error' in validation) return validation

  const payload = buildInspectionPayload(values)
  if (!payload.template_id || !payload.inspection_date || !payload.location_id) {
    return { error: 'Inspection Template, Inspection Date, and Location are required.' }
  }

  const supabase = createServiceRoleClient() as any

  const [{ data: template }, assignmentError] = await Promise.all([
    supabase
      .from('forge_inspection_templates')
      .select('*, forge_inspection_template_items(*)')
      .eq('organization_id', organizationId)
      .eq('id', payload.template_id)
      .eq('is_active', true)
      .maybeSingle(),
    validateLocationDivision({
      supabase,
      organizationId,
      locationId: payload.location_id,
      divisionId: payload.division_id
    })
  ])

  if (!template) return { error: 'Inspection Template not found.' }
  if (assignmentError) return { error: assignmentError }

  if (payload.inspector_personnel_id) {
    const { data: person } = await supabase
      .from('forge_personnel')
      .select('*')
      .eq('organization_id', organizationId)
      .eq('id', payload.inspector_personnel_id)
      .is('archived_at', null)
      .maybeSingle()

    if (!person) return { error: 'Inspector Personnel record not found.' }

    const personAllowed = await personnelRecordWithinScope({
      organizationId,
      userId: context.user.id,
      scope: context.permission.scope,
      record: person
    })

    if (!personAllowed) return { error: 'Selected Inspector is outside your access scope.' }
  }

  const scopeAllowed = await inspectionWithinScope({
    organizationId,
    userId: context.user.id,
    scope: context.permission.scope,
    inspection: {
      organization_id: organizationId,
      inspector_user_id: context.user.id,
      location_id: payload.location_id,
      division_id: payload.division_id
    }
  })

  if (!scopeAllowed) return { error: 'The selected inspection assignment is outside your create scope.' }

  const { data: inspectionNumber, error: numberError } = await supabase
    .rpc('next_forge_inspection_number', { p_organization_id: organizationId })

  if (numberError || !inspectionNumber) {
    return { error: numberError?.message ?? 'Unable to generate inspection number.' }
  }

  const { data: inspection, error } = await supabase
    .from('forge_inspections')
    .insert({
      organization_id: organizationId,
      inspection_number: inspectionNumber,
      template_id: template.id,
      template_name_snapshot: template.name,
      template_version_snapshot: template.version,
      status: 'draft',
      inspection_date: payload.inspection_date,
      location_id: payload.location_id,
      division_id: payload.division_id,
      inspector_user_id: context.user.id,
      inspector_personnel_id: payload.inspector_personnel_id,
      result: payload.result,
      notes: payload.notes,
      created_by: context.user.id,
      updated_by: context.user.id
    })
    .select('*')
    .single()

  if (error || !inspection) return { error: error?.message ?? 'Unable to create inspection.' }

  const templateItems = (template.forge_inspection_template_items || [])
    .slice()
    .sort((a: any, b: any) => a.sort_order - b.sort_order)

  if (templateItems.length) {
    const { error: itemsError } = await supabase.from('forge_inspection_items').insert(
      templateItems.map((item: any) => ({
        organization_id: organizationId,
        inspection_id: inspection.id,
        template_item_id: item.id,
        item_key: item.item_key,
        section_key: item.section_key,
        section_label: item.section_label,
        prompt: item.prompt,
        guidance: item.guidance,
        response_type: item.response_type,
        sort_order: item.sort_order,
        is_required: item.is_required,
        finding_on: item.finding_on,
        code_note: item.code_note
      }))
    )

    if (itemsError) {
      await supabase.from('forge_inspections').delete().eq('id', inspection.id)
      return { error: itemsError.message }
    }
  }

  await writeActivity({
    supabase,
    organizationId,
    inspectionId: inspection.id,
    actorUserId: context.user.id,
    activityType: 'created',
    message: 'Inspection created from template ' + template.name + '.'
  })

  await writeAudit({
    supabase,
    actorUserId: context.user.id,
    organizationId,
    action: 'inspection.created',
    entityType: 'inspection',
    entityId: inspection.id,
    after: inspection
  })

  revalidatePath('/inspections')
  return { id: inspection.id, message: 'Inspection created.' }
}

export const updateInspection = async ({
  inspectionId,
  values
}: {
  inspectionId: string
  values: InspectionFormValues
}) => {
  const context = await requireTenantPermission('inspections.edit')
  const organizationId = context.activeOrganization.id
  const validation = await validateForm({ organizationId, values })
  if ('error' in validation) return validation

  const supabase = createServiceRoleClient() as any
  const { data: before } = await supabase.from('forge_inspections').select('*').eq('organization_id', organizationId).eq('id', inspectionId).maybeSingle()
  if (!before) return { error: 'Inspection not found.' }
  if (!['draft','in_progress','returned'].includes(before.status)) return { error: 'This inspection is read-only in its current status.' }

  const allowed = await inspectionWithinScope({
    organizationId,
    userId: context.user.id,
    scope: context.permission.scope,
    inspection: before
  })
  if (!allowed) return { error: 'This inspection is outside your edit scope.' }

  const payload = buildInspectionPayload(values)

  const assignmentError = await validateLocationDivision({
    supabase,
    organizationId,
    locationId: payload.location_id,
    divisionId: payload.division_id
  })
  if (assignmentError) return { error: assignmentError }

  const { data: after, error } = await supabase
    .from('forge_inspections')
    .update({
      inspection_date: payload.inspection_date || before.inspection_date,
      location_id: payload.location_id,
      division_id: payload.division_id,
      inspector_personnel_id: payload.inspector_personnel_id,
      result: payload.result,
      notes: payload.notes,
      updated_by: context.user.id,
      updated_at: new Date().toISOString()
    })
    .eq('organization_id', organizationId)
    .eq('id', inspectionId)
    .select('*')
    .single()

  if (error || !after) return { error: error?.message ?? 'Unable to update inspection.' }

  await writeActivity({
    supabase,
    organizationId,
    inspectionId,
    actorUserId: context.user.id,
    activityType: 'updated',
    message: 'Inspection details updated.'
  })

  await writeAudit({
    supabase,
    actorUserId: context.user.id,
    organizationId,
    action: 'inspection.updated',
    entityType: 'inspection',
    entityId: inspectionId,
    before,
    after
  })

  revalidatePath('/inspections')
  revalidatePath('/inspections/' + inspectionId)
  return { message: 'Inspection updated.' }
}

export const saveInspectionItem = async ({
  inspectionId,
  itemId,
  responseValue,
  notes
}: {
  inspectionId: string
  itemId: string
  responseValue: string
  notes: string
}) => {
  const context = await requireTenantPermission('inspections.edit')
  const organizationId = context.activeOrganization.id
  const supabase = createServiceRoleClient() as any

  const [{ data: inspection }, { data: item }] = await Promise.all([
    supabase.from('forge_inspections').select('*').eq('organization_id', organizationId).eq('id', inspectionId).maybeSingle(),
    supabase.from('forge_inspection_items').select('*').eq('organization_id', organizationId).eq('inspection_id', inspectionId).eq('id', itemId).maybeSingle()
  ])

  if (!inspection || !item) return { error: 'Inspection item not found.' }
  if (!['draft','in_progress','returned'].includes(inspection.status)) return { error: 'This checklist is read-only in its current status.' }

  const allowed = await inspectionWithinScope({
    organizationId,
    userId: context.user.id,
    scope: context.permission.scope,
    inspection
  })
  if (!allowed) return { error: 'This inspection is outside your edit scope.' }

  const allowedResponses: Record<string, string[]> = {
    pass_fail_na: ['pass','fail','na'],
    yes_no_na: ['yes','no','na']
  }

  if (allowedResponses[item.response_type] && !allowedResponses[item.response_type].includes(responseValue)) {
    return { error: 'Invalid checklist response.' }
  }

  const now = new Date().toISOString()
  const { data: after, error } = await supabase
    .from('forge_inspection_items')
    .update({
      response_value: responseValue || null,
      notes: notes.trim() || null,
      responded_by: context.user.id,
      responded_at: now
    })
    .eq('id', itemId)
    .select('*')
    .single()

  if (error || !after) return { error: error?.message ?? 'Unable to save checklist item.' }

  if (inspection.status === 'draft' || inspection.status === 'returned') {
    await supabase
      .from('forge_inspections')
      .update({
        status: 'in_progress',
        started_at: inspection.started_at || now,
        returned_at: null,
        returned_by: null,
        return_reason: null,
        updated_by: context.user.id,
        updated_at: now
      })
      .eq('id', inspectionId)
  }

  await writeAudit({
    supabase,
    actorUserId: context.user.id,
    organizationId,
    action: 'inspection.item_updated',
    entityType: 'inspection_item',
    entityId: itemId,
    before: item,
    after
  })

  revalidatePath('/inspections/' + inspectionId)
  return { message: 'Checklist item saved.' }
}

export const createInspectionFinding = async ({
  inspectionId,
  itemId,
  title,
  description,
  severity,
  dueDate
}: {
  inspectionId: string
  itemId?: string | null
  title: string
  description: string
  severity: string
  dueDate?: string | null
}) => {
  const context = await requireTenantPermission('inspections.edit')
  const organizationId = context.activeOrganization.id
  const supabase = createServiceRoleClient() as any

  const { data: inspection } = await supabase.from('forge_inspections').select('*').eq('organization_id', organizationId).eq('id', inspectionId).maybeSingle()
  if (!inspection) return { error: 'Inspection not found.' }

  const allowed = await inspectionWithinScope({
    organizationId,
    userId: context.user.id,
    scope: context.permission.scope,
    inspection
  })
  if (!allowed) return { error: 'This inspection is outside your edit scope.' }

  if (!title.trim()) return { error: 'Finding title is required.' }

  const severityLookup = await getEffectiveLookup({
    organizationId,
    lookupKey: 'inspections.finding_severity'
  })

  if (!severityLookup.options.some(option => option.key === severity)) {
    return { error: 'Invalid finding severity.' }
  }

  if (itemId) {
    const { data: item } = await supabase.from('forge_inspection_items').select('id').eq('organization_id', organizationId).eq('inspection_id', inspectionId).eq('id', itemId).maybeSingle()
    if (!item) return { error: 'Checklist item not found.' }
  }

  const { data: finding, error } = await supabase
    .from('forge_inspection_findings')
    .insert({
      organization_id: organizationId,
      inspection_id: inspectionId,
      inspection_item_id: itemId || null,
      title: title.trim(),
      description: description.trim() || null,
      severity,
      status: 'open',
      due_date: dueDate || null,
      created_by: context.user.id,
      updated_by: context.user.id
    })
    .select('*')
    .single()

  if (error || !finding) return { error: error?.message ?? 'Unable to create finding.' }

  await writeActivity({
    supabase,
    organizationId,
    inspectionId,
    actorUserId: context.user.id,
    activityType: 'finding_created',
    message: 'Finding created: ' + finding.title,
    metadata: { finding_id: finding.id, severity: finding.severity }
  })

  await writeAudit({
    supabase,
    actorUserId: context.user.id,
    organizationId,
    action: 'inspection.finding_created',
    entityType: 'inspection_finding',
    entityId: finding.id,
    after: finding
  })

  revalidatePath('/inspections/' + inspectionId)
  return { id: finding.id, message: 'Finding created.' }
}

export const updateInspectionFinding = async ({
  findingId,
  correctiveAction,
  status,
  dueDate
}: {
  findingId: string
  correctiveAction: string
  status: 'open' | 'in_progress' | 'pending_verification'
  dueDate?: string | null
}) => {
  const context = await requireTenantPermission('inspections.edit')
  const organizationId = context.activeOrganization.id
  const supabase = createServiceRoleClient() as any

  const { data: before } = await supabase
    .from('forge_inspection_findings')
    .select('*, forge_inspections(*)')
    .eq('organization_id', organizationId)
    .eq('id', findingId)
    .maybeSingle()

  if (!before || !before.forge_inspections) return { error: 'Finding not found.' }

  const allowed = await inspectionWithinScope({
    organizationId,
    userId: context.user.id,
    scope: context.permission.scope,
    inspection: before.forge_inspections
  })
  if (!allowed) return { error: 'This finding is outside your edit scope.' }
  // Server actions receive untrusted runtime values; TypeScript alone cannot enforce the separate close permission.
  if (!isEditableInspectionFindingStatus(status)) return { error: 'Invalid finding status. Use the authorized close workflow.' }
  if (!isEditableInspectionFindingStatus(before.status)) return { error: 'Closed or canceled findings cannot be edited.' }

  const { data: after, error } = await supabase
    .from('forge_inspection_findings')
    .update({
      corrective_action: correctiveAction.trim() || null,
      status,
      due_date: dueDate || null,
      updated_by: context.user.id,
      updated_at: new Date().toISOString()
    })
    .eq('organization_id', organizationId)
    .eq('id', findingId)
    .eq('status', before.status)
    .select('*')
    .maybeSingle()

  if (error || !after) return { error: error?.message ?? 'Finding changed during editing. Refresh and try again.' }

  await writeAudit({
    supabase,
    actorUserId: context.user.id,
    organizationId,
    action: 'inspection.finding_updated',
    entityType: 'inspection_finding',
    entityId: findingId,
    before,
    after
  })

  revalidatePath('/inspections/' + after.inspection_id)
  return { message: 'Finding updated.' }
}

export const closeInspectionFinding = async ({
  findingId,
  verificationNotes
}: {
  findingId: string
  verificationNotes: string
}) => {
  const context = await requireTenantPermission('inspections.close_findings')
  const organizationId = context.activeOrganization.id
  const supabase = createServiceRoleClient() as any

  const { data: before } = await supabase
    .from('forge_inspection_findings')
    .select('*, forge_inspections(*)')
    .eq('organization_id', organizationId)
    .eq('id', findingId)
    .maybeSingle()

  if (!before || !before.forge_inspections) return { error: 'Finding not found.' }

  const allowed = await inspectionWithinScope({
    organizationId,
    userId: context.user.id,
    scope: context.permission.scope,
    inspection: before.forge_inspections
  })
  if (!allowed) return { error: 'This finding is outside your close scope.' }

  const now = new Date().toISOString()
  const { data: after, error } = await supabase
    .from('forge_inspection_findings')
    .update({
      status: 'closed',
      verification_notes: verificationNotes.trim() || null,
      closed_at: now,
      closed_by: context.user.id,
      updated_by: context.user.id,
      updated_at: now
    })
    .eq('id', findingId)
    .select('*')
    .single()

  if (error || !after) return { error: error?.message ?? 'Unable to close finding.' }

  await writeActivity({
    supabase,
    organizationId,
    inspectionId: after.inspection_id,
    actorUserId: context.user.id,
    activityType: 'finding_closed',
    message: 'Finding closed: ' + after.title,
    metadata: { finding_id: after.id }
  })

  await writeAudit({
    supabase,
    actorUserId: context.user.id,
    organizationId,
    action: 'inspection.finding_closed',
    entityType: 'inspection_finding',
    entityId: findingId,
    before,
    after
  })

  revalidatePath('/inspections/' + after.inspection_id)
  return { message: 'Finding verified and closed.' }
}

export type CrossModuleActionResult =
  | { ok: true; id: string; message: string }
  | { ok?: false; error: string }

export const createRiskFromFinding = async (
  findingId: string
): Promise<CrossModuleActionResult> => {
  const context = await requireTenantPermission('inspections.view')
  const createContext = await requireTenantPermission('risk_register.create')

  const organizationId = context.activeOrganization.id
  const supabase = createServiceRoleClient() as any

  const { data: finding } = await supabase
    .from('forge_inspection_findings')
    .select('*, forge_inspections(*)')
    .eq('organization_id', organizationId)
    .eq('id', findingId)
    .maybeSingle()

  if (!finding || !finding.forge_inspections) return { error: 'Finding not found.' }

  const inspection = finding.forge_inspections
  const mayView = await inspectionWithinScope({
    organizationId,
    userId: context.user.id,
    scope: context.permission.scope,
    inspection
  })
  if (!mayView) return { error: 'Finding not found.' }

  const locationDivisionError = await validateLocationDivision({
    supabase,
    organizationId,
    locationId: inspection.location_id || null,
    divisionId: inspection.division_id || null
  })
  if (locationDivisionError) return { error: locationDivisionError }

  const hazardDescription =
    finding.description ||
    finding.corrective_action ||
    finding.title ||
    null

  const result = await createRisk({
    organizationId,
    userId: createContext.user.id,
    input: {
      title: finding.title,
      description: finding.description || finding.title,
      hazardDescription,
      workArea: null,
      locationId: inspection.location_id || null,
      divisionId: inspection.division_id || null,
      sourceType: 'inspection',
      sourceReference: inspection.inspection_number,
      status: 'draft'
    }
  })

  if (!result.ok) return { error: result.error }

  const linkResult = await createRecordLink({
    sourceResourceType: 'inspection_finding',
    sourceResourceId: finding.id,
    targetResourceType: 'risk_register',
    targetResourceId: result.risk.id,
    relationshipType: 'identified_risk'
  })

  // Prefill Asset links when the finding or parent inspection already involves equipment.
  const [{ data: findingAssetLinks }, { data: inspectionAssetLinks }] = await Promise.all([
    supabase
      .from('forge_record_links')
      .select('target_resource_id')
      .eq('organization_id', organizationId)
      .eq('source_resource_type', 'inspection_finding')
      .eq('source_resource_id', finding.id)
      .eq('target_resource_type', 'asset')
      .in('relationship_type', ['involves_asset', 'equipment'])
      .is('archived_at', null),
    supabase
      .from('forge_record_links')
      .select('target_resource_id')
      .eq('organization_id', organizationId)
      .eq('source_resource_type', 'inspection')
      .eq('source_resource_id', inspection.id)
      .eq('target_resource_type', 'asset')
      .in('relationship_type', ['involves_asset', 'equipment'])
      .is('archived_at', null)
  ])

  const assetIds = Array.from(
    new Set(
      [...(findingAssetLinks || []), ...(inspectionAssetLinks || [])]
        .map((row: { target_resource_id?: string }) => row.target_resource_id)
        .filter(Boolean)
    )
  ) as string[]

  const assetLinkErrors: string[] = []
  for (const assetId of assetIds) {
    const assetLink = await createRecordLink({
      sourceResourceType: 'risk_register',
      sourceResourceId: result.risk.id,
      targetResourceType: 'asset',
      targetResourceId: assetId,
      relationshipType: 'involves_asset'
    })
    if ('error' in assetLink && assetLink.error) {
      assetLinkErrors.push(String(assetLink.error))
    }
  }

  revalidatePath('/inspections/' + inspection.id)
  revalidatePath('/risk-register/' + result.risk.id)

  const warnings: string[] = []
  if ('error' in linkResult && linkResult.error) {
    warnings.push('Source relationship was not created: ' + String(linkResult.error))
  }
  if (assetLinkErrors.length) {
    warnings.push(
      'Asset link(s) were not created: ' + assetLinkErrors.slice(0, 3).join('; ')
    )
  }

  if (warnings.length) {
    return {
      ok: true,
      id: result.risk.id,
      message: 'Risk created. ' + warnings.join(' ')
    }
  }

  return {
    ok: true,
    id: result.risk.id,
    message: 'Risk created from inspection finding.'
  }
}

const transitionInspection = async ({
  permissionKey,
  inspectionId,
  requiredStatus,
  nextStatus,
  activityType,
  action,
  message,
  extra = {}
}: {
  permissionKey: string
  inspectionId: string
  requiredStatus: string | string[]
  nextStatus: string
  activityType: string
  action: string
  message: string
  extra?: Record<string, unknown>
}) => {
  const context = await requireTenantPermission(permissionKey)
  const organizationId = context.activeOrganization.id
  const supabase = createServiceRoleClient() as any
  const { data: before } = await supabase.from('forge_inspections').select('*').eq('organization_id', organizationId).eq('id', inspectionId).maybeSingle()

  if (!before) return { error: 'Inspection not found.' }

  const validStates = Array.isArray(requiredStatus) ? requiredStatus : [requiredStatus]
  if (!validStates.includes(before.status)) return { error: 'This inspection cannot perform that action from its current status.' }

  const allowed = await inspectionWithinScope({
    organizationId,
    userId: context.user.id,
    scope: context.permission.scope,
    inspection: before
  })
  if (!allowed) return { error: 'This inspection is outside your permission scope.' }

  const now = new Date().toISOString()
  const { data: after, error } = await supabase
    .from('forge_inspections')
    .update({
      status: nextStatus,
      updated_by: context.user.id,
      updated_at: now,
      ...extra
    })
    .eq('id', inspectionId)
    .select('*')
    .single()

  if (error || !after) return { error: error?.message ?? 'Unable to update inspection workflow.' }

  await writeActivity({
    supabase,
    organizationId,
    inspectionId,
    actorUserId: context.user.id,
    activityType,
    message
  })

  await writeAudit({
    supabase,
    actorUserId: context.user.id,
    organizationId,
    action,
    entityType: 'inspection',
    entityId: inspectionId,
    before,
    after
  })

  revalidatePath('/inspections')
  revalidatePath('/inspections/' + inspectionId)
  return { message }
}

export const submitInspection = async (inspectionId: string) => {
  const context = await requireTenantPermission('inspections.submit')
  const organizationId = context.activeOrganization.id
  const supabase = createServiceRoleClient() as any

  const [{ data: inspection }, { data: items }] = await Promise.all([
    supabase.from('forge_inspections').select('*').eq('organization_id', organizationId).eq('id', inspectionId).maybeSingle(),
    supabase.from('forge_inspection_items').select('*').eq('organization_id', organizationId).eq('inspection_id', inspectionId)
  ])

  if (!inspection) return { error: 'Inspection not found.' }
  if (!['draft','in_progress','returned'].includes(inspection.status)) return { error: 'This inspection cannot be submitted from its current status.' }

  const allowed = await inspectionWithinScope({
    organizationId,
    userId: context.user.id,
    scope: context.permission.scope,
    inspection
  })
  if (!allowed) return { error: 'This inspection is outside your submit scope.' }

  const missing = (items || []).filter((item: any) => item.is_required && !item.response_value)
  if (missing.length) return { error: String(missing.length) + ' required checklist item(s) still need a response.' }

  // Same rule as the Field app and QR scans: an answer that raises a finding needs its reason.
  const unexplained = (items || []).filter((item: any) => answerNeedsNotes(item, item.response_value) && !answerReason(item, item.notes))
  if (unexplained.length) return { error: String(unexplained.length) + ' checklist item(s) answered No or Fail still need a reason.' }

  // A finding for each No or Fail that doesn't have one yet, as the Field app and QR scans do. Theirs, and any added by
  // hand, are already there and are left alone.
  const { data: existing, error: existingError } = await supabase
    .from('forge_inspection_findings')
    .select('inspection_item_id')
    .eq('organization_id', organizationId)
    .eq('inspection_id', inspectionId)
  if (existingError) return { error: existingError.message }

  const unraised = unraisedItems((items || []) as any[], (existing || []).map((row: any) => row.inspection_item_id))
  if (unraised.length) {
    const severities = (await getEffectiveLookup({ organizationId, lookupKey: 'inspections.finding_severity' })).options.map(option => option.key)

    const { data: raised, error: raiseError } = await supabase
      .from('forge_inspection_findings')
      .insert(
        unraised.map((item: any) => ({
          organization_id: organizationId,
          inspection_id: inspectionId,
          inspection_item_id: item.id,
          title: scanFindingTitle(item.prompt),
          description: [item.notes?.trim(), 'Answer: ' + String(item.response_value).toUpperCase() + '.'].filter(Boolean).join('\n\n'),
          severity: severities.includes('moderate') ? 'moderate' : severities[0] || 'moderate',
          status: 'open',
          created_by: context.user.id,
          updated_by: context.user.id
        }))
      )
      .select('*')
    if (raiseError || !raised) return { error: raiseError?.message ?? 'Unable to create findings.' }

    for (const finding of raised) {
      await writeActivity({
        supabase,
        organizationId,
        inspectionId,
        actorUserId: context.user.id,
        activityType: 'finding_created',
        message: 'Finding created: ' + finding.title,
        metadata: { finding_id: finding.id, severity: finding.severity }
      })
      await writeAudit({
        supabase,
        actorUserId: context.user.id,
        organizationId,
        action: 'inspection.finding_created',
        entityType: 'inspection_finding',
        entityId: finding.id,
        after: finding
      })
    }
  }

  const anyFail = (items || []).some((item: any) => item.response_value === 'fail' || item.response_value === 'no')
  const { count: openFindings } = await supabase
    .from('forge_inspection_findings')
    .select('id', { count: 'exact', head: true })
    .eq('organization_id', organizationId)
    .eq('inspection_id', inspectionId)
    .not('status', 'in', '("closed","canceled")')

  const computedResult = anyFail ? 'fail' : (openFindings || 0) > 0 ? 'needs_attention' : 'pass'
  const now = new Date().toISOString()

  const { data: after, error } = await supabase
    .from('forge_inspections')
    .update({
      status: 'submitted',
      result: computedResult,
      completed_at: now,
      submitted_at: now,
      submitted_by: context.user.id,
      returned_at: null,
      returned_by: null,
      return_reason: null,
      updated_by: context.user.id,
      updated_at: now
    })
    .eq('id', inspectionId)
    .select('*')
    .single()

  if (error || !after) return { error: error?.message ?? 'Unable to submit inspection.' }

  await writeActivity({
    supabase,
    organizationId,
    inspectionId,
    actorUserId: context.user.id,
    activityType: 'submitted',
    message: 'Inspection submitted for review.'
  })

  await writeAudit({
    supabase,
    actorUserId: context.user.id,
    organizationId,
    action: 'inspection.submitted',
    entityType: 'inspection',
    entityId: inspectionId,
    before: inspection,
    after
  })

  // 1.0 parity: completing an inspection opens a Corrective Action for each finding that still needs action.
  const capas = await createCapasForInspectionFindings({ organizationId, actorUserId: context.user.id, inspection: after })

  if (capas.errors.length) console.error('Inspection finding CAPA creation failed', inspectionId, capas.errors)

  revalidatePath('/inspections')
  revalidatePath('/inspections/' + inspectionId)
  revalidatePath('/corrective-actions')

  const capaNote = capas.created ? ' ' + capas.created + ' Corrective Action' + (capas.created === 1 ? '' : 's') + ' opened.' : ''
  const capaWarning = capas.errors.length ? ' ' + capas.errors.length + ' Corrective Action(s) could not be opened.' : ''

  return { message: 'Inspection submitted for review.' + capaNote + capaWarning }
}

/** Opens (or returns the existing) Corrective Action for one finding. Needs only view access to the inspection. */
export const createCapaFromFinding = async (findingId: string): Promise<CrossModuleActionResult & { actionNumber?: string }> => {
  const context = await requireTenantPermission('inspections.view')
  const organizationId = context.activeOrganization.id
  const supabase = createServiceRoleClient() as any

  const { data: finding } = await supabase
    .from('forge_inspection_findings')
    .select('*, forge_inspections(*)')
    .eq('organization_id', organizationId)
    .eq('id', findingId)
    .maybeSingle()

  if (!finding || !finding.forge_inspections) return { error: 'Finding not found.' }

  const inspection = finding.forge_inspections
  const mayView = await inspectionWithinScope({ organizationId, userId: context.user.id, scope: context.permission.scope, inspection })
  if (!mayView) return { error: 'Finding not found.' }
  if (!findingNeedsCapa(finding)) return { error: 'This finding is already closed.' }

  const result = await createCapaForFinding({ organizationId, actorUserId: context.user.id, finding, inspection })
  if ('error' in result) return { error: result.error }

  revalidatePath('/inspections/' + inspection.id)
  revalidatePath('/corrective-actions')

  return {
    ok: true,
    id: result.id,
    actionNumber: result.actionNumber,
    message: result.existing ? 'Corrective Action ' + result.actionNumber + ' already exists.' : 'Corrective Action ' + result.actionNumber + ' opened.'
  }
}

export const approveInspection = async (inspectionId: string) => {
  const context = await requireTenantPermission('inspections.approve')
  const organizationId = context.activeOrganization.id
  const supabase = createServiceRoleClient() as any

  const { data: before } = await supabase
    .from('forge_inspections')
    .select('*')
    .eq('organization_id', organizationId)
    .eq('id', inspectionId)
    .maybeSingle()

  if (!before) return { error: 'Inspection not found.' }
  if (before.status !== 'submitted') return { error: 'Only Submitted inspections can be approved.' }

  const allowed = await inspectionWithinScope({
    organizationId,
    userId: context.user.id,
    scope: context.permission.scope,
    inspection: before
  })

  if (!allowed) return { error: 'This inspection is outside your approval scope.' }

  const now = new Date().toISOString()
  const { data: after, error } = await supabase
    .from('forge_inspections')
    .update({
      status: 'approved',
      approved_at: now,
      approved_by: context.user.id,
      updated_by: context.user.id,
      updated_at: now
    })
    .eq('id', inspectionId)
    .select('*')
    .single()

  if (error || !after) return { error: error?.message ?? 'Unable to approve inspection.' }

  await writeActivity({
    supabase,
    organizationId,
    inspectionId,
    actorUserId: context.user.id,
    activityType: 'approved',
    message: 'Inspection approved.'
  })

  await writeAudit({
    supabase,
    actorUserId: context.user.id,
    organizationId,
    action: 'inspection.approved',
    entityType: 'inspection',
    entityId: inspectionId,
    before,
    after
  })

  revalidatePath('/inspections')
  revalidatePath('/inspections/' + inspectionId)
  return { message: 'Inspection approved.' }
}

export const returnInspection = async ({
  inspectionId,
  reason
}: {
  inspectionId: string
  reason: string
}) => {
  const context = await requireTenantPermission('inspections.approve')
  const organizationId = context.activeOrganization.id
  const cleanReason = reason.trim()
  if (!cleanReason) return { error: 'A return reason is required.' }

  const supabase = createServiceRoleClient() as any
  const { data: before } = await supabase.from('forge_inspections').select('*').eq('organization_id', organizationId).eq('id', inspectionId).maybeSingle()
  if (!before) return { error: 'Inspection not found.' }
  if (before.status !== 'submitted') return { error: 'Only Submitted inspections can be returned.' }

  const allowed = await inspectionWithinScope({
    organizationId,
    userId: context.user.id,
    scope: context.permission.scope,
    inspection: before
  })
  if (!allowed) return { error: 'This inspection is outside your approval scope.' }

  const now = new Date().toISOString()
  const { data: after, error } = await supabase
    .from('forge_inspections')
    .update({
      status: 'returned',
      returned_at: now,
      returned_by: context.user.id,
      return_reason: cleanReason,
      updated_by: context.user.id,
      updated_at: now
    })
    .eq('id', inspectionId)
    .select('*')
    .single()

  if (error || !after) return { error: error?.message ?? 'Unable to return inspection.' }

  await writeActivity({
    supabase,
    organizationId,
    inspectionId,
    actorUserId: context.user.id,
    activityType: 'returned',
    message: cleanReason
  })

  await writeAudit({
    supabase,
    actorUserId: context.user.id,
    organizationId,
    action: 'inspection.returned',
    entityType: 'inspection',
    entityId: inspectionId,
    before,
    after
  })

  revalidatePath('/inspections')
  revalidatePath('/inspections/' + inspectionId)
  return { message: 'Inspection returned for correction.' }
}

export const closeInspection = async (inspectionId: string) => {
  const context = await requireTenantPermission('inspections.close')
  const organizationId = context.activeOrganization.id
  const supabase = createServiceRoleClient() as any

  const [{ data: inspection }, { count: openFindings }] = await Promise.all([
    supabase.from('forge_inspections').select('*').eq('organization_id', organizationId).eq('id', inspectionId).maybeSingle(),
    supabase
      .from('forge_inspection_findings')
      .select('id', { count: 'exact', head: true })
      .eq('organization_id', organizationId)
      .eq('inspection_id', inspectionId)
      .not('status', 'in', '("closed","canceled")')
  ])

  if (!inspection) return { error: 'Inspection not found.' }
  if (inspection.status !== 'approved') return { error: 'Only Approved inspections can be closed.' }
  if ((openFindings || 0) > 0) return { error: 'All findings must be closed or canceled before closing the inspection.' }

  const allowed = await inspectionWithinScope({
    organizationId,
    userId: context.user.id,
    scope: context.permission.scope,
    inspection
  })
  if (!allowed) return { error: 'This inspection is outside your close scope.' }

  const now = new Date().toISOString()
  const { data: after, error } = await supabase
    .from('forge_inspections')
    .update({
      status: 'closed',
      closed_at: now,
      closed_by: context.user.id,
      updated_by: context.user.id,
      updated_at: now
    })
    .eq('id', inspectionId)
    .select('*')
    .single()

  if (error || !after) return { error: error?.message ?? 'Unable to close inspection.' }

  await writeActivity({
    supabase,
    organizationId,
    inspectionId,
    actorUserId: context.user.id,
    activityType: 'closed',
    message: 'Inspection closed.'
  })

  await writeAudit({
    supabase,
    actorUserId: context.user.id,
    organizationId,
    action: 'inspection.closed',
    entityType: 'inspection',
    entityId: inspectionId,
    before: inspection,
    after
  })

  revalidatePath('/inspections')
  revalidatePath('/inspections/' + inspectionId)
  return { message: 'Inspection closed.' }
}
