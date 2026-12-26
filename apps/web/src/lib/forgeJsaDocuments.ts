import { writeForgeAudit } from '@/lib/forgeAudit'
import { loadCompanyLogo } from '@/lib/forgeCompanyLogo'
import { selectAllPages, selectInChunks } from '@/lib/forgeInChunks'
import { jsaScopeFilter, can, db, fail, isUuid, type JsaActor } from '@/lib/forgeJsaAccess'
import { loadJsaWorkspace } from '@/lib/forgeJsaManagement'
import { renderJsaPdf, type JsaPdfDocument } from '@/lib/forgeJsaPdf'
import { JSA_LIKELIHOOD_LEVELS, JSA_SEVERITY_LEVELS } from '@/lib/forgeJsaRiskRules'
import { VALIDATION_CHECKLIST_ITEMS, documentBanner, regulatoryReferenceLabel, statusLabel } from '@/lib/forgeJsaWorkflowRules'
import { writeXlsx, type XlsxCell } from '@/lib/forgeXlsxWrite'

/**
 * JSA exports: a PDF per JSA revision (any revision by id, so revision-specific copies are exact), a facility
 * manual or department export of the effective revisions, and the Excel master register. Every export requires
 * jsa_jha.export plus record scope and writes an audit row.
 */

const MAX_MANUAL_JSAS = 150

/** Blank sign-off lines printed on a revision in effect. */
const BLANK_ACKNOWLEDGMENT_LINES = 8

const levelLabel = (levels: readonly { key: string; label: string }[], key: string | null) => levels.find(l => l.key === key)?.label ?? null
const band = (score: number | null, bandKey: string | null) => (score ? score + ' ' + (bandKey ? bandKey[0].toUpperCase() + bandKey.slice(1) : '') : null)

const companyName = async (organizationId: string) => {
  const { data } = await db().from('organizations').select('name').eq('id', organizationId).maybeSingle()

  
return (data?.name as string) || 'Organization'
}

type SignedAcknowledgment = JsaPdfDocument['acknowledgments']['signed'][number]

/** Electronic acknowledgments per JSA revision id, oldest first. */
const loadAcknowledgments = async (organizationId: string, jsaIds: string[]) => {
  const byJsa = new Map<string, SignedAcknowledgment[]>()

  for (const jsaId of jsaIds) {
    const { data, error } = await selectAllPages<any>((from, to) =>
      db()
        .from('forge_jsa_acknowledgments')
        .select('id, acknowledged_at, signature_name, signature_reference, forge_personnel(first_name, last_name, employee_number)')
        .eq('organization_id', organizationId)
        .eq('jsa_id', jsaId)
        .order('acknowledged_at')
        .order('id')
        .range(from, to)
    )

    // Leaving signatures off a safety record without saying so is worse than no document.
    if (error) throw new Error('Unable to load JSA acknowledgments: ' + error.message)

    byJsa.set(
      jsaId,
      (data || []).map((row: any) => {
        const person = row.forge_personnel
        const name = [person?.first_name, person?.last_name].filter(Boolean).join(' ') || row.signature_name

        return {
          name: name + (person?.employee_number ? ' (' + person.employee_number + ')' : ''),
          detail: 'signed electronically as ' + row.signature_name + ' on ' + String(row.acknowledged_at).slice(0, 10) + ', ref ' + String(row.signature_reference).replace('sha256:', '').slice(0, 12)
        }
      })
    )
  }

  return byJsa
}

