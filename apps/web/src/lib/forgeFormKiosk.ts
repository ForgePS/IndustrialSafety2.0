import { randomUUID } from 'node:crypto'

import { createServiceRoleClient } from '@repo/supabase/server'

import { writeForgeAudit } from '@/lib/forgeAudit'
import { auditAutoSignature, withAutoSignature } from '@/lib/forgeFormAutoSign'
import { formSubmissionActivity, loadLatestTemplateVersion } from '@/lib/forgeFormAccess'
import { completeFormAssignment, openAssignmentsForPersonnel } from '@/lib/forgeFormAssignments'
import { notifyFormPendingSignature } from '@/lib/forgeFormNotify'
import type { FormField, FormSchema, FormSubmissionStatus, SignatureAnswer } from '@/lib/forgeFormRules'
import {
  isDeferredSignatureField,
  isSignatureAnswerPresent,
  isValidSignatureImage,
  normalizeAnswers,
  normalizeFormSchema,
  resolveSubmissionStatus,
  signerOnlyFieldIds,
  validateAnswers
} from '@/lib/forgeFormRules'

/**
 * Employee kiosk forms (policy acknowledgments). Server only.
 *
 * A published template with kiosk_enabled is offered to an employee signed in to the employee (training) kiosk
 * with their employee number. The employee is the submission's subject; nobody else is involved, so the kiosk
 * session stands in for the signed-in user: 'any' signatures are stamped with method 'kiosk' and the employee's
 * name, employee number fields are set to the employee's number, and supervisor / EHS Director signatures are
 * left for a supervisor to sign in the app (the submission waits as pending_signature), with that signer's printed
 * name and date.
 *
 * A form's own QR sticker works the same way (loadScanForm, submitScanForm): an employee identified by number on that
 * sticker fills in and signs that one form, whether or not it is offered on the kiosk.
 */

export const KIOSK_SOURCE_SYSTEM = 'employee_kiosk'

/** A form filled in from its own QR sticker with an employee number. */
export const SCAN_SOURCE_SYSTEM = 'qr_employee'

/** A second submit of the same form by the same employee within this window returns the first one. */
const DUPLICATE_WINDOW_MS = 2 * 60_000

const SIGNER_NAME_MAX = 200

export type KioskPerson = {
  id: string
  first_name: string
  last_name: string
  employee_number: string | null
  location_id: string | null
  division_id?: string | null
}

export type KioskFormListItem = {
  templateId: string
  title: string
  description: string | null
  version: number
  lastSubmissionNumber: string | null
  lastSignedAt: string | null

  /** Never signed, or signed on an older version of the form (the policy was revised), or assigned and still owed. */
  needsSignature: boolean

  /** The open assignment of this form to the employee, when a supervisor assigned it to them. */
  assignmentId: string | null
  dueDate: string | null
}

const db = () => createServiceRoleClient() as any

const fullName = (person: KioskPerson) => `${person.first_name || ''} ${person.last_name || ''}`.trim()

/** Fields the kiosk cannot offer: photos need an app session to upload. */
const unsupportedOnKiosk = (fields: FormField[]) => fields.some(field => field.type === 'photo')

/**
 * Templates the person may open on the kiosk, published and not archived: kiosk-enabled ones for their location (or
 * every location), and any form assigned to them that is still open (with its assignment).
 */
const kioskTemplates = async (organizationId: string, person: KioskPerson) => {
  const [{ data }, assignments] = await Promise.all([
    db()
      .from('forge_form_templates')
      .select('id, title, description, location_id, current_version')
      .eq('organization_id', organizationId)
      .eq('kiosk_enabled', true)
      .eq('status', 'active')
      .gt('current_version', 0)
      .order('title'),
    openAssignmentsForPersonnel(organizationId, person.id)
  ])

  const kiosk = ((data || []) as any[]).filter(row => !row.location_id || row.location_id === person.location_id)
  const assignmentByTemplate = new Map(assignments.map(row => [row.template_id, row]))
  const missing = [...assignmentByTemplate.keys()].filter(id => !kiosk.some(row => row.id === id))

  // A person owes a handful of forms, so this list stays short.
  const { data: assigned } = missing.length
    ? await db()
        .from('forge_form_templates')
        .select('id, title, description, location_id, current_version')
        .eq('organization_id', organizationId)
        .eq('status', 'active')
        .gt('current_version', 0)
        .in('id', missing)
    : { data: [] }

  return [...kiosk, ...((assigned || []) as any[])]
    .map(row => ({ ...row, assignment: assignmentByTemplate.get(row.id) || null }))
    .sort((a, b) => Number(Boolean(b.assignment)) - Number(Boolean(a.assignment)) || String(a.title).localeCompare(String(b.title)))
}

