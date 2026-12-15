import { createServiceRoleClient } from '@repo/supabase/server'

import { ownPersonnelIds } from '@/lib/forgeFormAccess'
import type { FormField, SignatureAnswer } from '@/lib/forgeFormRules'
import { isDeferredSignatureField, isSignatureAnswerPresent, normalizeFormSchema } from '@/lib/forgeFormRules'
import { fetchInChunks, selectAll } from '@/lib/forgeInChunks'
import { getTenantScopeAssignments } from '@/lib/forgeScope'

/**
 * LOTO policy acknowledgment report (server only).
 *
 * A signed LOTO acknowledgment is a form submission: employees sign the Lockout/Tagout policy form (for Producers
 * Rice Mill, "Lockout/Tagout Disciplinary Policy Acknowledgment (PRM-EHS-900-11)") at the employee kiosk, in Forms,
 * or in 1.0, whose signatures the Forms import brings across. See docs/DATA_MIGRATION_1X.md. The LOTO module itself
 * keeps no acknowledgments, and 1.0 had no report of them (only the one-submission print).
 *
 * - Which forms: every form whose title names Lockout/Tagout or LOTO (draft, published or archived), so the 1.0 copy
 *   and a form made in 2.0 both count.
 * - Which submissions: submitted, or waiting for the supervisor's signature (the employee has signed; the kiosk
 *   counts those as signed too), with the employee's signature present. Drafts and archived ones are left out.
 * - Who sees what: the forms.view scope, as Forms does, with one difference. A submission without a location or
 *   division (1.0 imports have none) is placed by the employee's location or division, so a location-scoped
 *   supervisor sees the 1.0 signatures of their people.
 */

export const LOTO_FORM_TITLE = /lockout|tagout|\bloto\b/i

export type LotoAcknowledgmentFilters = {
  templateId?: string
  locationId?: string
  from?: string
  to?: string
  status?: string
  q?: string
  sort?: string
}

export type LotoAcknowledgmentForm = { id: string; title: string; status: string; currentVersion: number }

