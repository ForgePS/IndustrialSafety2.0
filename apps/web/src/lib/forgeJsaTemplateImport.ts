/**
 * JSA template package importer, shared by the platform import (CLI and the admin import route) and a tenant's own
 * template imports. It takes any Supabase-shaped client so the CLI can run it with a service-role client of its own.
 *
 * Guarantees:
 * - Validation before writing: a template without authored steps, hazards, controls, PPE, emergency procedures or
 *   stop-work criteria is refused (title-only templates are never stored).
 * - A package import (manifest given) is all-or-nothing: any issue and nothing is written, so a partial rice package
 *   can never be presented as the complete import.
 * - Idempotent: content is hashed; identical content is "unchanged". Changed content becomes the next revision and
 *   the earlier revision is retired, never edited.
 * - Only template tables are written. Tenant JSAs copied from a template are independent records and are not touched.
 */
import { createHash } from 'node:crypto'

import {
  normalizeTemplate,
  planTemplateImport,
  stableStringify,
  summarizeImportPlan,
  templateCounts,
  validatePackage,
  type ImportAction,
  type Issue,
  type PackageManifest,
  type TemplateDocument
} from './forgeJsaTemplateRules.ts'

export type TemplateImportMode = 'validate' | 'apply'

export type TemplateImportInput = {

  // null = platform (global) templates; a uuid = that tenant's own templates.
  organizationId: string | null
  actorUserId: string | null
  industryKey: string
  templates: unknown[]
  manifest?: PackageManifest | null
  mode: TemplateImportMode
}

export type TemplateImportReport = {
  ok: boolean
  mode: TemplateImportMode
  packageKey: string | null
  issues: Issue[]
  summary: { created: number; revised: number; unchanged: number; invalid: number }
  templateCount: number
  stepCount: number
  actions: { code: string; action: ImportAction['action']; revision?: string; issues?: Issue[] }[]
  blocked?: string
}

export const templateContentHash = (doc: TemplateDocument) =>
  createHash('sha256').update(stableStringify(normalizeTemplate(doc))).digest('hex')

const scopeFilter = (query: any, organizationId: string | null) =>
  organizationId ? query.eq('organization_id', organizationId) : query.is('organization_id', null)

const asText = (value: unknown) => (Array.isArray(value) ? value.join('\n') : typeof value === 'string' ? value : null)

export const importTemplatePackage = async (client: any, input: TemplateImportInput): Promise<TemplateImportReport> => {
  const { organizationId, actorUserId, industryKey, manifest, mode } = input
  const templates = Array.isArray(input.templates) ? input.templates : []
  const issues: Issue[] = []

  const { data: categories, error: catError } = await client
    .from('forge_jsa_template_categories')
    .select('category_key')
    .eq('industry_key', industryKey)

  if (catError) throw new Error(catError.message)
  const categoryKeys = new Set<string>((categories || []).map((c: any) => c.category_key))

  if (!categoryKeys.size) issues.push({ code: 'unknown_industry', message: 'Industry ' + industryKey + ' has no template categories.' })

  for (const doc of templates) {
    const t = doc as Partial<TemplateDocument>

    if (t?.category && !categoryKeys.has(t.category)) {
      issues.push({ code: 'unknown_category', template: String(t.code || '?'), message: 'Unknown category ' + t.category + '.' })
    }
  }

  let packageValidation: ReturnType<typeof validatePackage> | null = null

  if (manifest) {
    if (manifest.industry_key !== industryKey) issues.push({ code: 'industry_mismatch', message: 'Manifest industry differs from the import industry.' })
    packageValidation = validatePackage(manifest, templates)
    issues.push(...packageValidation.issues)
  }

  const hashed = templates.map(doc => {
    let hash = ''

    try {
      hash = templateContentHash(doc as TemplateDocument)
    } catch {
      hash = ''
    }

    
return { doc, hash }
  })

  const codes = [...new Set(templates.map(doc => String((doc as any)?.code || '')).filter(Boolean))]
  let existing: any[] = []

  if (codes.length) {
    const { data, error } = await scopeFilter(
      client.from('forge_jsa_templates').select('id, template_code, revision_number, content_hash, status').in('template_code', codes),
      organizationId
    )

    if (error) throw new Error(error.message)
    existing = data || []
  }

  const plan = planTemplateImport(hashed, existing)

  for (const step of plan) if (step.action === 'invalid') issues.push(...step.issues.filter(i => !issues.includes(i)))

  const stepCount = templates.reduce<number>((n, doc) => n + (Array.isArray((doc as any)?.steps) ? (doc as any).steps.length : 0), 0)

  const report: TemplateImportReport = {
    ok: false,
    mode,
    packageKey: manifest?.package_key ?? null,
    issues: dedupeIssues(issues),
    summary: summarizeImportPlan(plan),
    templateCount: new Set(codes).size,
    stepCount,
    actions: plan.map(p =>
      p.action === 'invalid'
        ? { code: p.code, action: p.action, issues: p.issues }
        : { code: p.code, action: p.action, revision: p.revision }
    )
  }

  if (!templates.length) {
    report.blocked = manifest
      ? 'No authored template content was supplied for package ' + manifest.package_key + '. The source documents (' +
        manifest.source_documents.map(d => d.file).join(', ') + ') are required; nothing was imported.'
      : 'No templates were supplied.'
  }

  report.ok = report.issues.length === 0 && !report.blocked

  if (mode === 'apply') {
    if (report.ok) await applyPlan(client, { organizationId, actorUserId, industryKey, manifest: manifest ?? null, plan, hashed })
    await recordRun(client, { organizationId, actorUserId, industryKey, manifest: manifest ?? null, report })
  }

  return report
}

