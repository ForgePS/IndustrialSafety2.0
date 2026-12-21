/**
 * JSA template package rules (pure logic, no I/O).
 *
 * A template package is a manifest (identifiers, titles, categories, expected counts) plus one
 * template document per identifier. Package format: forge-jsa-template-package/v1. The importer
 * refuses incomplete or title-only templates; nothing is ever invented to fill a gap.
 *
 * Importable with `node --experimental-strip-types` (no path aliases, no runtime imports).
 */

export const TEMPLATE_PACKAGE_FORMAT = 'forge-jsa-template-package/v1'

export const CONTROL_TYPES = ['elimination', 'substitution', 'engineering', 'administrative', 'ppe'] as const
export type ControlType = (typeof CONTROL_TYPES)[number]

export const FACILITY_SCOPES = ['all', 'grain_elevator', 'rice_mill', 'grain_handling', 'verify', 'site_specific'] as const

export type TemplateRating = { likelihood: number; severity: number }

export type TemplateControl = {
  type: ControlType
  description: string
  responsible_role?: string | null
  mandatory?: boolean
  verification_required?: boolean
  verification_method?: string | null
}

export type TemplateHazard = {
  category?: string | null
  description: string
  consequence?: string | null
  initial: TemplateRating
  residual: TemplateRating
  controls: TemplateControl[]
}

export type TemplateStep = { number?: number; title: string; description?: string | null; hazards: TemplateHazard[] }

export type TemplateDocument = {
  code: string
  title: string
  category: string
  description?: string | null
  scope?: string | null
  job_classification?: string | null
  source_reference?: string | null
  authorized_personnel: string | string[]
  training_requirements: string[]
  emergency_procedures: string | string[]
  stop_work_criteria: string[]
  site_validation_requirements: string[]
  ppe: { type: string; requirement?: string | null; mandatory?: boolean; conditional?: string | null; inspection?: string | null }[]
  permits: { type: string; required?: boolean; conditional?: string | null; verification?: string | null }[]
  permits_note?: string | null
  regulatory_references: {
    authority: string
    standard_number: string
    section_number?: string | null
    edition?: string | null
    applicability?: string | null
    facility_scope?: string | null
    description?: string | null
    source_url?: string | null
    verified_date?: string | null
  }[]
  steps: TemplateStep[]
}

export type ManifestEntry = { code: string; title: string; category: string }

export type PackageManifest = {
  format: string
  package_key: string
  industry_key: string
  name: string
  package_version: string
  expected_template_count: number
  expected_step_count: number
  categories: { key: string; name: string; sort_order?: number }[]
  templates: ManifestEntry[]
  source_documents: { file: string; role?: string; status?: string }[]
}

export type Issue = { code: string; message: string; template?: string; path?: string }

const isText = (value: unknown): value is string => typeof value === 'string' && value.trim().length > 0
const isRating = (value: unknown) => Number.isInteger(value) && (value as number) >= 1 && (value as number) <= 5

const textListPresent = (value: unknown) =>
  isText(value) || (Array.isArray(value) && value.length > 0 && value.every(isText))

/** Normalizes common spellings (e.g. "PPE", "Engineering Control") without inventing content. */
export const normalizeControlType = (value: unknown): ControlType | null => {
  if (typeof value !== 'string') return null
  const v = value.trim().toLowerCase().replace(/\s*controls?$/, '')
  if (v === 'personal protective equipment') return 'ppe'
  return (CONTROL_TYPES as readonly string[]).includes(v) ? (v as ControlType) : null
}