export type LotoAcknowledgmentRow = {
  id: string
  submissionNumber: string
  templateId: string
  formTitle: string
  version: number | null
  status: 'submitted' | 'pending_signature'
  employeeName: string
  employeeNumber: string
  department: string
  position: string
  employmentStatus: string | null
  linked: boolean
  locationId: string | null
  locationName: string
  signedAt: string | null
  signatureImage: string
  signedByName: string
  method: SignatureAnswer['method'] | null
  supervisorSigned: boolean
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const DATE = /^\d{4}-\d{2}-\d{2}$/

const db = () => createServiceRoleClient() as any

const text = (value: unknown) => (typeof value === 'string' ? value.trim() : typeof value === 'number' ? String(value) : '')

const safeImage = (value: unknown) => {
  const image = text(value)

  return /^data:image\/[a-z0-9.+-]+;base64,/i.test(image) || /^https?:\/\//i.test(image) ? image : ''
}

const asSignature = (value: unknown): Partial<SignatureAnswer> =>
  value && typeof value === 'object' && !Array.isArray(value) ? (value as Partial<SignatureAnswer>) : typeof value === 'string' ? { image: value } : {}

/** The employee's signature field: the first signature anyone may sign (not a supervisor or EHS Director one). */
export const employeeSignatureField = (fields: FormField[]) => fields.find(field => field.type === 'signature' && !isDeferredSignatureField(field)) || null

/** The local calendar day (YYYY-MM-DD) of a timestamp in the report's time zone, for the date filter. */
const dayOf = (value: string | null, timeZone: string) => {
  if (!value) return ''

  const date = new Date(value)

  if (Number.isNaN(date.getTime())) return ''

  return new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(date)
}

/** The company's time zone: the date filter and the dates shown are company-local days. */
export const organizationTimeZone = async (organizationId: string) => {
  const { data } = await db().from('organizations').select('timezone').eq('id', organizationId).maybeSingle()
  const zone = (data?.timezone as string) || 'America/Chicago'

  try {
    new Intl.DateTimeFormat('en-US', { timeZone: zone })

    return zone
  } catch {
    return 'America/Chicago'
  }
}

/** The LOTO acknowledgment forms in the company, by title. */
export const listLotoAcknowledgmentForms = async (organizationId: string): Promise<LotoAcknowledgmentForm[]> => {
  const { data, error } = await db()
    .from('forge_form_templates')
    .select('id, title, status, current_version')
    .eq('organization_id', organizationId)
    .or('title.ilike.*lockout*,title.ilike.*tagout*,title.ilike.*loto*')
    .order('title')
    .order('id')

  if (error) throw new Error('Unable to load the LOTO acknowledgment forms: ' + error.message)

  return ((data || []) as any[])
    .filter(row => LOTO_FORM_TITLE.test(String(row.title || '')))
    .map(row => ({ id: row.id, title: row.title, status: row.status, currentVersion: Number(row.current_version) || 0 }))
}

type Scope = { organizationWide: boolean; userId: string; personnelIds: string[]; locationIds: string[] | null; divisionIds: string[] | null }

const loadScope = async (organizationId: string, userId: string, scope: string | null): Promise<Scope> => {
  if (scope === 'organization') return { organizationWide: true, userId, personnelIds: [], locationIds: null, divisionIds: null }

  const personnelIds = await ownPersonnelIds(organizationId, userId)

  if (scope !== 'location' && scope !== 'division') return { organizationWide: false, userId, personnelIds, locationIds: null, divisionIds: null }

  const assignments = await getTenantScopeAssignments({ organizationId, userId })

  return {
    organizationWide: false,
    userId,
    personnelIds,
    locationIds: scope === 'location' ? assignments.locationIds : null,
    divisionIds: scope === 'division' ? assignments.divisionIds : null
  }
}

const withinScope = (scope: Scope, row: { created_by: string | null; submitted_by: string | null; subject_personnel_id: string | null }, locationId: string | null, divisionId: string | null) => {
  if (scope.organizationWide) return true
  if (row.created_by === scope.userId || row.submitted_by === scope.userId) return true
  if (row.subject_personnel_id && scope.personnelIds.includes(row.subject_personnel_id)) return true
  if (scope.locationIds) return Boolean(locationId && scope.locationIds.includes(locationId))
  if (scope.divisionIds) return Boolean(divisionId && scope.divisionIds.includes(divisionId))

  return false
}

/**
 * Every signed LOTO acknowledgment this user may see, with the filters applied. Reads every page and looks people
 * up in slices, so a company with thousands of employees is not cut off at 1,000 rows or by the URL length.
 */
export const listLotoAcknowledgments = async ({
  organizationId,
  userId,
  scope,
  filters,
  timeZone = 'America/Chicago'
}: {
  organizationId: string
  userId: string
  scope: string | null
  filters: LotoAcknowledgmentFilters
  timeZone?: string
}): Promise<{ forms: LotoAcknowledgmentForm[]; rows: LotoAcknowledgmentRow[] }> => {
  const forms = await listLotoAcknowledgmentForms(organizationId)
  const templateIds = forms.filter(form => !filters.templateId || form.id === filters.templateId).map(form => form.id)

  if (!templateIds.length) return { forms, rows: [] }

  const statuses = filters.status === 'submitted' || filters.status === 'pending_signature' ? [filters.status] : ['submitted', 'pending_signature']

  const [submissions, versions, templates, access] = await Promise.all([
    selectAll<any>(
      db()
        .from('forge_form_submissions')
        .select(
          'id, submission_number, status, template_id, template_version_id, answers, subject_personnel_id, location_id, division_id, created_by, submitted_by, submitted_at, created_at'
        )
        .eq('organization_id', organizationId)
        .in('template_id', templateIds)
        .in('status', statuses)
        .is('archived_at', null)
        .order('created_at')
        .order('id')
    ),
    selectAll<any>(
      db()
        .from('forge_form_template_versions')
        .select('id, template_id, version, schema')
        .eq('organization_id', organizationId)
        .in('template_id', templateIds)
        .order('id')
    ),
    db().from('forge_form_templates').select('id, schema').eq('organization_id', organizationId).in('id', templateIds),
    loadScope(organizationId, userId, scope)
  ])

  if (submissions.error) throw new Error('Unable to load LOTO acknowledgments: ' + submissions.error.message)
  if (versions.error) throw new Error('Unable to load LOTO acknowledgment form versions: ' + versions.error.message)

  const versionById = new Map<string, { version: number; fields: FormField[] }>()

  for (const row of (versions.data || []) as any[]) versionById.set(row.id, { version: Number(row.version) || 0, fields: normalizeFormSchema(row.schema).schema.fields })

  const draftFields = new Map<string, FormField[]>()

  for (const row of (templates.data || []) as any[]) draftFields.set(row.id, normalizeFormSchema(row.schema).schema.fields)

  const rows = (submissions.data || []) as any[]

  const people = await fetchInChunks<any>(
    rows.map(row => row.subject_personnel_id),
    ids =>
      db()
        .from('forge_personnel')
        .select('id, first_name, last_name, employee_number, job_title, employment_status, location_id, division_id, forge_departments!forge_personnel_department_id_fkey(name), forge_positions!forge_personnel_position_id_fkey(name)')
        .eq('organization_id', organizationId)
        .in('id', ids)
        .order('id'),
    'Unable to load the employees on LOTO acknowledgments'
  )

  const personById = new Map(people.map(person => [person.id as string, person]))

  const { data: locations } = await db().from('locations').select('id, name').eq('organization_id', organizationId)
  const locationName = new Map(((locations || []) as any[]).map(row => [row.id as string, row.name as string]))
  const formTitle = new Map(forms.map(form => [form.id, form.title]))
  const q = text(filters.q).toLowerCase().slice(0, 100)
  const from = filters.from && DATE.test(filters.from) ? filters.from : ''
  const to = filters.to && DATE.test(filters.to) ? filters.to : ''
  const locationFilter = filters.locationId && UUID.test(filters.locationId) ? filters.locationId : ''

  const out: LotoAcknowledgmentRow[] = []

  for (const row of rows) {
    const person = row.subject_personnel_id ? personById.get(row.subject_personnel_id) || null : null
    const locationId: string | null = row.location_id || person?.location_id || null
    const divisionId: string | null = row.division_id || person?.division_id || null

    if (!withinScope(access, row, locationId, divisionId)) continue
    if (locationFilter && locationId !== locationFilter) continue

    const pinned = row.template_version_id ? versionById.get(row.template_version_id) || null : null
    const fields = pinned?.fields || draftFields.get(row.template_id) || []
    const answers = row.answers && typeof row.answers === 'object' ? (row.answers as Record<string, unknown>) : {}
    const signatureField = employeeSignatureField(fields)
    const signatureValue = signatureField ? answers[signatureField.id] : undefined

    // Only acknowledgments the employee has signed.
    if (!signatureField || !isSignatureAnswerPresent(signatureValue)) continue

    const signature = asSignature(signatureValue)
    const signedAt = text(signature.signedAt) || row.submitted_at || row.created_at || null
    const day = dayOf(signedAt, timeZone)

    if (from && (!day || day < from)) continue
    if (to && (!day || day > to)) continue

    const numberField = fields.find(field => field.type === 'employee_number')
    const nameField = fields.find(field => field.type === 'text' && /printed\s+name|employee\s+name|^name$/i.test(field.label))
    const departmentField = fields.find(field => field.type === 'text' && /department/i.test(field.label))
    const supervisorField = fields.find(field => field.type === 'signature' && field.signatory === 'supervisor')

    const employeeName = person
      ? `${person.first_name || ''} ${person.last_name || ''}`.trim()
      : text(nameField ? answers[nameField.id] : '') || text(signature.signedByName) || 'Unknown employee'

    const employeeNumber = text(person?.employee_number) || text(numberField ? answers[numberField.id] : '')

    if (q && !employeeName.toLowerCase().includes(q) && !employeeNumber.toLowerCase().includes(q)) continue

    out.push({
      id: row.id,
      submissionNumber: row.submission_number,
      templateId: row.template_id,
      formTitle: formTitle.get(row.template_id) || 'LOTO acknowledgment',
      version: pinned ? pinned.version : null,
      status: row.status,
      employeeName,
      employeeNumber,
      department: text(person?.forge_departments?.name) || text(departmentField ? answers[departmentField.id] : ''),
      position: text(person?.forge_positions?.name) || text(person?.job_title),
      employmentStatus: person?.employment_status || null,
      linked: Boolean(person),
      locationId,
      locationName: locationId ? locationName.get(locationId) || '' : '',
      signedAt,
      signatureImage: safeImage(signature.image),
      signedByName: text(signature.signedByName),
      method: (signature.method as SignatureAnswer['method']) || null,
      supervisorSigned: Boolean(supervisorField && isSignatureAnswerPresent(answers[supervisorField.id]))
    })
  }

  const byName = (a: LotoAcknowledgmentRow, b: LotoAcknowledgmentRow) =>
    a.employeeName.localeCompare(b.employeeName, 'en', { sensitivity: 'base' }) || String(b.signedAt || '').localeCompare(String(a.signedAt || ''))

  out.sort(filters.sort === 'date' ? (a, b) => String(b.signedAt || '').localeCompare(String(a.signedAt || '')) || byName(a, b) : byName)

  return { forms, rows: out }
}