const toPdfDocument = (w: Extract<Awaited<ReturnType<typeof loadJsaWorkspace>>, { ok: true }>, names: Map<string, string>, signed: SignedAcknowledgment[]): JsaPdfDocument => {
  const { jsa } = w
  const checklist = jsa.site_validation_checklist || {}

  
return {
    number: jsa.jsa_number,
    title: jsa.title,
    revision: jsa.revision_label,
    status: statusLabel(jsa.status) + (jsa.validation_status === 'validated' ? ', site-validated' : ', not site-validated'),
    banner: documentBanner(jsa),
    facts: [
      ['Facility', names.get(jsa.location_id) || ''],
      ['Department', names.get(jsa.department_id) || ''],
      ['Work area', names.get(jsa.work_area_id) || jsa.work_area || ''],
      ['Equipment', names.get(jsa.equipment_id) || ''],
      ['Job classification', jsa.job_classification || ''],
      ['Template', jsa.template_code ? jsa.template_code + ' Rev ' + (jsa.template_revision || '00') : 'Custom'],
      ['Effective', jsa.effective_at ? String(jsa.effective_at).slice(0, 10) : ''],
      ['Next review due', jsa.review_due_at ? String(jsa.review_due_at).slice(0, 10) : '']
    ],
    sections: [
      { heading: 'Scope', body: jsa.scope || jsa.description },
      { heading: 'Authorized personnel', body: jsa.authorized_personnel_requirements },
      { heading: 'Training requirements', body: jsa.training_requirements_text },
      { heading: 'Emergency procedures', body: jsa.emergency_procedures },
      { heading: 'Stop-work criteria', body: jsa.stop_work_criteria },
      {
        heading: 'Site-specific validation',
        body:
          [jsa.site_validation_requirements, ...VALIDATION_CHECKLIST_ITEMS.map(i => i.label + ': ' + String(checklist[i.key]?.status || 'pending').replace(/_/g, ' ') + (checklist[i.key]?.notes ? ' (' + checklist[i.key].notes + ')' : ''))]
            .filter(Boolean)
            .join('\n') || null
      }
    ],
    steps: w.steps.map((s: any) => ({
      number: s.step_number,
      title: s.title,
      description: s.description,
      hazards: w.hazards
        .filter((h: any) => h.step_id === s.id)
        .map((h: any) => ({
          description: h.hazard_description,
          consequence: h.potential_consequence,
          initial: band(h.risk_score, h.risk_band_key) && band(h.risk_score, h.risk_band_key) + ' (' + levelLabel(JSA_LIKELIHOOD_LEVELS, h.likelihood_key) + ' x ' + levelLabel(JSA_SEVERITY_LEVELS, h.severity_key) + ')',
          residual: band(h.residual_score, h.residual_band_key),
          validated: band(h.validated_score, h.validated_band_key),
          controls: w.controls.filter((c: any) => c.hazard_id === h.id).map((c: any) => ({ type: c.control_type, text: c.title + (c.description ? ' - ' + c.description : ''), mandatory: c.mandatory, status: c.control_status }))
        }))
    })),
    ppe: w.ppe.map((p: any) => p.label + (p.required ? '' : ' (when: ' + (p.conditional_requirement || 'conditional') + ')') + (p.inspection_requirements ? ' - inspect: ' + p.inspection_requirements : '')),
    permits: w.permits.map((p: any) => p.permit_type_key.replace(/_/g, ' ') + (p.required ? ' (required)' : ' (when: ' + p.conditional_requirement + ')') + (p.verification_requirements ? ' - verify: ' + p.verification_requirements : '')),
    references: w.references.map(
      (r: any) =>
        regulatoryReferenceLabel(r.regulatory_authority, r.standard_number) + (r.section_number ? ' ' + r.section_number : '') + (r.edition ? ' (' + r.edition + ')' : '') + (r.applicability ? ' - ' + r.applicability : '') + (r.verified_date ? '' : ' [verify current edition and applicability]')
    ),
    approvals: w.approvals.map(
      (a: any) =>
        String(a.created_at).slice(0, 10) + ' ' + a.approval_stage.replace(/_/g, ' ') + ': ' + a.decision.replace(/_/g, ' ') + (a.signature_name ? ' - signed ' + a.signature_name : '') + (a.comments ? ' - ' + a.comments : '')
    ),
    acknowledgments: { statement: w.settings.acknowledgment_statement, signed, blankLines: jsa.authorized_for_field_use ? BLANK_ACKNOWLEDGMENT_LINES : 0 }
  }
}

const nameMap = async (organizationId: string, jsas: any[]) => {
  const names = new Map<string, string>()

  const load = async (table: string, column: string, ids: string[]) => {
    const { data } = await selectInChunks<any>(ids, chunk => db().from(table).select('id, ' + column).eq('organization_id', organizationId).in('id', chunk))

    for (const row of data || []) names.set(row.id, row[column])
  }

  const pick = (k: string) => [...new Set(jsas.map(j => j[k]).filter(Boolean))] as string[]

  await Promise.all([
    load('locations', 'name', pick('location_id')),
    load('forge_departments', 'name', pick('department_id')),
    load('forge_areas', 'name', pick('work_area_id')),
    load('forge_assets', 'name', pick('equipment_id'))
  ])
  
return names
}