/** Structural validation of one template document. Every issue blocks import. */
export const validateTemplate = (doc: unknown): Issue[] => {
  const issues: Issue[] = []
  const t = (doc || {}) as Partial<TemplateDocument>
  const code = typeof t.code === 'string' ? t.code : '?'
  const push = (c: string, message: string, path?: string) => issues.push({ code: c, message, template: code, path })

  if (!doc || typeof doc !== 'object' || Array.isArray(doc)) {
    push('not_object', 'Template must be a JSON object.')
    return issues
  }
  if (!isText(t.code) || !/^[A-Z0-9][A-Z0-9_-]{1,39}$/.test(t.code)) push('code', 'Template code is missing or invalid.', 'code')
  if (!isText(t.title)) push('title', 'Title is required.', 'title')
  if (!isText(t.category)) push('category', 'Category is required.', 'category')

  if (!Array.isArray(t.steps) || t.steps.length === 0) {
    push('title_only', 'Template has no job steps (title-only templates are not allowed).', 'steps')
  } else {
    t.steps.forEach((step, s) => {
      const p = 'steps[' + s + ']'
      if (!isText(step?.title)) push('step_title', 'Step title is required.', p + '.title')
      if (!Array.isArray(step?.hazards) || step.hazards.length === 0) {
        push('step_hazards', 'Each step needs at least one step-specific hazard.', p + '.hazards')
        return
      }
      step.hazards.forEach((hazard, h) => {
        const hp = p + '.hazards[' + h + ']'
        if (!isText(hazard?.description)) push('hazard_description', 'Hazard description is required.', hp + '.description')
        if (!isRating(hazard?.initial?.likelihood) || !isRating(hazard?.initial?.severity)) {
          push('initial_risk', 'Initial likelihood and severity (1-5) are required.', hp + '.initial')
        }
        if (!isRating(hazard?.residual?.likelihood) || !isRating(hazard?.residual?.severity)) {
          push('residual_risk', 'Provisional residual likelihood and severity (1-5) are required.', hp + '.residual')
        }
        if (!Array.isArray(hazard?.controls) || hazard.controls.length === 0) {
          push('hazard_controls', 'Each hazard needs at least one step-specific safety control.', hp + '.controls')
          return
        }
        hazard.controls.forEach((control, c) => {
          const cp = hp + '.controls[' + c + ']'
          if (!normalizeControlType(control?.type)) push('control_type', 'Control type must be one of ' + CONTROL_TYPES.join(', ') + '.', cp + '.type')
          if (!isText(control?.description)) push('control_description', 'Control description is required.', cp + '.description')
        })
      })
    })
  }

  if (!textListPresent(t.authorized_personnel)) push('authorized_personnel', 'Authorized personnel requirements are required.', 'authorized_personnel')
  if (!textListPresent(t.training_requirements)) push('training_requirements', 'Training requirements are required.', 'training_requirements')
  if (!textListPresent(t.emergency_procedures)) push('emergency_procedures', 'Emergency procedures are required.', 'emergency_procedures')
  if (!textListPresent(t.stop_work_criteria)) push('stop_work_criteria', 'Stop-work criteria are required.', 'stop_work_criteria')
  if (!textListPresent(t.site_validation_requirements)) {
    push('site_validation_requirements', 'Site validation requirements are required.', 'site_validation_requirements')
  }

  if (!Array.isArray(t.ppe) || t.ppe.length === 0) push('ppe', 'PPE requirements are required.', 'ppe')
  else t.ppe.forEach((item, i) => {
    if (!isText(item?.type) || !/^[a-z0-9][a-z0-9_]{1,79}$/.test(item.type)) push('ppe_type', 'PPE type key is invalid.', 'ppe[' + i + '].type')
  })

  if (!Array.isArray(t.permits)) push('permits', 'Permit requirements must be listed (use an empty list with permits_note when none apply).', 'permits')
  else if (t.permits.length === 0 && !isText(t.permits_note)) {
    push('permits_note', 'An empty permit list needs permits_note explaining why no permit applies.', 'permits_note')
  } else t.permits.forEach((item, i) => {
    if (!isText(item?.type) || !/^[a-z0-9][a-z0-9_]{1,79}$/.test(item.type)) push('permit_type', 'Permit type key is invalid.', 'permits[' + i + '].type')
    if (item?.required !== false && !isText(item?.verification)) {
      push('permit_verification', 'Required permits need verification requirements.', 'permits[' + i + '].verification')
    }
    if (item?.required === false && !isText(item?.conditional)) {
      push('permit_conditional', 'Conditional permits need the condition stated.', 'permits[' + i + '].conditional')
    }
  })

  if (!Array.isArray(t.regulatory_references) || t.regulatory_references.length === 0) {
    push('regulatory_references', 'At least one regulatory reference is required.', 'regulatory_references')
  } else t.regulatory_references.forEach((ref, i) => {
    if (!isText(ref?.authority) || !isText(ref?.standard_number)) {
      push('regulatory_reference', 'Regulatory references need an authority and standard number.', 'regulatory_references[' + i + ']')
    }
    if (ref?.facility_scope && !(FACILITY_SCOPES as readonly string[]).includes(ref.facility_scope)) {
      push('facility_scope', 'Unknown facility scope.', 'regulatory_references[' + i + '].facility_scope')
    }
    if (ref?.verified_date && !/^\d{4}-\d{2}-\d{2}$/.test(ref.verified_date)) {
      push('verified_date', 'verified_date must be YYYY-MM-DD.', 'regulatory_references[' + i + '].verified_date')
    }
  })

  return issues
}