/** The forms offered to this employee on the kiosk, with when they last signed each one. */
export const listKioskForms = async (organizationId: string, person: KioskPerson): Promise<KioskFormListItem[]> => {
  const templates = await kioskTemplates(organizationId, person)

  if (!templates.length) return []

  const { data: submissions } = await db()
    .from('forge_form_submissions')
    .select('template_id, submission_number, submitted_at, created_at, forge_form_template_versions(version)')
    .eq('organization_id', organizationId)
    .eq('subject_personnel_id', person.id)
    .in('template_id', templates.map(row => row.id))
    .in('status', ['submitted', 'pending_signature'])
    .order('created_at', { ascending: false })

  // Only forms the kiosk can open: a published version without photo fields.
  const { data: versions } = await db()
    .from('forge_form_template_versions')
    .select('template_id, version, schema')
    .eq('organization_id', organizationId)
    .in('template_id', templates.map(row => row.id))

  const openable = templates.filter(template => {
    const latest = ((versions || []) as any[]).find(row => row.template_id === template.id && Number(row.version) === Number(template.current_version))

    return latest && !unsupportedOnKiosk(normalizeFormSchema(latest.schema).schema.fields)
  })

  return openable.map(template => {
    const last = ((submissions || []) as any[]).find(row => row.template_id === template.id) || null
    const signedVersion = Number(last?.forge_form_template_versions?.version) || 0

    return {
      templateId: template.id,
      title: template.title,
      description: template.description || null,
      version: Number(template.current_version),
      lastSubmissionNumber: last?.submission_number || null,
      lastSignedAt: last ? last.submitted_at || last.created_at : null,
      needsSignature: Boolean(template.assignment) || !last || signedVersion < Number(template.current_version),
      assignmentId: template.assignment?.id || null,
      dueDate: template.assignment?.due_date || null
    }
  })
}

/** The latest published version of a kiosk form for this employee, or null when it is not offered to them. */
export const loadKioskForm = async (organizationId: string, person: KioskPerson, templateId: string) => {
  if (!/^[0-9a-f-]{36}$/i.test(templateId)) return null

  const template = (await kioskTemplates(organizationId, person)).find(row => row.id === templateId)

  if (!template) return null

  const version = await loadLatestTemplateVersion({ organizationId, templateId })

  if (!version || unsupportedOnKiosk(version.schema.fields)) return null

  return { template, version }
}

/** The published form an employee can fill in from its own QR sticker, or null (unpublished, or it needs photos). */
export const loadScanForm = async (organizationId: string, templateId: string) => {
  const { data: template } = await db()
    .from('forge_form_templates')
    .select('id, title, description, location_id, current_version')
    .eq('organization_id', organizationId)
    .eq('id', templateId)
    .eq('status', 'active')
    .is('archived_at', null)
    .gt('current_version', 0)
    .maybeSingle()

  if (!template) return null

  const version = await loadLatestTemplateVersion({ organizationId, templateId })

  if (!version || unsupportedOnKiosk(version.schema.fields)) return null

  return { template, version }
}

/**
 * What the employee sees: employee number fields are filled from the sign-in, and a supervisor's printed name and date
 * are filled when they sign, so neither is shown.
 */
export const kioskDisplaySchema = (schema: FormSchema): FormSchema => {
  const signerOnly = signerOnlyFieldIds(schema.fields)

  return { fields: schema.fields.filter(field => field.type !== 'employee_number' && !signerOnly.has(field.id)) }
}

export type KioskSubmitResult =
  | { ok: true; id: string; submissionNumber: string; status: FormSubmissionStatus }
  | { ok: false; error: string; fieldErrors?: { fieldId: string; message: string }[] }

/**
 * Saves a kiosk form for the signed-in employee as a submitted (or pending supervisor signature) submission.
 * The caller has already checked the kiosk link and session.
 */