export const exportJsaPdf = async (actor: JsaActor, jsaId: string) => {
  if (!can(actor, 'jsa_jha.export')) return fail('You do not have permission to export JSAs.', 403)
  const w = await loadJsaWorkspace(actor, jsaId)

  if (!w.ok) return w

  const [names, acknowledgments, company, logo] = await Promise.all([
    nameMap(actor.organizationId, [w.jsa]),
    loadAcknowledgments(actor.organizationId, [w.jsa.id]),
    companyName(actor.organizationId),
    loadCompanyLogo(actor.organizationId)
  ])

  const doc = toPdfDocument(w, names, acknowledgments.get(w.jsa.id) || [])
  const bytes = await renderJsaPdf({ company, logo, documents: [doc], generatedAt: new Date().toISOString().slice(0, 16).replace('T', ' ') + ' UTC' })

  await writeForgeAudit({
    actorUserId: actor.userId,
    organizationId: actor.organizationId,
    action: 'jsa.export.pdf',
    entityType: 'forge_jsas',
    entityId: jsaId,
    afterValue: { revision: w.jsa.revision_label, status: w.jsa.status, banner: doc.banner }
  })
  
return { ok: true as const, bytes, filename: w.jsa.jsa_number + '-rev' + w.jsa.revision_label + '.pdf' }
}

export type ExportFilters = { locationId?: string | null; departmentId?: string | null; includeAll?: boolean }

const scopedJsas = async (actor: JsaActor, filters: ExportFilters, columns: string, limit: number) => {
  let query = db().from('forge_jsas').select(columns).eq('organization_id', actor.organizationId).is('archived_at', null).eq('is_template', false)


  // Manuals hold the effective revisions; the register can include every current revision.
  query = filters.includeAll ? query.not('status', 'in', '(superseded,retired,archived)') : query.eq('status', 'active')
  if (filters.locationId && isUuid(filters.locationId)) query = query.eq('location_id', filters.locationId)
  if (filters.departmentId && isUuid(filters.departmentId)) query = query.eq('department_id', filters.departmentId)
  query = (await jsaScopeFilter(actor, 'jsa_jha.export'))(query)
  
return query.order('jsa_number').limit(limit)
}

/** Facility manual (filter by location) or department export (filter by department) of effective JSAs. */
export const exportJsaManualPdf = async (actor: JsaActor, filters: ExportFilters) => {
  if (!can(actor, 'jsa_jha.export')) return fail('You do not have permission to export JSAs.', 403)
  const { data, error } = await scopedJsas(actor, { ...filters, includeAll: false }, 'id, jsa_number', MAX_MANUAL_JSAS + 1)

  if (error) return fail(error.message, 500)
  if (!data?.length) return fail('No effective JSAs match this export.', 404)
  if (data.length > MAX_MANUAL_JSAS) return fail('More than ' + MAX_MANUAL_JSAS + ' JSAs match; narrow the export to a facility or department.', 413)

  const workspaces = []

  for (const row of data) {
    const w = await loadJsaWorkspace(actor, row.id)

    if (w.ok) workspaces.push(w)
  }

  const names = await nameMap(actor.organizationId, workspaces.map(w => w.jsa))
  const acknowledgments = await loadAcknowledgments(actor.organizationId, workspaces.map(w => w.jsa.id))
  const [company, logo] = await Promise.all([companyName(actor.organizationId), loadCompanyLogo(actor.organizationId)])
  const title = filters.departmentId ? 'Department JSA export' : 'Facility JSA manual'

  const bytes = await renderJsaPdf({
    company,
    logo,
    title,
    documents: workspaces.map(w => toPdfDocument(w, names, acknowledgments.get(w.jsa.id) || [])),
    generatedAt: new Date().toISOString().slice(0, 16).replace('T', ' ') + ' UTC'
  })

  await writeForgeAudit({
    actorUserId: actor.userId,
    organizationId: actor.organizationId,
    action: 'jsa.export.manual',
    entityType: 'forge_jsas',
    entityId: filters.departmentId || filters.locationId || actor.organizationId,
    afterValue: { count: workspaces.length, location_id: filters.locationId ?? null, department_id: filters.departmentId ?? null }
  })
  
return { ok: true as const, bytes, filename: (filters.departmentId ? 'jsa-department-export' : 'jsa-facility-manual') + '.pdf' }
}