export const templateCounts = (doc: Pick<TemplateDocument, 'steps'>) => {
  const steps = doc.steps?.length ?? 0
  const hazards = (doc.steps || []).reduce((n, s) => n + (s.hazards?.length ?? 0), 0)
  const controls = (doc.steps || []).reduce(
    (n, s) => n + (s.hazards || []).reduce((m, h) => m + (h.controls?.length ?? 0), 0),
    0
  )
  return { steps, hazards, controls }
}

export type PackageValidation = {
  ok: boolean
  issues: Issue[]
  templateCount: number
  stepCount: number
  missing: string[]
  unexpected: string[]
  duplicates: string[]
}

/** Validates a full package against its manifest: exact identifiers, no duplicates, step totals. */
export const validatePackage = (manifest: PackageManifest, templates: readonly unknown[]): PackageValidation => {
  const issues: Issue[] = []

  if (manifest.format !== TEMPLATE_PACKAGE_FORMAT) issues.push({ code: 'format', message: 'Unsupported package format.' })

  const manifestCodes = manifest.templates.map(t => t.code)
  const manifestDupes = manifestCodes.filter((code, i) => manifestCodes.indexOf(code) !== i)
  if (manifestDupes.length) issues.push({ code: 'manifest_duplicates', message: 'Manifest lists duplicate identifiers: ' + [...new Set(manifestDupes)].join(', ') })
  if (manifest.templates.length !== manifest.expected_template_count) {
    issues.push({ code: 'manifest_count', message: 'Manifest lists ' + manifest.templates.length + ' templates; expected ' + manifest.expected_template_count + '.' })
  }

  const categoryKeys = new Set(manifest.categories.map(c => c.key))
  const byCode = new Map(manifest.templates.map(t => [t.code, t]))
  const seen: string[] = []
  const duplicates: string[] = []
  let stepCount = 0

  for (const doc of templates) {
    const t = (doc || {}) as Partial<TemplateDocument>
    const code = String(t.code || '?')
    if (seen.includes(code)) duplicates.push(code)
    seen.push(code)

    issues.push(...validateTemplate(doc))
    if (Array.isArray(t.steps)) stepCount += t.steps.length

    const entry = byCode.get(code)
    if (!entry) continue
    if (entry.title !== t.title) issues.push({ code: 'title_mismatch', template: code, message: 'Title differs from manifest ("' + entry.title + '").' })
    if (entry.category !== t.category) issues.push({ code: 'category_mismatch', template: code, message: 'Category differs from manifest (' + entry.category + ').' })
    if (t.category && !categoryKeys.has(t.category)) issues.push({ code: 'unknown_category', template: code, message: 'Unknown category ' + t.category + '.' })
  }

  const missing = manifestCodes.filter(code => !seen.includes(code))
  const unexpected = [...new Set(seen.filter(code => !byCode.has(code)))]

  if (duplicates.length) issues.push({ code: 'duplicate_templates', message: 'Duplicate template identifiers: ' + [...new Set(duplicates)].join(', ') })
  if (missing.length) issues.push({ code: 'missing_templates', message: missing.length + ' manifest template(s) have no content: ' + missing.slice(0, 10).join(', ') + (missing.length > 10 ? ', ...' : '') })
  if (unexpected.length) issues.push({ code: 'unexpected_templates', message: 'Templates not in the manifest: ' + unexpected.join(', ') })
  if (templates.length > 0 && stepCount !== manifest.expected_step_count) {
    issues.push({ code: 'step_count', message: 'Package has ' + stepCount + ' job steps; the source register specifies ' + manifest.expected_step_count + '.' })
  }

  return {
    ok: issues.length === 0,
    issues,
    templateCount: new Set(seen).size,
    stepCount,
    missing,
    unexpected,
    duplicates: [...new Set(duplicates)]
  }
}