export const submitKioskForm = async ({
  organizationId,
  linkId,
  linkLocationId,
  person,
  templateId,
  answers: raw
}: {
  organizationId: string
  linkId: string
  linkLocationId: string | null
  person: KioskPerson
  templateId: string
  answers: unknown
}): Promise<KioskSubmitResult> => {
  const loaded = await loadKioskForm(organizationId, person, templateId)

  if (!loaded) return { ok: false, error: 'This form is no longer available on the kiosk.' }

  return saveEmployeeForm({
    organizationId,
    person,
    templateId,
    version: loaded.version,
    assignmentId: loaded.template.assignment?.id || null,
    fallbackLocationId: linkLocationId,
    answers: raw,
    channel: { sourceSystem: KIOSK_SOURCE_SYSTEM, action: 'form_submission.kiosk_submitted', where: 'at the employee kiosk', metadata: { kiosk_link_id: linkId } }
  })
}

/**
 * Saves the form of a QR sticker for the employee identified on it. The caller has already checked the sticker and the
 * employee. An open assignment of the form to them is completed, as on the kiosk.
 */
export const submitScanForm = async ({
  organizationId,
  qrCodeId,
  personnelId,
  templateId,
  answers
}: {
  organizationId: string
  qrCodeId: string
  personnelId: string
  templateId: string
  answers: unknown
}): Promise<KioskSubmitResult> => {
  const [loaded, { data: person }, assignments] = await Promise.all([
    loadScanForm(organizationId, templateId),
    db()
      .from('forge_personnel')
      .select('id, first_name, last_name, employee_number, location_id, division_id')
      .eq('organization_id', organizationId)
      .eq('id', personnelId)
      .is('archived_at', null)
      .maybeSingle(),
    openAssignmentsForPersonnel(organizationId, personnelId)
  ])

  if (!loaded) return { ok: false, error: 'This form is no longer available.' }
  if (!person) return { ok: false, error: 'Enter your employee number on the scan page first.' }

  return saveEmployeeForm({
    organizationId,
    person,
    templateId,
    version: loaded.version,
    assignmentId: assignments.find(row => row.template_id === templateId)?.id || null,
    fallbackLocationId: loaded.template.location_id || null,
    answers,
    channel: { sourceSystem: SCAN_SOURCE_SYSTEM, action: 'form_submission.qr_submitted', where: 'from its QR code', metadata: { qr_code_id: qrCodeId } }
  })
}