export const exportJsaRegisterXlsx = async (actor: JsaActor, filters: ExportFilters) => {
  if (!can(actor, 'jsa_jha.export')) return fail('You do not have permission to export JSAs.', 403)

  const { data: jsas, error } = await scopedJsas(
    actor,
    { ...filters, includeAll: true },
    'id, jsa_number, title, revision_label, status, validation_status, authorized_for_field_use, template_code, location_id, department_id, work_area_id, work_area, equipment_id, job_classification, effective_at, review_due_at, approved_at',
    5000
  )

  if (error) return fail(error.message, 500)
  const rows = jsas || []
  const ids = rows.map((j: any) => j.id)

  const [steps, hazards, controls] = await Promise.all([
    selectInChunks<any>(ids, chunk => db().from('forge_jsa_steps').select('id, jsa_id, step_number, title').eq('organization_id', actor.organizationId).in('jsa_id', chunk)),
    selectInChunks<any>(ids, chunk =>
      db().from('forge_jsa_hazards').select('id, jsa_id, step_id, hazard_description, risk_score, risk_band_key, residual_score, residual_band_key, validated_score, validated_band_key').eq('organization_id', actor.organizationId).in('jsa_id', chunk)
    ),
    selectInChunks<any>(ids, chunk => db().from('forge_jsa_controls').select('hazard_id, control_type, title, mandatory, control_status').eq('organization_id', actor.organizationId).in('jsa_id', chunk))
  ])

  const names = await nameMap(actor.organizationId, rows)
  const order = ['low', 'moderate', 'high', 'critical']

  const register: XlsxCell[][] = [
    ['JSA number', 'Title', 'Revision', 'Status', 'Site validation', 'Field use', 'Template', 'Facility', 'Department', 'Work area', 'Equipment', 'Job classification', 'Steps', 'Hazards', 'Highest residual risk', 'Risk not assessed', 'Effective', 'Review due']
  ]

  for (const j of rows as any[]) {
    const hz = (hazards.data || []).filter((h: any) => h.jsa_id === j.id)

    const worst = hz.reduce((acc: string | null, h: any) => {
      const b = h.validated_band_key || h.residual_band_key

      
return b && (!acc || order.indexOf(b) > order.indexOf(acc)) ? b : acc
    }, null)

    register.push([
      j.jsa_number,
      j.title,
      j.revision_label,
      statusLabel(j.status),
      j.validation_status.replace(/_/g, ' '),
      j.authorized_for_field_use ? 'Yes' : 'No',
      j.template_code || '',
      names.get(j.location_id) || '',
      names.get(j.department_id) || '',
      names.get(j.work_area_id) || j.work_area || '',
      names.get(j.equipment_id) || '',
      j.job_classification || '',
      (steps.data || []).filter((s: any) => s.jsa_id === j.id).length,
      hz.length,
      worst || '',
      hz.filter((h: any) => !(h.validated_band_key || h.residual_band_key)).length,
      j.effective_at ? String(j.effective_at).slice(0, 10) : '',
      j.review_due_at ? String(j.review_due_at).slice(0, 10) : ''
    ])
  }

  const detail: XlsxCell[][] = [['JSA number', 'Revision', 'Step', 'Step title', 'Hazard', 'Initial score', 'Initial band', 'Residual score', 'Residual band', 'Validated score', 'Validated band', 'Controls']]
  const byNumber = new Map((rows as any[]).map(j => [j.id, j]))
  const stepById = new Map((steps.data || []).map((s: any) => [s.id, s]))

  for (const h of (hazards.data || []).sort((a: any, b: any) => {
    const sa = stepById.get(a.step_id) as any
    const sb = stepById.get(b.step_id) as any

    
return String(byNumber.get(a.jsa_id)?.jsa_number).localeCompare(String(byNumber.get(b.jsa_id)?.jsa_number)) || (sa?.step_number ?? 0) - (sb?.step_number ?? 0)
  })) {
    const j = byNumber.get(h.jsa_id) as any
    const s = stepById.get(h.step_id) as any

    detail.push([
      j?.jsa_number,
      j?.revision_label,
      s?.step_number,
      s?.title,
      h.hazard_description,
      h.risk_score,
      h.risk_band_key,
      h.residual_score,
      h.residual_band_key,
      h.validated_score,
      h.validated_band_key,
      (controls.data || [])
        .filter((c: any) => c.hazard_id === h.id)
        .map((c: any) => '[' + c.control_type + '] ' + c.title + (c.mandatory ? ' (mandatory)' : ''))
        .join('; ')
    ])
  }

  const bytes = writeXlsx([
    { name: 'Master register', rows: register },
    { name: 'Steps and hazards', rows: detail }
  ])

  await writeForgeAudit({
    actorUserId: actor.userId,
    organizationId: actor.organizationId,
    action: 'jsa.export.register',
    entityType: 'forge_jsas',
    entityId: actor.organizationId,
    afterValue: { count: rows.length }
  })
  
return { ok: true as const, bytes, filename: 'jsa-master-register.xlsx' }
}