/** Deterministic JSON (sorted keys) for content hashing and change detection. */
export const stableStringify = (value: unknown): string => {
  if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? 'null'
  if (Array.isArray(value)) return '[' + value.map(stableStringify).join(',') + ']'
  const obj = value as Record<string, unknown>
  return '{' + Object.keys(obj).filter(k => obj[k] !== undefined).sort().map(k => JSON.stringify(k) + ':' + stableStringify(obj[k])).join(',') + '}'
}

/** Normalizes control types so the stored content matches the database vocabulary. */
export const normalizeTemplate = (doc: TemplateDocument): TemplateDocument => ({
  ...doc,
  code: doc.code.trim(),
  title: doc.title.trim(),
  steps: doc.steps.map((step, i) => ({
    ...step,
    number: i + 1,
    title: step.title.trim(),
    hazards: step.hazards.map(hazard => ({
      ...hazard,
      description: hazard.description.trim(),
      controls: hazard.controls.map(control => ({
        ...control,
        type: normalizeControlType(control.type) ?? control.type,
        description: control.description.trim()
      }))
    }))
  }))
})

// ---------------------------------------------------------------------------
// Master register (Excel) conversion.
//
// The register layout below is an ASSUMPTION pending the actual Forge_Rice_JSA_Master_Register.xlsx:
// one row per control, with the template / step / hazard columns repeated (or left blank to mean
// "same as the row above"). Column names are configurable through `columns`.
// ---------------------------------------------------------------------------
export const DEFAULT_REGISTER_COLUMNS = {
  code: 'JSA No',
  title: 'JSA Title',
  category: 'Category',
  stepNumber: 'Step No',
  stepTitle: 'Job Step',
  stepDescription: 'Step Description',
  hazardCategory: 'Hazard Category',
  hazard: 'Hazard',
  consequence: 'Potential Consequence',
  initialLikelihood: 'Initial L',
  initialSeverity: 'Initial S',
  residualLikelihood: 'Residual L',
  residualSeverity: 'Residual S',
  controlType: 'Control Type',
  control: 'Control',
  responsibleRole: 'Responsible',
  mandatory: 'Mandatory',
  verificationRequired: 'Verify',
  verificationMethod: 'Verification Method'
} as const

export type RegisterColumns = Record<keyof typeof DEFAULT_REGISTER_COLUMNS, string>

const yes = (value: unknown) => /^(y|yes|true|1|x)$/i.test(String(value ?? '').trim())

/**
 * Builds the step/hazard/control skeleton of each template from register rows. Header-level
 * sections (PPE, permits, emergency procedures, references, ...) come from the manual and must be
 * merged in before validation; this function does not fill them.
 */
