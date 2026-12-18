import { createServiceRoleClient } from '@repo/supabase/server'

import type { EffectivePermission } from '@/lib/forgeEffectiveAccess'
import type { FieldSession } from '@/lib/forgeField'
import { fieldReportModuleRoute, fieldReportPermission, type FieldReportKind } from '@/lib/forgeFieldRules'
import { getEffectiveForm } from '@/lib/forgeForms'
import { getScopedPersonnel } from '@/lib/forgePersonnel'
import { getTenantScopeAssignments } from '@/lib/forgeScope'

/**
 * Field slice F3: the form a Field report fills in. It is the module's own configured form (incidents.report,
 * observations.observation), with the same location / division / person choices as the desktop create page, so a
 * company's form changes apply in the Field app too.
 */

const FORM_KEYS: Record<FieldReportKind['module'], string> = { incident: 'incidents.report', observation: 'observations.observation' }

const db = () => createServiceRoleClient() as any

const label = (row: { name: string; code?: string | null }) => (row.code ? `${row.name} (${row.code})` : row.name)

export const fieldReportAllowed = (session: FieldSession, kind: FieldReportKind) =>
  session.view.moduleRoutes.has(fieldReportModuleRoute(kind)) && session.view.permissions.has(fieldReportPermission(kind))

export const loadFieldReportForm = async (session: FieldSession, kind: FieldReportKind) => {
  if (!fieldReportAllowed(session, kind)) return null

  const permission = session.access.effective.find(item => item.permissionKey === fieldReportPermission(kind) && item.allowed) as EffectivePermission

  const [form, { data: allLocations }, { data: allDivisions }, personnel, assignments] = await Promise.all([
    getEffectiveForm({ organizationId: session.organizationId, formKey: FORM_KEYS[kind.module] }),
    db().from('locations').select('id, name, code').eq('organization_id', session.organizationId).eq('is_active', true).order('name'),
    db().from('divisions').select('id, name, code').eq('organization_id', session.organizationId).eq('is_active', true).order('name'),
    getScopedPersonnel({ organizationId: session.organizationId, userId: session.userId, permission }),
    getTenantScopeAssignments({ organizationId: session.organizationId, userId: session.userId })
  ])

  if (!form) return null

  const locations = permission.scope === 'location' ? (allLocations || []).filter((row: any) => assignments.locationIds.includes(row.id)) : allLocations || []
  const divisions = permission.scope === 'division' ? (allDivisions || []).filter((row: any) => assignments.divisionIds.includes(row.id)) : allDivisions || []

  return {
    form: {
      name: form.name,
      fields: form.fields.map((field: any) => ({
        key: field.key,
        label: field.label,
        helpText: field.helpText,
        placeholder: field.placeholder,
        fieldType: field.fieldType,
        sectionKey: field.sectionKey,
        sectionLabel: field.sectionLabel,
        required: field.required,
        readOnly: field.readOnly,
        sortOrder: field.sortOrder,
        lookupOptions: field.lookupOptions || []
      }))
    },
    locations: locations.map((row: any) => ({ id: row.id, label: label(row) })),
    divisions: divisions.map((row: any) => ({ id: row.id, label: label(row) })),
    personnel: (personnel as any[]).map(person => ({
      id: person.id,
      label: person.employee_number ? `${person.first_name} ${person.last_name} (${person.employee_number})` : `${person.first_name} ${person.last_name}`
    }))
  }
}

export type FieldReportForm = NonNullable<Awaited<ReturnType<typeof loadFieldReportForm>>>
