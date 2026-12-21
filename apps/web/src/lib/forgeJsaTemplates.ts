import riceManifest from '../../seeds/jsa/industries/rice-processing/manifest.json'
import { writeForgeAudit } from '@/lib/forgeAudit'
import { getForgePlatformRole } from '@/lib/forgeCreatorAuth'
import { can, cleanText, db, fail, isUuid, sameTenant, type JsaActor } from '@/lib/forgeJsaAccess'
import { importTemplatePackage } from '@/lib/forgeJsaTemplateImport'
import type { PackageManifest } from '@/lib/forgeJsaTemplateRules'
import { ensureTenantDefaultRiskMatrix } from '@/lib/forgeRiskMatrix'

/**
 * Industry template library. Platform (global) templates have organization_id null and are read-only to tenants:
 * a tenant copies one into an independent draft JSA (forge_jsa_instantiate_template). Tenant templates belong to
 * one organization. Template reads are always restricted to "global or my organization"; another tenant's template
 * id resolves as not found.
 */

export const PACKAGE_MANIFESTS: PackageManifest[] = [riceManifest as PackageManifest]

const TEMPLATE_LIST_COLUMNS =
  'id, organization_id, industry_key, category_key, template_code, title, description, status, validation_status, revision_number, authorized_for_field_use, step_count, hazard_count, control_count, updated_at'

export type TemplateFilters = { industry?: string | null; category?: string | null; search?: string | null; source?: 'platform' | 'tenant' | null }

export const listJsaTemplates = async (actor: JsaActor, filters: TemplateFilters = {}) => {
  if (!can(actor, 'jsa_jha.view')) return fail('You do not have permission to view templates.', 403)
  let query = db().from('forge_jsa_templates').select(TEMPLATE_LIST_COLUMNS).neq('status', 'retired')

  if (filters.source === 'platform') query = query.is('organization_id', null)
  else if (filters.source === 'tenant') query = query.eq('organization_id', actor.organizationId)
  else query = query.or('organization_id.is.null,organization_id.eq.' + actor.organizationId)
  if (filters.industry) query = query.eq('industry_key', filters.industry)
  if (filters.category) query = query.eq('category_key', filters.category)
  const search = cleanText(filters.search, 100)?.replace(/[%,()*]/g, ' ')

  if (search) query = query.or('template_code.ilike.%' + search + '%,title.ilike.%' + search + '%')
  const { data, error } = await query.order('template_code').limit(1000)

  if (error) return fail(error.message, 500)

  const [{ data: industries }, { data: categories }, { data: packages }] = await Promise.all([
    db().from('forge_jsa_industries').select('industry_key, name').eq('is_active', true).order('sort_order'),
    db().from('forge_jsa_template_categories').select('industry_key, category_key, name, sort_order').order('sort_order'),
    db()
      .from('forge_jsa_template_packages')
      .select('package_key, organization_id, import_status, imported_at, last_import_report')
      .or('organization_id.is.null,organization_id.eq.' + actor.organizationId)
  ])

  // The catalog of each shipped package, with its import status: a package without authored content is shown as
  // awaiting source documents, never as available templates.
  const catalog = PACKAGE_MANIFESTS.map(manifest => {
    const row = (packages || []).find((p: any) => p.package_key === manifest.package_key && p.organization_id === null)
    const imported = new Set((data || []).filter((t: any) => t.organization_id === null).map((t: any) => t.template_code))

    
return {
      packageKey: manifest.package_key,
      name: manifest.name,
      industryKey: manifest.industry_key,
      importStatus: (row?.import_status as string) || 'awaiting_source',
      importedAt: row?.imported_at ?? null,
      expectedTemplates: manifest.expected_template_count,
      expectedSteps: manifest.expected_step_count,
      sourceDocuments: manifest.source_documents,
      entries: manifest.templates.map(t => ({ ...t, imported: imported.has(t.code) }))
    }
  })

  return { ok: true as const, templates: data || [], industries: industries || [], categories: categories || [], catalog }
}

export const getJsaTemplate = async (actor: JsaActor, templateId: string) => {
  if (!can(actor, 'jsa_jha.view')) return fail('You do not have permission to view templates.', 403)
  if (!isUuid(templateId)) return fail('Template not found.', 404)

  const { data, error } = await db()
    .from('forge_jsa_templates')
    .select('*')
    .eq('id', templateId)
    .or('organization_id.is.null,organization_id.eq.' + actor.organizationId)
    .maybeSingle()

  if (error) return fail(error.message, 500)
  if (!data) return fail('Template not found.', 404)

  const { data: copies } = await db()
    .from('forge_jsas')
    .select('id, jsa_number, title, status, revision_label, created_at')
    .eq('organization_id', actor.organizationId)
    .eq('template_id', templateId)
    .is('archived_at', null)
    .order('created_at', { ascending: false })

  
return { ok: true as const, template: data, copies: copies || [] }
}