const dedupeIssues = (issues: Issue[]) => {
  const seen = new Set<string>()

  
return issues.filter(issue => {
    const key = issue.code + '|' + (issue.template || '') + '|' + issue.message

    if (seen.has(key)) return false
    seen.add(key)
    
return true
  })
}

const ensurePackage = async (
  client: any,
  organizationId: string | null,
  industryKey: string,
  manifest: PackageManifest,
  patch: Record<string, unknown>
) => {
  const { data: existing, error } = await scopeFilter(
    client.from('forge_jsa_template_packages').select('id').eq('package_key', manifest.package_key),
    organizationId
  ).maybeSingle()

  if (error) throw new Error(error.message)

  const row = {
    organization_id: organizationId,
    package_key: manifest.package_key,
    industry_key: industryKey,
    name: manifest.name,
    package_version: manifest.package_version || '1',
    expected_template_count: manifest.expected_template_count,
    expected_step_count: manifest.expected_step_count,
    source_documents: manifest.source_documents,
    updated_at: new Date().toISOString(),
    ...patch
  }

  if (existing) {
    const { error: updateError } = await client.from('forge_jsa_template_packages').update(row).eq('id', existing.id)

    if (updateError) throw new Error(updateError.message)
    
return existing.id as string
  }

  const { data: created, error: insertError } = await client.from('forge_jsa_template_packages').insert(row).select('id').single()

  if (insertError) throw new Error(insertError.message)
  
return created.id as string
}

const applyPlan = async (
  client: any,
  args: {
    organizationId: string | null
    actorUserId: string | null
    industryKey: string
    manifest: PackageManifest | null
    plan: ImportAction[]
    hashed: { doc: unknown; hash: string }[]
  }
) => {
  const { organizationId, actorUserId, industryKey, manifest, plan, hashed } = args
  const packageId = manifest ? await ensurePackage(client, organizationId, industryKey, manifest, {}) : null
  const docByCode = new Map(hashed.map(h => [String((h.doc as any).code), h.doc as TemplateDocument]))

  for (const step of plan) {
    if (step.action !== 'create' && step.action !== 'revise') continue
    const doc = normalizeTemplate(docByCode.get(step.code)!)
    const counts = templateCounts(doc)

    if (step.action === 'revise' && step.retireIds.length) {
      const { error } = await client
        .from('forge_jsa_templates')
        .update({ status: 'retired', retired_at: new Date().toISOString(), updated_at: new Date().toISOString() })
        .in('id', step.retireIds)

      if (error) throw new Error(error.message)
    }

    const { error } = await client.from('forge_jsa_templates').insert({
      organization_id: organizationId,
      package_id: packageId,
      industry_key: industryKey,
      category_key: doc.category,
      template_code: doc.code,
      title: doc.title,
      description: doc.description ?? null,
      scope: doc.scope ?? null,
      job_classification: doc.job_classification ?? null,
      status: 'draft',
      validation_status: 'not_validated',
      revision_number: step.revision,
      authorized_for_field_use: false,
      source_reference: doc.source_reference ?? asText(manifest?.source_documents.map(d => d.file)) ?? null,
      content: doc,
      content_hash: step.hash,
      step_count: counts.steps,
      hazard_count: counts.hazards,
      control_count: counts.controls,
      created_by: actorUserId
    })

    if (error) throw new Error(step.code + ': ' + error.message)
  }
}

const recordRun = async (
  client: any,
  args: {
    organizationId: string | null
    actorUserId: string | null
    industryKey: string
    manifest: PackageManifest | null
    report: TemplateImportReport
  }
) => {
  const { organizationId, actorUserId, industryKey, manifest, report } = args
  const packageKey = manifest?.package_key ?? (organizationId ? 'tenant.' + industryKey : 'platform.' + industryKey)

  const { error } = await client.from('forge_jsa_template_import_runs').insert({
    organization_id: organizationId,
    package_key: packageKey,
    actor_user_id: actorUserId,
    mode: report.mode,
    created_count: report.ok ? report.summary.created : 0,
    updated_count: report.ok ? report.summary.revised : 0,
    unchanged_count: report.ok ? report.summary.unchanged : 0,
    error_count: report.issues.length + (report.blocked ? 1 : 0),
    report
  })

  if (error) throw new Error(error.message)

  if (manifest) {
    const status = report.ok ? 'imported' : report.blocked ? 'awaiting_source' : 'failed'

    await ensurePackage(client, organizationId, industryKey, manifest, {
      import_status: status,
      ...(report.ok ? { imported_at: new Date().toISOString() } : {}),
      last_import_report: {
        ok: report.ok,
        blocked: report.blocked ?? null,
        summary: report.summary,
        template_count: report.templateCount,
        step_count: report.stepCount,
        issues: report.issues.slice(0, 200)
      }
    })
  }
}