export const registerRowsToSteps = (
  rows: readonly Record<string, unknown>[],
  columns: RegisterColumns = DEFAULT_REGISTER_COLUMNS
) => {
  const templates = new Map<string, { code: string; title: string; category: string; steps: TemplateStep[] }>()
  let last: Record<string, unknown> = {}
  const issues: Issue[] = []

  rows.forEach((raw, index) => {
    const row: Record<string, unknown> = {}
    for (const [key, header] of Object.entries(columns)) {
      const value = raw[header]
      row[key] = value === undefined || value === null || String(value).trim() === '' ? undefined : value
    }
    const sticky = (key: string) => (row[key] !== undefined ? row[key] : last[key])
    const code = String(sticky('code') ?? '').trim()
    if (!code) return

    let template = templates.get(code)
    if (!template) {
      template = { code, title: String(sticky('title') ?? '').trim(), category: String(sticky('category') ?? '').trim(), steps: [] }
      templates.set(code, template)
    }

    const stepNumber = Number(row.stepNumber ?? (row.code !== undefined ? undefined : last.stepNumber))
    const stepTitle = String(sticky('stepTitle') ?? '').trim()
    let step = template.steps.find(s => s.number === stepNumber)
    if (!step) {
      if (!Number.isInteger(stepNumber) || stepNumber < 1) {
        issues.push({ code: 'register_step', template: code, message: 'Row ' + (index + 2) + ': step number missing.' })
        return
      }
      step = { number: stepNumber, title: stepTitle, description: (row.stepDescription as string) ?? null, hazards: [] }
      template.steps.push(step)
    }

    const hazardText = row.hazard !== undefined ? String(row.hazard).trim() : null
    let hazard = hazardText ? undefined : step.hazards[step.hazards.length - 1]
    if (!hazard) {
      if (!hazardText) {
        issues.push({ code: 'register_hazard', template: code, message: 'Row ' + (index + 2) + ': hazard missing.' })
        return
      }
      hazard = {
        category: (row.hazardCategory as string) ?? null,
        description: hazardText,
        consequence: (row.consequence as string) ?? null,
        initial: { likelihood: Number(row.initialLikelihood), severity: Number(row.initialSeverity) },
        residual: { likelihood: Number(row.residualLikelihood), severity: Number(row.residualSeverity) },
        controls: []
      }
      step.hazards.push(hazard)
    }

    if (row.control !== undefined) {
      hazard.controls.push({
        type: (normalizeControlType(row.controlType) ?? String(row.controlType ?? '')) as ControlType,
        description: String(row.control).trim(),
        responsible_role: (row.responsibleRole as string) ?? null,
        mandatory: row.mandatory === undefined ? true : yes(row.mandatory),
        verification_required: yes(row.verificationRequired),
        verification_method: (row.verificationMethod as string) ?? null
      })
    }

    last = { ...last, ...Object.fromEntries(Object.entries(row).filter(([, v]) => v !== undefined)), stepNumber }
  })

  for (const template of templates.values()) template.steps.sort((a, b) => (a.number ?? 0) - (b.number ?? 0))

  return { templates: [...templates.values()], issues }
}

// ---------------------------------------------------------------------------------------------------------------
// Import planning. Templates are keyed by (scope, code, revision). An import never edits a stored revision: the
// same content is "unchanged", new content becomes the next revision and the earlier one is retired. Nothing
// here touches tenant JSAs; a JSA copied from a template is an independent record.

export type ExistingTemplateRevision = {
  id: string
  template_code: string
  revision_number: string
  content_hash: string
  status: string
}

export type ImportAction =
  | { action: 'create'; code: string; revision: string; hash: string }
  | { action: 'revise'; code: string; revision: string; hash: string; retireIds: string[] }
  | { action: 'unchanged'; code: string; revision: string; id: string }
  | { action: 'invalid'; code: string; issues: Issue[] }

export const nextRevisionNumber = (revisions: readonly string[]) => {
  const max = revisions.reduce((acc, r) => Math.max(acc, Number.parseInt(r, 10) || 0), -1)
  return String(max + 1).padStart(2, '0')
}

export const planTemplateImport = (
  templates: readonly { doc: unknown; hash: string }[],
  existing: readonly ExistingTemplateRevision[]
): ImportAction[] => {
  const byCode = new Map<string, ExistingTemplateRevision[]>()
  for (const row of existing) {
    const list = byCode.get(row.template_code) || []
    list.push(row)
    byCode.set(row.template_code, list)
  }

  const seen = new Set<string>()
  return templates.map(({ doc, hash }) => {
    const code = String((doc as { code?: unknown } | null)?.code || '?')
    const issues = validateTemplate(doc)
    if (seen.has(code)) issues.push({ code: 'duplicate_in_import', template: code, message: code + ' appears more than once in this import.' })
    seen.add(code)
    if (issues.length) return { action: 'invalid' as const, code, issues }

    const rows = byCode.get(code) || []
    if (!rows.length) return { action: 'create' as const, code, revision: '00', hash }

    // Duplicate detection: identical content already stored under any revision is not imported again.
    const same = rows.find(row => row.content_hash === hash)
    if (same) return { action: 'unchanged' as const, code, revision: same.revision_number, id: same.id }

    return {
      action: 'revise' as const,
      code,
      revision: nextRevisionNumber(rows.map(row => row.revision_number)),
      hash,
      retireIds: rows.filter(row => row.status !== 'retired').map(row => row.id)
    }
  })
}

export const summarizeImportPlan = (plan: readonly ImportAction[]) => ({
  created: plan.filter(p => p.action === 'create').length,
  revised: plan.filter(p => p.action === 'revise').length,
  unchanged: plan.filter(p => p.action === 'unchanged').length,
  invalid: plan.filter(p => p.action === 'invalid').length
})