/** Copies a template into the tenant as an independent draft JSA. Duplicate copies need allowDuplicate. */
export const copyJsaTemplate = async (
  actor: JsaActor,
  templateId: string,
  input: { title?: unknown; locationId?: unknown; divisionId?: unknown; departmentId?: unknown; workAreaId?: unknown; equipmentId?: unknown; allowDuplicate?: unknown } = {}
) => {
  if (!can(actor, 'jsa_jha.create')) return fail('You do not have permission to create JSAs.', 403)
  const found = await getJsaTemplate(actor, templateId)

  if (!found.ok) return found
  if (found.template.status === 'retired') return fail('Retired templates cannot be copied.', 409)

  if (found.copies.length && !(input.allowDuplicate === true || input.allowDuplicate === 'true')) {
    return {
      ok: false as const,
      status: 409,
      error: 'This template was already copied as ' + found.copies.map((c: any) => c.jsa_number).join(', ') + '. Confirm to create another copy.',
      duplicates: found.copies
    }
  }

  const refs: [unknown, string, string][] = [
    [input.locationId, 'locations', 'location_id'],
    [input.divisionId, 'divisions', 'division_id'],
    [input.departmentId, 'forge_departments', 'department_id'],
    [input.workAreaId, 'forge_areas', 'work_area_id'],
    [input.equipmentId, 'forge_assets', 'equipment_id']
  ]

  const overrides: Record<string, string> = {}
  const title = cleanText(input.title, 300)

  if (title) overrides.title = title

  for (const [value, table, key] of refs) {
    const id = cleanText(value)

    if (!id) continue
    if (!(await sameTenant(actor, table, [id]))) return fail('The selected ' + key.replace(/_id$/, '').replace(/_/g, ' ') + ' is not in this organization.')
    overrides[key] = id
  }

  const matrix = await ensureTenantDefaultRiskMatrix({ organizationId: actor.organizationId, actorUserId: actor.userId })

  if (!matrix.ok) return fail('An active risk matrix is required before copying templates.', 409)

  const { data, error } = await db().rpc('forge_jsa_instantiate_template', {
    p_organization_id: actor.organizationId,
    p_template_id: templateId,
    p_actor_user_id: actor.userId,
    p_risk_matrix_id: matrix.matrixId,
    p_overrides: overrides
  })

  if (error) return fail(error.message, 400)
  if (!data?.ok) return fail(data?.error || 'Unable to copy the template.', 400)
  
return { ok: true as const, jsaId: data.jsa_id as string, jsaNumber: data.jsa_number as string }
}

export const bulkCopyJsaTemplates = async (actor: JsaActor, templateIds: unknown, input: { locationId?: unknown } = {}) => {
  if (!Array.isArray(templateIds) || !templateIds.length) return fail('Choose at least one template.')
  if (templateIds.length > 100) return fail('Copy at most 100 templates at a time.')
  const results: { templateId: string; ok: boolean; jsaId?: string; jsaNumber?: string; error?: string }[] = []

  for (const id of [...new Set(templateIds.map(String))]) {
    const r = await copyJsaTemplate(actor, id, { locationId: input.locationId })

    results.push(r.ok ? { templateId: id, ok: true, jsaId: r.jsaId, jsaNumber: r.jsaNumber } : { templateId: id, ok: false, error: r.error })
  }

  
return { ok: true as const, results, created: results.filter(r => r.ok).length, failed: results.filter(r => !r.ok).length }
}

const PLATFORM_IMPORT_ROLES = ['forge_owner', 'forge_creator']

/**
 * Template import. scope 'tenant' writes the organization's own templates (jsa_jha.templates_import);
 * scope 'platform' writes global templates and is limited to Forge platform owners and creators.
 */
export const importJsaTemplates = async (
  actor: JsaActor,
  input: { scope?: unknown; industryKey?: unknown; packageKey?: unknown; templates: unknown; mode?: unknown }
) => {
  const scope = input.scope === 'platform' ? 'platform' : 'tenant'

  if (scope === 'platform') {
    const role = await getForgePlatformRole(actor.userId)

    if (!role || !PLATFORM_IMPORT_ROLES.includes(role as string)) return fail('Only Forge platform administrators can import global templates.', 403)
  } else if (!can(actor, 'jsa_jha.templates_import')) {
    return fail('You do not have permission to import templates.', 403)
  }

  const templates = Array.isArray(input.templates) ? input.templates : []

  if (templates.length > 500) return fail('Import at most 500 templates at a time.')
  const manifest = input.packageKey ? PACKAGE_MANIFESTS.find(m => m.package_key === input.packageKey) : null

  if (input.packageKey && !manifest) return fail('Unknown template package.', 404)
  if (manifest && scope !== 'platform') return fail('Shipped industry packages are imported as platform templates.', 403)
  const industryKey = manifest?.industry_key || cleanText(input.industryKey, 80)

  if (!industryKey) return fail('Choose the industry.')
  const mode = input.mode === 'apply' ? 'apply' : 'validate'

  const report = await importTemplatePackage(db(), {
    organizationId: scope === 'platform' ? null : actor.organizationId,
    actorUserId: actor.userId,
    industryKey,
    manifest,
    templates,
    mode
  })

  if (mode === 'apply') {
    await writeForgeAudit({
      actorUserId: actor.userId,
      organizationId: actor.organizationId,
      action: 'jsa.templates.import',
      entityType: 'forge_jsa_templates',
      entityId: manifest?.package_key || industryKey,
      afterValue: { scope, ok: report.ok, summary: report.summary, issues: report.issues.length, blocked: report.blocked ?? null }
    })
  }

  
return { ok: true as const, report }
}