const saveEmployeeForm = async ({
  organizationId,
  person,
  templateId,
  version,
  assignmentId,
  fallbackLocationId,
  answers: raw,
  channel
}: {
  organizationId: string
  person: KioskPerson
  templateId: string
  version: NonNullable<Awaited<ReturnType<typeof loadLatestTemplateVersion>>>
  assignmentId: string | null
  fallbackLocationId: string | null
  answers: unknown
  channel: { sourceSystem: string; action: string; where: string; metadata: Record<string, string> }
}): Promise<KioskSubmitResult> => {
  const fields = version.schema.fields
  const signerOnly = signerOnlyFieldIds(fields)
  const input = raw && typeof raw === 'object' && !Array.isArray(raw) ? { ...(raw as Record<string, unknown>) } : {}
  const now = new Date().toISOString()
  const personName = fullName(person)
  const fieldErrors: { fieldId: string; message: string }[] = []

  for (const field of fields) {
    // A supervisor's or EHS Director's printed name and date are filled when they sign.
    if (signerOnly.has(field.id)) {
      delete input[field.id]
      continue
    }

    if (field.type === 'employee_number') {
      input[field.id] = person.employee_number || ''
      continue
    }

    if (field.type === 'photo') {
      delete input[field.id]
      continue
    }

    if (field.type !== 'signature') continue

    // Supervisor and EHS Director signatures are signed later in the app, never at the kiosk.
    if (isDeferredSignatureField(field)) {
      delete input[field.id]
      continue
    }

    const value = input[field.id]

    if (!value || typeof value !== 'object' || !isSignatureAnswerPresent(value)) {
      delete input[field.id]
      continue
    }

    const record = value as Record<string, unknown>

    if (!isValidSignatureImage(record.image)) {
      delete input[field.id]
      fieldErrors.push({ fieldId: field.id, message: `${field.label} is not a valid signature. Clear it and sign again.` })
      continue
    }

    const typed = typeof record.signedByName === 'string' ? record.signedByName.trim().slice(0, SIGNER_NAME_MAX) : ''

    input[field.id] = {
      image: record.image as string,
      signedAt: now,
      signedByName: typed || personName,
      signedByUserId: null,
      method: 'kiosk'
    } satisfies SignatureAnswer
  }

  const answers = normalizeAnswers(fields, input)

  fieldErrors.push(...validateAnswers(fields.filter((field: FormField) => !signerOnly.has(field.id)), answers, { final: true }))

  if (fieldErrors.length) return { ok: false, error: 'Fix the highlighted answers and try again.', fieldErrors }

  const supabase = db()

  // A double tap on Submit, or a resubmit after a dropped connection, returns the submission already saved.
  const { data: recent } = await supabase
    .from('forge_form_submissions')
    .select('id, submission_number, status')
    .eq('organization_id', organizationId)
    .eq('template_version_id', version.id)
    .eq('subject_personnel_id', person.id)
    .eq('source_system', channel.sourceSystem)
    .neq('status', 'archived')
    .gte('created_at', new Date(Date.now() - DUPLICATE_WINDOW_MS).toISOString())
    .order('created_at', { ascending: false })
    .limit(1)
    .maybeSingle()

  if (recent) return { ok: true, id: recent.id, submissionNumber: recent.submission_number, status: recent.status }

  // A form set to sign itself with the EHS Director's saved signature does so now that the employee has signed (1.0 did
  // the same for its QR form links).
  const auto = await withAutoSignature({ organizationId, templateId, fields, answers })
  const status = resolveSubmissionStatus(fields, auto.answers, 'submit', null)
  const { data: number, error: numberError } = await supabase.rpc('next_forge_form_submission_number', { p_organization_id: organizationId })

  if (numberError || !number) return { ok: false, error: 'Unable to save the form right now. Try again.' }

  const id = randomUUID()

  const { data: saved, error } = await supabase
    .from('forge_form_submissions')
    .insert({
      id,
      organization_id: organizationId,
      submission_number: number,
      template_id: templateId,
      template_version_id: version.id,
      title: `${version.title} - ${personName || person.employee_number || now.slice(0, 10)}`.slice(0, 300),
      status,
      answers: auto.answers,
      subject_personnel_id: person.id,
      location_id: person.location_id || fallbackLocationId || null,
      division_id: person.division_id || null,
      submitted_at: now,
      assignment_id: assignmentId,
      source_system: channel.sourceSystem,
      updated_at: now
    })
    .select('id, submission_number, status')
    .single()

  if (error || !saved) return { ok: false, error: 'Unable to save the form right now. Try again.' }

  await auditAutoSignature({ organizationId, submissionId: saved.id, signedFieldIds: auto.signedFieldIds, signerUserId: auto.signerUserId }).catch(() => {})

  const metadata = { template_version_id: version.id, ...channel.metadata, personnel_id: person.id, ...(assignmentId ? { assignment_id: assignmentId } : {}) }

  await formSubmissionActivity({
    organizationId,
    submissionId: saved.id,
    actorUserId: null,
    type: status,
    message:
      status === 'pending_signature'
        ? `${version.title} signed by ${personName} ${channel.where} (${saved.submission_number}); waiting for a supervisor signature.`
        : `${version.title} signed by ${personName} ${channel.where} (${saved.submission_number}).`,
    metadata
  })

  // Kiosk employees have no login, so the audit actor is empty and the personnel id is recorded instead.
  await writeForgeAudit({
    actorUserId: null,
    organizationId,
    action: channel.action,
    entityType: 'form_submission',
    entityId: saved.id,
    afterValue: { submission_number: saved.submission_number, status, template_id: templateId, ...metadata }
  }).catch(() => undefined)

  // Signing an assigned form completes the assignment.
  if (assignmentId) await completeFormAssignment({ organizationId, assignmentId, submissionId: saved.id }).catch(() => false)

  if (status === 'pending_signature') await notifyFormPendingSignature({ organizationId, submissionId: saved.id, actorUserId: null })

  return { ok: true, id: saved.id, submissionNumber: saved.submission_number, status }
}
