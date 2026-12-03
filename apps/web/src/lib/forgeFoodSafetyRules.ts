/**
 * Slice 16: Food Safety & Process Management rules. Pure and self-contained (no "@/" imports) so the unit tests
 * can load it directly.
 *
 * Structure follows FSMA Preventive Controls for Human Food (21 CFR 117 subpart C) with HACCP-style critical
 * control points:
 * - a written food safety plan per facility (117.126) with process steps, a hazard analysis (117.130) and
 *   preventive controls (117.135) — process controls (CCPs), allergen, sanitation and supply-chain controls;
 * - monitoring (117.145), corrective actions (117.150) and verification, including records review within seven
 *   working days (117.165(a)(4)) and reanalysis at least every three years (117.170);
 * - lots with one-up / one-down traceability, holds and mock recalls (117.139 recall plan);
 * - prerequisite programs (sanitation schedules, allergen changeovers, environmental monitoring, approved
 *   suppliers — 117.410) and management of change for anything that touches the plan.
 */

// ---------------------------------------------------------------------------
// Vocabularies
// ---------------------------------------------------------------------------

type Option = { readonly key: string; readonly label: string }

/** The nine major food allergens (FALCPA + FASTER Act). */
export const ALLERGENS = [
  { key: 'milk', label: 'Milk' },
  { key: 'eggs', label: 'Eggs' },
  { key: 'fish', label: 'Fish' },
  { key: 'crustacean_shellfish', label: 'Crustacean shellfish' },
  { key: 'tree_nuts', label: 'Tree nuts' },
  { key: 'peanuts', label: 'Peanuts' },
  { key: 'wheat', label: 'Wheat' },
  { key: 'soybeans', label: 'Soybeans' },
  { key: 'sesame', label: 'Sesame' }
] as const

export const STEP_TYPES = [
  { key: 'receiving', label: 'Receiving' },
  { key: 'storage', label: 'Storage' },
  { key: 'preparation', label: 'Preparation' },
  { key: 'processing', label: 'Processing' },
  { key: 'kill_step', label: 'Kill step / lethality' },
  { key: 'cooling', label: 'Cooling' },
  { key: 'packaging', label: 'Packaging' },
  { key: 'labeling', label: 'Labeling' },
  { key: 'inspection', label: 'Inspection / detection' },
  { key: 'shipping', label: 'Shipping' },
  { key: 'other', label: 'Other' }
] as const

export const HAZARD_TYPES = [
  { key: 'biological', label: 'Biological' },
  { key: 'chemical', label: 'Chemical' },
  { key: 'physical', label: 'Physical' },
  { key: 'radiological', label: 'Radiological' },
  { key: 'allergen', label: 'Allergen' }
] as const

export const RISK_LEVELS = [
  { key: 'low', label: 'Low' },
  { key: 'medium', label: 'Medium' },
  { key: 'high', label: 'High' }
] as const

export const CONTROL_TYPES = [
  { key: 'ccp', label: 'Process control (CCP)' },
  { key: 'process', label: 'Process preventive control' },
  { key: 'allergen', label: 'Allergen control' },
  { key: 'sanitation', label: 'Sanitation control' },
  { key: 'supply_chain', label: 'Supply-chain control' },
  { key: 'other', label: 'Other preventive control' }
] as const

export const MEASURE_TYPES = [
  { key: 'numeric', label: 'Measured value' },
  { key: 'pass_fail', label: 'Pass / fail check' }
] as const

export const PLAN_STATUSES = [
  { key: 'draft', label: 'Draft' },
  { key: 'in_review', label: 'In review' },
  { key: 'approved', label: 'Approved' },
  { key: 'superseded', label: 'Superseded' },
  { key: 'retired', label: 'Retired' }
] as const

export const DEVIATION_STATUSES = [
  { key: 'open', label: 'Open' },
  { key: 'corrected', label: 'Corrected, awaiting closure' },
  { key: 'closed', label: 'Closed' },
  { key: 'voided', label: 'Voided' }
] as const

export const DISPOSITIONS = [
  { key: 'pending', label: 'Pending evaluation' },
  { key: 'hold', label: 'On hold' },
  { key: 'released_after_evaluation', label: 'Released after evaluation' },
  { key: 'reworked', label: 'Reworked / reprocessed' },
  { key: 'diverted', label: 'Diverted to non-food use' },
  { key: 'destroyed', label: 'Destroyed' },
  { key: 'not_applicable', label: 'No product affected' }
] as const

export const VERIFICATION_TYPES = [
  { key: 'records_review', label: 'Records review' },
  { key: 'calibration', label: 'Instrument calibration' },
  { key: 'product_testing', label: 'Product testing' },
  { key: 'environmental_monitoring', label: 'Environmental monitoring review' },
  { key: 'validation', label: 'Validation' },
  { key: 'reanalysis', label: 'Plan reanalysis' },
  { key: 'internal_audit', label: 'Internal audit' },
  { key: 'observation', label: 'On-floor observation' }
] as const

export const LOT_TYPES = [
  { key: 'ingredient', label: 'Ingredient / raw material' },
  { key: 'packaging', label: 'Packaging' },
  { key: 'wip', label: 'Work in progress' },
  { key: 'finished', label: 'Finished product' }
] as const

export const LOT_STATUSES = [
  { key: 'pending', label: 'Pending release' },
  { key: 'released', label: 'Released' },
  { key: 'on_hold', label: 'On hold' },
  { key: 'rejected', label: 'Rejected' },
  { key: 'destroyed', label: 'Destroyed' }
] as const

export const SUPPLIER_STATUSES = [
  { key: 'pending', label: 'Pending approval' },
  { key: 'approved', label: 'Approved' },
  { key: 'conditional', label: 'Conditionally approved' },
  { key: 'suspended', label: 'Suspended' },
  { key: 'disapproved', label: 'Disapproved' }
] as const

export const PROGRAM_TYPES = [
  { key: 'sanitation', label: 'Sanitation (master sanitation schedule)' },
  { key: 'allergen', label: 'Allergen control' },
  { key: 'environmental_monitoring', label: 'Environmental monitoring' },
  { key: 'pest_control', label: 'Pest control' },
  { key: 'glass_brittle_plastic', label: 'Glass & brittle plastic' },
  { key: 'water', label: 'Water quality' },
  { key: 'hygiene', label: 'Personnel hygiene & GMP' },
  { key: 'maintenance', label: 'Preventive maintenance' },
  { key: 'other', label: 'Other' }
] as const

export const EMP_ZONES = [
  { key: '1', label: 'Zone 1 — food-contact surface' },
  { key: '2', label: 'Zone 2 — next to food contact' },
  { key: '3', label: 'Zone 3 — in the processing room' },
  { key: '4', label: 'Zone 4 — outside the processing room' }
] as const

export const EMP_TESTS = [
  { key: 'listeria_spp', label: 'Listeria spp.' },
  { key: 'listeria_monocytogenes', label: 'Listeria monocytogenes' },
  { key: 'salmonella', label: 'Salmonella' },
  { key: 'enterobacteriaceae', label: 'Enterobacteriaceae' },
  { key: 'apc', label: 'Aerobic plate count' },
  { key: 'atp', label: 'ATP (RLU)' },
  { key: 'allergen_swab', label: 'Allergen swab' },
  { key: 'other', label: 'Other' }
] as const

export const EMP_RESULTS = [
  { key: 'pending', label: 'Pending' },
  { key: 'negative', label: 'Negative / pass' },
  { key: 'positive', label: 'Positive / fail' }
] as const

export const CHANGE_TYPES = [
  { key: 'formulation', label: 'Recipe / formulation' },
  { key: 'process_step', label: 'Process step' },
  { key: 'critical_limit', label: 'Critical limit or control' },
  { key: 'equipment', label: 'Equipment' },
  { key: 'supplier', label: 'Supplier or ingredient source' },
  { key: 'packaging', label: 'Packaging or labeling' },
  { key: 'facility', label: 'Facility or layout' },
  { key: 'other', label: 'Other' }
] as const

export const CHANGE_STATUSES = [
  { key: 'draft', label: 'Draft' },
  { key: 'submitted', label: 'Submitted for review' },
  { key: 'approved', label: 'Approved' },
  { key: 'rejected', label: 'Rejected' },
  { key: 'implemented', label: 'Implemented' },
  { key: 'verified', label: 'Verified and closed' },
  { key: 'canceled', label: 'Canceled' }
] as const

export const IMPACT_LEVELS = [
  { key: 'none', label: 'No food safety impact' },
  { key: 'low', label: 'Low' },
  { key: 'high', label: 'High' }
] as const

const keysOf = (options: readonly Option[]) => options.map(item => item.key)

const labelIn = (options: readonly Option[]) => (key: string | null | undefined) =>
  options.find(item => item.key === key)?.label || key || ''

const isIn =
  (options: readonly Option[]) =>
  (value: unknown): value is string =>
    typeof value === 'string' && options.some(item => item.key === value)

export const allergenLabel = labelIn(ALLERGENS)
export const stepTypeLabel = labelIn(STEP_TYPES)
export const hazardTypeLabel = labelIn(HAZARD_TYPES)
export const controlTypeLabel = labelIn(CONTROL_TYPES)
export const planStatusLabel = labelIn(PLAN_STATUSES)
export const deviationStatusLabel = labelIn(DEVIATION_STATUSES)
export const dispositionLabel = labelIn(DISPOSITIONS)
export const verificationTypeLabel = labelIn(VERIFICATION_TYPES)
export const lotTypeLabel = labelIn(LOT_TYPES)
export const lotStatusLabel = labelIn(LOT_STATUSES)
export const supplierStatusLabel = labelIn(SUPPLIER_STATUSES)
export const programTypeLabel = labelIn(PROGRAM_TYPES)
export const empZoneLabel = labelIn(EMP_ZONES)
export const empTestLabel = labelIn(EMP_TESTS)
export const empResultLabel = labelIn(EMP_RESULTS)
export const changeTypeLabel = labelIn(CHANGE_TYPES)
export const changeStatusLabel = labelIn(CHANGE_STATUSES)
export const impactLabel = labelIn(IMPACT_LEVELS)
export const riskLabel = labelIn(RISK_LEVELS)

// ---------------------------------------------------------------------------
// Primitives
// ---------------------------------------------------------------------------

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export const isUuid = (value: unknown): value is string => typeof value === 'string' && UUID.test(value)

export const isDate = (value: unknown): value is string => {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false
  const parsed = new Date(value + 'T00:00:00Z')

  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value
}

/** An ISO timestamp, or a datetime-local value ("2026-12-03T08:15"), as an ISO string; null if neither. */
export const toTimestamp = (value: unknown): string | null => {
  if (typeof value !== 'string' || !value.trim()) return null
  const raw = value.trim()

  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(raw)) return null
  const parsed = new Date(raw)

  return Number.isNaN(parsed.getTime()) ? null : parsed.toISOString()
}

const text = (value: unknown) =>
  typeof value === 'string' ? value.replace(/\r\n/g, '\n').trim() : typeof value === 'number' ? String(value) : ''

const line = (value: unknown) => text(value).replace(/\s+/g, ' ')

const optional = (value: unknown, max: number) => {
  const cleaned = text(value)

  return cleaned ? cleaned.slice(0, max) : null
}

const optionalLine = (value: unknown, max: number) => {
  const cleaned = line(value)

  return cleaned ? cleaned.slice(0, max) : null
}

export const truthy = (value: unknown) =>
  value === true || value === 'true' || value === 'on' || value === '1' || value === 1

/** A finite number from a form value ("1,250.5" allowed); undefined when blank; NaN when not a number. */
export const toNumber = (value: unknown): number | undefined => {
  if (value === null || value === undefined) return undefined
  if (typeof value === 'number') return Number.isFinite(value) ? value : NaN
  const cleaned = String(value).replace(/,/g, '').trim()

  if (!cleaned) return undefined

  return /^-?\d+(\.\d+)?$/.test(cleaned) ? Number(cleaned) : NaN
}

const uuidList = (value: unknown) => [...new Set((Array.isArray(value) ? value : value ? [value] : []).map(String))]

export const addDays = (iso: string, days: number) => {
  const date = new Date(iso.slice(0, 10) + 'T00:00:00Z')

  date.setUTCDate(date.getUTCDate() + days)

  return date.toISOString().slice(0, 10)
}

export const addMonths = (iso: string, months: number) => {
  const [year, month, day] = iso.slice(0, 10).split('-').map(Number)
  const target = new Date(Date.UTC(year, month - 1 + months, 1))
  const lastDay = new Date(Date.UTC(target.getUTCFullYear(), target.getUTCMonth() + 1, 0)).getUTCDate()

  target.setUTCDate(Math.min(day, lastDay))

  return target.toISOString().slice(0, 10)
}

/** Adds working days (Monday to Friday). */
export const addWorkingDays = (iso: string, days: number) => {
  const date = new Date(iso.slice(0, 10) + 'T00:00:00Z')
  let left = days

  while (left > 0) {
    date.setUTCDate(date.getUTCDate() + 1)
    const weekday = date.getUTCDay()

    if (weekday !== 0 && weekday !== 6) left -= 1
  }

  return date.toISOString().slice(0, 10)
}

/** Goes back working days (Monday to Friday). */
export const subtractWorkingDays = (iso: string, days: number) => {
  const date = new Date(iso.slice(0, 10) + 'T00:00:00Z')
  let left = days

  while (left > 0) {
    date.setUTCDate(date.getUTCDate() - 1)
    const weekday = date.getUTCDay()

    if (weekday !== 0 && weekday !== 6) left -= 1
  }

  return date.toISOString().slice(0, 10)
}

export const daysBetween = (from: string, to: string) =>
  Math.round(
    (new Date(to.slice(0, 10) + 'T00:00:00Z').getTime() - new Date(from.slice(0, 10) + 'T00:00:00Z').getTime()) /
      86_400_000
  )

type Clean<T> = T | { error: string }

// ---------------------------------------------------------------------------
// Settings
// ---------------------------------------------------------------------------

export type FoodSettings = {
  recordsReviewDays: number
  monitoringGraceMinutes: number
  warningDays: number
  mockRecallTargetMinutes: number
  supplierReviewMonths: number
  reanalysisMonths: number
}

export const DEFAULT_SETTINGS: FoodSettings = {
  recordsReviewDays: 7,
  monitoringGraceMinutes: 15,
  warningDays: 14,
  mockRecallTargetMinutes: 120,
  supplierReviewMonths: 12,
  reanalysisMonths: 36
}

const intIn = (value: unknown, min: number, max: number) => {
  const number = toNumber(value)

  return number !== undefined && Number.isInteger(number) && number >= min && number <= max ? number : null
}

export const cleanSettings = (raw: Record<string, unknown>): Clean<FoodSettings> => {
  const recordsReviewDays = intIn(raw.recordsReviewDays, 1, 7)
  const monitoringGraceMinutes = intIn(raw.monitoringGraceMinutes, 0, 240)
  const warningDays = intIn(raw.warningDays, 1, 90)
  const mockRecallTargetMinutes = intIn(raw.mockRecallTargetMinutes, 15, 1440)
  const supplierReviewMonths = intIn(raw.supplierReviewMonths, 1, 36)
  const reanalysisMonths = intIn(raw.reanalysisMonths, 1, 36)

  if (recordsReviewDays === null)
    return { error: 'Records review must be 1 to 7 working days (21 CFR 117.165 allows at most 7).' }
  if (monitoringGraceMinutes === null) return { error: 'Monitoring grace must be 0 to 240 minutes.' }
  if (warningDays === null) return { error: 'The warning window must be 1 to 90 days.' }
  if (mockRecallTargetMinutes === null) return { error: 'The mock recall target must be 15 to 1,440 minutes.' }
  if (supplierReviewMonths === null) return { error: 'Supplier review must be every 1 to 36 months.' }
  if (reanalysisMonths === null)
    return { error: 'Plan reanalysis must be every 1 to 36 months (21 CFR 117.170 requires at least every 3 years).' }

  return {
    recordsReviewDays,
    monitoringGraceMinutes,
    warningDays,
    mockRecallTargetMinutes,
    supplierReviewMonths,
    reanalysisMonths
  }
}

// ---------------------------------------------------------------------------
// Products and suppliers
// ---------------------------------------------------------------------------

export type ProductInput = {
  name: string
  code: string | null
  description: string | null
  intendedUse: string | null
  allergens: string[]
  shelfLifeDays: number | null
}

export const cleanProductInput = (raw: Record<string, unknown>): Clean<ProductInput> => {
  const name = line(raw.name)

  if (!name || name.length > 200) return { error: 'Give the product a name (up to 200 characters).' }

  const allergens = [
    ...new Set((Array.isArray(raw.allergens) ? raw.allergens : raw.allergens ? [raw.allergens] : []).map(String))
  ]

  if (!allergens.every(isIn(ALLERGENS))) return { error: 'Pick allergens from the list.' }

  const shelf = toNumber(raw.shelfLifeDays)

  if (shelf !== undefined && (!Number.isInteger(shelf) || shelf < 1 || shelf > 3650))
    return { error: 'Shelf life must be 1 to 3,650 days.' }

  return {
    name,
    code: optionalLine(raw.code, 60)?.toUpperCase() || null,
    description: optional(raw.description, 2000),
    intendedUse: optional(raw.intendedUse, 1000),
    allergens: keysOf(ALLERGENS).filter(key => allergens.includes(key)),
    shelfLifeDays: shelf ?? null
  }
}

export type SupplierInput = {
  name: string
  contactName: string | null
  contactEmail: string | null
  contactPhone: string | null
  materials: string | null
  riskLevel: string
  notes: string | null
}

export const cleanSupplierInput = (raw: Record<string, unknown>): Clean<SupplierInput> => {
  const name = line(raw.name)

  if (!name || name.length > 200) return { error: 'Give the supplier a name (up to 200 characters).' }

  const email = optionalLine(raw.contactEmail, 254)?.toLowerCase() || null

  if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return { error: 'Enter a valid contact email.' }

  const riskLevel = text(raw.riskLevel) || 'medium'

  if (!isIn(RISK_LEVELS)(riskLevel)) return { error: 'Pick a risk level.' }

  return {
    name,
    contactName: optionalLine(raw.contactName, 120),
    contactEmail: email,
    contactPhone: optionalLine(raw.contactPhone, 40),
    materials: optional(raw.materials, 1000),
    riskLevel,
    notes: optional(raw.notes, 5000)
  }
}

/** Ingredients may be received from approved or conditionally approved suppliers only. */
export const supplierUsable = (status: string | null | undefined) => status === 'approved' || status === 'conditional'

export const supplierStatusChange = (
  from: string,
  to: string,
  reason: string | null
): { ok: true } | { error: string } => {
  if (!isIn(SUPPLIER_STATUSES)(to)) return { error: 'Pick a status.' }
  if (from === to) return { error: 'It already has that status.' }
  if ((to === 'suspended' || to === 'disapproved' || to === 'conditional') && !reason)
    return { error: 'Give a reason.' }

  return { ok: true }
}

// ---------------------------------------------------------------------------
// Food safety plans: steps, hazards, controls
// ---------------------------------------------------------------------------

export type PlanInput = {
  title: string
  locationId: string
  scope: string | null
  productIds: string[]
  pcqiUserId: string | null
}

export const cleanPlanInput = (raw: Record<string, unknown>): Clean<PlanInput> => {
  const title = line(raw.title)

  if (!title || title.length > 200) return { error: 'Give the plan a title (up to 200 characters).' }
  if (!isUuid(raw.locationId)) return { error: 'Pick the facility (location) the plan covers.' }

  const productIds = uuidList(raw.productIds)

  if (!productIds.every(isUuid)) return { error: 'Pick products from the list.' }
  if (raw.pcqiUserId && !isUuid(raw.pcqiUserId)) return { error: 'Pick the PCQI from the list.' }

  return {
    title,
    locationId: raw.locationId,
    scope: optional(raw.scope, 5000),
    productIds,
    pcqiUserId: (raw.pcqiUserId as string) || null
  }
}

export type StepInput = { sequence: number; name: string; stepType: string; description: string | null }

export const cleanStepInput = (raw: Record<string, unknown>): Clean<StepInput> => {
  const sequence = intIn(raw.sequence, 1, 999)
  const name = line(raw.name)
  const stepType = text(raw.stepType)

  if (sequence === null) return { error: 'The step number must be 1 to 999.' }
  if (!name || name.length > 160) return { error: 'Name the step (up to 160 characters).' }
  if (!isIn(STEP_TYPES)(stepType)) return { error: 'Pick a step type.' }

  return { sequence, name, stepType, description: optional(raw.description, 2000) }
}

export type HazardInput = {
  stepId: string
  hazardType: string
  description: string
  severity: string
  likelihood: string
  requiresControl: boolean
  justification: string
}

export const cleanHazardInput = (raw: Record<string, unknown>): Clean<HazardInput> => {
  const description = line(raw.description)
  const justification = text(raw.justification)

  if (!isUuid(raw.stepId)) return { error: 'Pick the process step.' }
  if (!isIn(HAZARD_TYPES)(raw.hazardType)) return { error: 'Pick the hazard type.' }
  if (!description || description.length > 500) return { error: 'Describe the hazard (up to 500 characters).' }
  if (!isIn(RISK_LEVELS)(raw.severity)) return { error: 'Pick the severity.' }
  if (!isIn(RISK_LEVELS)(raw.likelihood)) return { error: 'Pick the likelihood.' }
  if (!justification) return { error: 'Give the justification for the decision (21 CFR 117.130 requires it).' }

  return {
    stepId: raw.stepId,
    hazardType: raw.hazardType,
    description,
    severity: raw.severity,
    likelihood: raw.likelihood,
    requiresControl: truthy(raw.requiresControl),
    justification: justification.slice(0, 2000)
  }
}

/** A hazard needs a preventive control when either severity or likelihood is high, or both are medium. */
export const suggestsControl = (severity: string, likelihood: string) =>
  severity === 'high' || likelihood === 'high' || (severity === 'medium' && likelihood === 'medium')

export type ControlInput = {
  stepId: string
  hazardId: string | null
  controlType: string
  code: string
  name: string
  measureType: string
  parameter: string | null
  unit: string | null
  criticalMin: number | null
  criticalMax: number | null
  monitoringProcedure: string
  frequencyMinutes: number
  correctiveActionProcedure: string | null
  verificationProcedure: string | null
}

export const cleanControlInput = (raw: Record<string, unknown>): Clean<ControlInput> => {
  if (!isUuid(raw.stepId)) return { error: 'Pick the process step.' }
  if (raw.hazardId && !isUuid(raw.hazardId)) return { error: 'Pick the hazard from the list.' }
  if (!isIn(CONTROL_TYPES)(raw.controlType)) return { error: 'Pick the control type.' }

  const code = line(raw.code).toUpperCase()
  const name = line(raw.name)

  if (!code || code.length > 30) return { error: 'Give the control a code, like CCP-1 or PC-ALG-1.' }
  if (!name || name.length > 200) return { error: 'Name the control (up to 200 characters).' }

  const measureType = text(raw.measureType) || 'numeric'

  if (!isIn(MEASURE_TYPES)(measureType)) return { error: 'Pick how it is measured.' }

  const min = toNumber(raw.criticalMin)
  const max = toNumber(raw.criticalMax)

  if (Number.isNaN(min) || Number.isNaN(max)) return { error: 'Critical limits must be numbers.' }

  let criticalMin: number | null = null
  let criticalMax: number | null = null
  const parameter = optionalLine(raw.parameter, 120)

  if (measureType === 'numeric') {
    criticalMin = min ?? null
    criticalMax = max ?? null
    if (criticalMin === null && criticalMax === null) return { error: 'Set a minimum or maximum critical limit.' }
    if (criticalMin !== null && criticalMax !== null && criticalMin > criticalMax)
      return { error: 'The minimum limit is above the maximum.' }
    if (!parameter) return { error: 'Name what is measured, like "Internal temperature".' }
  }

  const monitoringProcedure = text(raw.monitoringProcedure)
  const frequencyMinutes = intIn(raw.frequencyMinutes, 1, 43200)

  if (!monitoringProcedure) return { error: 'Describe how it is monitored (what, how, how often, who).' }
  if (frequencyMinutes === null) return { error: 'Monitoring frequency must be 1 minute to 30 days.' }

  const correctiveActionProcedure = optional(raw.correctiveActionProcedure, 3000)
  const verificationProcedure = optional(raw.verificationProcedure, 3000)

  if (raw.controlType === 'ccp' && !correctiveActionProcedure)
    return { error: 'A CCP needs its corrective action procedure.' }
  if (raw.controlType === 'ccp' && !verificationProcedure) return { error: 'A CCP needs its verification procedure.' }

  return {
    stepId: raw.stepId,
    hazardId: (raw.hazardId as string) || null,
    controlType: raw.controlType,
    code,
    name,
    measureType,
    parameter,
    unit: optionalLine(raw.unit, 30),
    criticalMin,
    criticalMax,
    monitoringProcedure: monitoringProcedure.slice(0, 3000),
    frequencyMinutes,
    correctiveActionProcedure,
    verificationProcedure
  }
}

export type PlanProblem = { code: string; message: string }

/**
 * What stops a plan from going to review: it needs steps; every hazard that needs a control has an active
 * one; every control has a monitoring procedure; CCPs have limits, corrective actions and verification.
 */
export const planReadiness = ({
  steps,
  hazards,
  controls,
  productCount
}: {
  steps: { id: string; name: string }[]
  hazards: { id: string; description: string; requires_control: boolean }[]
  controls: {
    id: string
    code: string
    hazard_id: string | null
    control_type: string
    measure_type: string
    critical_min: number | null
    critical_max: number | null
    corrective_action_procedure: string | null
    verification_procedure: string | null
    active: boolean
  }[]
  productCount: number
}): PlanProblem[] => {
  const problems: PlanProblem[] = []
  const active = controls.filter(control => control.active)

  if (!productCount) problems.push({ code: 'no_products', message: 'Add at least one product the plan covers.' })
  if (!steps.length) problems.push({ code: 'no_steps', message: 'Add the process flow steps.' })
  if (!hazards.length)
    problems.push({ code: 'no_hazards', message: 'Record the hazard analysis (at least one hazard evaluated).' })

  for (const hazard of hazards) {
    if (hazard.requires_control && !active.some(control => control.hazard_id === hazard.id)) {
      problems.push({
        code: 'uncontrolled_' + hazard.id,
        message: `Hazard "${hazard.description}" needs a preventive control.`
      })
    }
  }

  for (const control of active) {
    if (control.measure_type === 'numeric' && control.critical_min === null && control.critical_max === null) {
      problems.push({ code: 'limits_' + control.id, message: `${control.code} has no critical limits.` })
    }

    if (control.control_type === 'ccp' && (!control.corrective_action_procedure || !control.verification_procedure)) {
      problems.push({
        code: 'ccp_' + control.id,
        message: `${control.code} needs corrective action and verification procedures.`
      })
    }
  }

  return problems
}

/** Allowed plan status moves. Approved → superseded only happens when a newer version is approved. */
const PLAN_MOVES: Record<string, string[]> = {
  draft: ['in_review', 'retired'],
  in_review: ['draft', 'approved'],
  approved: ['retired', 'superseded'],
  superseded: [],
  retired: []
}

export const planMoveAllowed = (from: string, to: string) => (PLAN_MOVES[from] || []).includes(to)

/** Whoever submitted a plan for review can't approve it. */
export const canApprovePlan = ({
  status,
  submittedBy,
  approverId
}: {
  status: string
  submittedBy: string | null
  approverId: string
}): { ok: true } | { error: string } => {
  if (status !== 'in_review') return { error: 'Only a plan in review can be approved.' }
  if (submittedBy && submittedBy === approverId)
    return { error: 'Someone other than the person who submitted it must approve it.' }

  return { ok: true }
}

export const reanalysisDue = (approvedOn: string | null, months: number) =>
  approvedOn ? addMonths(approvedOn, months) : null

// ---------------------------------------------------------------------------
// Monitoring
// ---------------------------------------------------------------------------

export type ControlLimits = {
  measure_type: string
  critical_min: number | string | null
  critical_max: number | string | null
}

/** Whether a reading is within the critical limits. Min and max are inclusive. */
export const withinLimits = (
  control: ControlLimits,
  reading: { numericValue: number | null; passed: boolean | null }
) => {
  if (control.measure_type === 'pass_fail') return reading.passed === true

  const value = reading.numericValue

  if (value === null || !Number.isFinite(value)) return false
  if (control.critical_min !== null && control.critical_min !== undefined && value < Number(control.critical_min))
    return false
  if (control.critical_max !== null && control.critical_max !== undefined && value > Number(control.critical_max))
    return false

  return true
}

export const describeLimits = (control: ControlLimits & { unit?: string | null }) => {
  if (control.measure_type === 'pass_fail') return 'Must pass'

  const unit = control.unit ? ' ' + control.unit : ''
  const min = control.critical_min === null || control.critical_min === undefined ? null : Number(control.critical_min)
  const max = control.critical_max === null || control.critical_max === undefined ? null : Number(control.critical_max)

  if (min !== null && max !== null) return `${min} to ${max}${unit}`
  if (min !== null) return `≥ ${min}${unit}`
  if (max !== null) return `≤ ${max}${unit}`

  return 'No limits set'
}

export type ReadingInput = {
  controlId: string
  numericValue: number | null
  passed: boolean | null
  recordedAt: string | null
  lotId: string | null
  notes: string | null
}

export const cleanReading = (
  raw: Record<string, unknown>,
  measureType: string,
  nowIso: string
): Clean<ReadingInput> => {
  if (!isUuid(raw.controlId)) return { error: 'Pick the control you are monitoring.' }
  if (raw.lotId && !isUuid(raw.lotId)) return { error: 'Pick the lot from the list.' }

  let numericValue: number | null = null
  let passed: boolean | null = null

  if (measureType === 'numeric') {
    const value = toNumber(raw.numericValue)

    if (value === undefined || Number.isNaN(value)) return { error: 'Enter the measured value.' }
    numericValue = value
  } else {
    if (raw.passed !== 'pass' && raw.passed !== 'fail' && typeof raw.passed !== 'boolean')
      return { error: 'Record pass or fail.' }
    passed = raw.passed === true || raw.passed === 'pass'
  }

  let recordedAt: string | null = null

  if (raw.recordedAt) {
    recordedAt = toTimestamp(raw.recordedAt)
    if (!recordedAt) return { error: 'Enter when the reading was taken.' }
    if (new Date(recordedAt).getTime() > new Date(nowIso).getTime() + 5 * 60_000)
      return { error: "A reading can't be in the future." }
    if (new Date(nowIso).getTime() - new Date(recordedAt).getTime() > 7 * 86_400_000)
      return { error: 'Readings older than 7 days must be entered as a late entry by a manager.' }
  }

  return {
    controlId: raw.controlId,
    numericValue,
    passed,
    recordedAt,
    lotId: (raw.lotId as string) || null,
    notes: optional(raw.notes, 1000)
  }
}

export type DueState = 'never' | 'ok' | 'due_soon' | 'overdue'

/** Where a control's monitoring stands: never recorded, ok, due within the grace window, or overdue. */
export const monitoringDue = ({
  frequencyMinutes,
  lastRecordedAt,
  nowIso,
  graceMinutes
}: {
  frequencyMinutes: number
  lastRecordedAt: string | null
  nowIso: string
  graceMinutes: number
}): DueState => {
  if (!lastRecordedAt) return 'never'

  const dueAt = new Date(lastRecordedAt).getTime() + frequencyMinutes * 60_000
  const now = new Date(nowIso).getTime()

  if (now > dueAt + graceMinutes * 60_000) return 'overdue'
  if (now >= dueAt - Math.min(graceMinutes, frequencyMinutes / 2) * 60_000) return 'due_soon'

  return 'ok'
}

/** Monitoring records must be reviewed within N working days of being made (117.165(a)(4)). */
export const recordsReviewDeadline = (recordedAt: string, workingDays: number) =>
  addWorkingDays(recordedAt.slice(0, 10), workingDays)

export const recordsReviewOverdue = (recordedAt: string, workingDays: number, todayIso: string) =>
  recordsReviewDeadline(recordedAt, workingDays) < todayIso

export const frequencyLabel = (minutes: number) => {
  if (minutes % 1440 === 0) return minutes === 1440 ? 'Daily' : `Every ${minutes / 1440} days`
  if (minutes % 60 === 0) return minutes === 60 ? 'Hourly' : `Every ${minutes / 60} hours`

  return `Every ${minutes} minutes`
}

// ---------------------------------------------------------------------------
// Deviations (corrective actions under 117.150)
// ---------------------------------------------------------------------------

export type DeviationInput = {
  controlId: string | null
  planId: string
  description: string
  immediateAction: string | null
  lotIds: string[]
  detectedAt: string | null
}

export const cleanDeviationInput = (raw: Record<string, unknown>): Clean<DeviationInput> => {
  if (!isUuid(raw.planId)) return { error: 'Pick the food safety plan.' }
  if (raw.controlId && !isUuid(raw.controlId)) return { error: 'Pick the control from the list.' }

  const description = text(raw.description)

  if (!description) return { error: 'Describe what went wrong.' }

  const lotIds = uuidList(raw.lotIds)

  if (!lotIds.every(isUuid)) return { error: 'Pick lots from the list.' }

  const detectedAt = raw.detectedAt ? toTimestamp(raw.detectedAt) : null

  if (raw.detectedAt && !detectedAt) return { error: 'Enter when it was found.' }

  return {
    planId: raw.planId,
    controlId: (raw.controlId as string) || null,
    description: description.slice(0, 3000),
    immediateAction: optional(raw.immediateAction, 3000),
    lotIds,
    detectedAt
  }
}

export type DeviationCloseout = {
  rootCause: string
  correctiveAction: string
  preventRecurrence: string
  disposition: string
  reanalysisNeeded: boolean
}

/** 117.150(b): identify and correct the problem, evaluate and dispose of affected food, prevent recurrence. */
export const cleanDeviationCloseout = (raw: Record<string, unknown>, hasLots: boolean): Clean<DeviationCloseout> => {
  const rootCause = text(raw.rootCause)
  const correctiveAction = text(raw.correctiveAction)
  const preventRecurrence = text(raw.preventRecurrence)
  const disposition = text(raw.disposition)

  if (!rootCause) return { error: 'Record the root cause.' }
  if (!correctiveAction) return { error: 'Record what was done to correct the problem.' }
  if (!preventRecurrence) return { error: 'Record what was done to prevent it happening again.' }
  if (!isIn(DISPOSITIONS)(disposition) || disposition === 'pending' || disposition === 'hold')
    return { error: 'Record the final disposition of the affected food.' }
  if (hasLots && disposition === 'not_applicable') return { error: 'Lots are affected: record what happened to them.' }

  return {
    rootCause: rootCause.slice(0, 3000),
    correctiveAction: correctiveAction.slice(0, 3000),
    preventRecurrence: preventRecurrence.slice(0, 3000),
    disposition,
    reanalysisNeeded: truthy(raw.reanalysisNeeded)
  }
}

/** The lot status that follows a final disposition. */
export const lotStatusForDisposition = (disposition: string) => {
  if (disposition === 'released_after_evaluation' || disposition === 'reworked') return 'released'
  if (disposition === 'destroyed') return 'destroyed'
  if (disposition === 'diverted') return 'rejected'

  return null
}

export const deviationSeverity = (controlType: string | null) =>
  controlType === 'ccp' ? 'high' : controlType === 'allergen' ? 'high' : 'moderate'

// ---------------------------------------------------------------------------
// Verification
// ---------------------------------------------------------------------------

export type VerificationInput = {
  planId: string
  controlId: string | null
  verificationType: string
  performedOn: string
  acceptable: boolean
  findings: string | null
}

export const cleanVerificationInput = (raw: Record<string, unknown>, todayIso: string): Clean<VerificationInput> => {
  if (!isUuid(raw.planId)) return { error: 'Pick the plan.' }
  if (raw.controlId && !isUuid(raw.controlId)) return { error: 'Pick the control from the list.' }
  if (!isIn(VERIFICATION_TYPES)(raw.verificationType)) return { error: 'Pick the type of verification.' }
  if (!isDate(raw.performedOn)) return { error: 'Enter the date it was done.' }
  if (raw.performedOn > todayIso) return { error: "It can't be in the future." }
  if (raw.result !== 'acceptable' && raw.result !== 'unacceptable')
    return { error: 'Record whether the result was acceptable.' }

  const findings = optional(raw.findings, 3000)

  if (raw.result === 'unacceptable' && !findings) return { error: 'Describe what was found.' }

  return {
    planId: raw.planId,
    controlId: (raw.controlId as string) || null,
    verificationType: raw.verificationType,
    performedOn: raw.performedOn,
    acceptable: raw.result === 'acceptable',
    findings
  }
}

// ---------------------------------------------------------------------------
// Lots, genealogy, shipments, trace
// ---------------------------------------------------------------------------

export type LotInput = {
  lotNumber: string
  lotType: string
  locationId: string
  productId: string | null
  materialName: string | null
  supplierId: string | null
  supplierLotNumber: string | null
  quantity: number
  unit: string
  producedOn: string
  expiresOn: string | null
  notes: string | null
}

export const normalizeLotNumber = (value: unknown) => line(value).toUpperCase().replace(/\s+/g, '-')

export const cleanLotInput = (raw: Record<string, unknown>, todayIso: string): Clean<LotInput> => {
  const lotNumber = normalizeLotNumber(raw.lotNumber)

  if (!lotNumber || lotNumber.length > 60 || !/^[A-Z0-9][A-Z0-9._/-]*$/.test(lotNumber))
    return { error: 'Enter a lot number (letters, numbers, - . / _).' }
  if (!isIn(LOT_TYPES)(raw.lotType)) return { error: 'Pick the lot type.' }
  if (!isUuid(raw.locationId)) return { error: 'Pick the location.' }

  const isProduct = raw.lotType === 'finished' || raw.lotType === 'wip'

  if (isProduct && !isUuid(raw.productId)) return { error: 'Pick the product this lot is.' }

  const materialName = optionalLine(raw.materialName, 200)

  if (!isProduct && !materialName) return { error: 'Name the material.' }
  if (raw.supplierId && !isUuid(raw.supplierId)) return { error: 'Pick the supplier from the list.' }
  if (raw.lotType === 'ingredient' && !raw.supplierId)
    return { error: 'Ingredients need their supplier (one-step-back traceability).' }

  const quantity = toNumber(raw.quantity)

  if (quantity === undefined || Number.isNaN(quantity) || quantity <= 0 || quantity > 1e9)
    return { error: 'Enter the quantity.' }

  const unit = line(raw.unit)

  if (!unit || unit.length > 20) return { error: 'Enter the unit (lb, kg, cases...).' }
  if (!isDate(raw.producedOn))
    return {
      error:
        raw.lotType === 'ingredient' || raw.lotType === 'packaging'
          ? 'Enter the date received.'
          : 'Enter the production date.'
    }
  if (raw.producedOn > todayIso) return { error: "The date can't be in the future." }
  if (raw.expiresOn && !isDate(raw.expiresOn)) return { error: 'Enter a valid expiration date.' }
  if (raw.expiresOn && (raw.expiresOn as string) < raw.producedOn)
    return { error: 'It expires before it was made or received.' }

  return {
    lotNumber,
    lotType: raw.lotType,
    locationId: raw.locationId,
    productId: isProduct ? (raw.productId as string) : null,
    materialName: isProduct ? null : materialName,
    supplierId: (raw.supplierId as string) || null,
    supplierLotNumber: optionalLine(raw.supplierLotNumber, 60),
    quantity: Math.round(quantity * 1000) / 1000,
    unit,
    producedOn: raw.producedOn,
    expiresOn: (raw.expiresOn as string) || null,
    notes: optional(raw.notes, 2000)
  }
}

/** A received lot from a supplier that isn't approved goes straight on hold. */
export const initialLotStatus = ({ lotType, supplierStatus }: { lotType: string; supplierStatus: string | null }) =>
  (lotType === 'ingredient' || lotType === 'packaging') && supplierStatus !== null && !supplierUsable(supplierStatus)
    ? 'on_hold'
    : 'pending'

export const lotMove = ({
  from,
  to,
  openDeviations,
  reason
}: {
  from: string
  to: string
  openDeviations: number
  reason: string | null
}): { ok: true } | { error: string } => {
  if (to === 'on_hold') {
    if (from !== 'pending' && from !== 'released')
      return { error: 'Only a pending or released lot can be put on hold.' }
    if (!reason) return { error: 'Give the reason for the hold.' }

    return { ok: true }
  }

  if (to === 'released') {
    if (from !== 'pending' && from !== 'on_hold') return { error: 'Only a pending or held lot can be released.' }
    if (openDeviations > 0)
      return { error: 'This lot is part of an open deviation. Close the deviation (with its disposition) first.' }
    if (from === 'on_hold' && !reason) return { error: 'Record why it is safe to release.' }

    return { ok: true }
  }

  if (to === 'rejected' || to === 'destroyed') {
    if (from === 'destroyed' || from === 'rejected') return { error: 'That lot is already out of use.' }
    if (!reason) return { error: 'Give the reason.' }

    return { ok: true }
  }

  return { error: 'Pick a status.' }
}

export type LinkInput = { inputLotId: string; quantity: number | null }

export const cleanLinkInput = (raw: Record<string, unknown>): Clean<LinkInput> => {
  if (!isUuid(raw.inputLotId)) return { error: 'Pick the input lot.' }

  const quantity = toNumber(raw.quantity)

  if (Number.isNaN(quantity) || (quantity !== undefined && (quantity <= 0 || quantity > 1e9)))
    return { error: 'Enter the quantity used, or leave it blank.' }

  return { inputLotId: raw.inputLotId, quantity: quantity ?? null }
}

/** Only released material may go into production. */
export const inputUsable = (status: string) => status === 'released'

type Edge = { input_lot_id: string; output_lot_id: string }

/** Whether linking input → output would make output an ingredient of itself. */
export const createsCycle = (edges: Edge[], inputLotId: string, outputLotId: string) => {
  if (inputLotId === outputLotId) return true

  // Walk forward from the output: if we reach the input, the new edge closes a loop.
  const forward = new Map<string, string[]>()

  for (const edge of edges)
    forward.set(edge.input_lot_id, [...(forward.get(edge.input_lot_id) || []), edge.output_lot_id])

  const seen = new Set<string>()
  const queue = [outputLotId]

  while (queue.length) {
    const current = queue.shift() as string

    if (current === inputLotId) return true
    if (seen.has(current)) continue
    seen.add(current)
    queue.push(...(forward.get(current) || []))
  }

  return false
}

export type TraceResult = { lotIds: string[]; depthById: Record<string, number>; edges: Edge[] }

/**
 * Lots reachable from a start lot. 'forward' = where it went (outputs made from it — one step forward to
 * customers comes from shipments); 'backward' = what went into it; 'both' = the union.
 */
export const traceLots = ({
  startLotId,
  edges,
  direction,
  maxDepth = 25
}: {
  startLotId: string
  edges: Edge[]
  direction: 'forward' | 'backward' | 'both'
  maxDepth?: number
}): TraceResult => {
  const forward = new Map<string, string[]>()
  const backward = new Map<string, string[]>()

  for (const edge of edges) {
    forward.set(edge.input_lot_id, [...(forward.get(edge.input_lot_id) || []), edge.output_lot_id])
    backward.set(edge.output_lot_id, [...(backward.get(edge.output_lot_id) || []), edge.input_lot_id])
  }

  const depthById: Record<string, number> = { [startLotId]: 0 }

  const walk = (next: Map<string, string[]>, sign: number) => {
    const queue: [string, number][] = [[startLotId, 0]]
    const seen = new Set<string>([startLotId])

    while (queue.length) {
      const [current, depth] = queue.shift() as [string, number]

      if (depth >= maxDepth) continue

      for (const neighbor of next.get(current) || []) {
        if (seen.has(neighbor)) continue
        seen.add(neighbor)
        if (!(neighbor in depthById)) depthById[neighbor] = sign * (depth + 1)
        queue.push([neighbor, depth + 1])
      }
    }
  }

  if (direction !== 'backward') walk(forward, 1)
  if (direction !== 'forward') walk(backward, -1)

  const ids = new Set(Object.keys(depthById))

  return {
    lotIds: [...ids],
    depthById,
    edges: edges.filter(edge => ids.has(edge.input_lot_id) && ids.has(edge.output_lot_id))
  }
}

export type ShipmentInput = {
  customerName: string
  shippedOn: string
  quantity: number
  unit: string
  reference: string | null
  destination: string | null
}

export const cleanShipmentInput = (raw: Record<string, unknown>, todayIso: string): Clean<ShipmentInput> => {
  const customerName = line(raw.customerName)

  if (!customerName || customerName.length > 200) return { error: 'Enter the customer.' }
  if (!isDate(raw.shippedOn)) return { error: 'Enter the ship date.' }
  if (raw.shippedOn > todayIso) return { error: "The ship date can't be in the future." }

  const quantity = toNumber(raw.quantity)

  if (quantity === undefined || Number.isNaN(quantity) || quantity <= 0 || quantity > 1e9)
    return { error: 'Enter the quantity shipped.' }

  const unit = line(raw.unit)

  if (!unit || unit.length > 20) return { error: 'Enter the unit.' }

  return {
    customerName,
    shippedOn: raw.shippedOn,
    quantity: Math.round(quantity * 1000) / 1000,
    unit,
    reference: optionalLine(raw.reference, 80),
    destination: optionalLine(raw.destination, 300)
  }
}

/** Only released finished or WIP product can ship. */
export const shippable = (lot: { status: string; lot_type: string }) =>
  lot.status === 'released' && (lot.lot_type === 'finished' || lot.lot_type === 'wip')

/** The recall picture from a trace: affected lots, customers and quantities, and how long the trace took. */
export const recallSummary = ({
  lots,
  shipments,
  startedAt,
  completedAt,
  targetMinutes
}: {
  lots: { id: string; status: string; quantity: number | string; unit: string }[]
  shipments: { lot_id: string; customer_name: string; quantity: number | string; unit: string }[]
  startedAt: string
  completedAt: string
  targetMinutes: number
}) => {
  const lotIds = new Set(lots.map(lot => lot.id))
  const affected = shipments.filter(shipment => lotIds.has(shipment.lot_id))
  const customers = new Map<string, { customer: string; shipments: number; quantities: Record<string, number> }>()

  for (const shipment of affected) {
    const key = shipment.customer_name.toLowerCase()
    const entry = customers.get(key) || { customer: shipment.customer_name, shipments: 0, quantities: {} }

    entry.shipments += 1
    entry.quantities[shipment.unit] =
      Math.round(((entry.quantities[shipment.unit] || 0) + Number(shipment.quantity)) * 1000) / 1000
    customers.set(key, entry)
  }

  const minutes = Math.max(0, Math.round((new Date(completedAt).getTime() - new Date(startedAt).getTime()) / 60_000))

  return {
    lotCount: lots.length,
    lotsInPlant: lots.filter(lot => lot.status !== 'destroyed').length,
    shipmentCount: affected.length,
    customers: [...customers.values()].sort((a, b) => a.customer.localeCompare(b.customer)),
    minutes,
    withinTarget: minutes <= targetMinutes
  }
}

// ---------------------------------------------------------------------------
// Prerequisite programs: schedules, completions, environmental monitoring
// ---------------------------------------------------------------------------

export type ProgramInput = {
  programType: string
  name: string
  locationId: string
  description: string | null
  ownerUserId: string | null
}

export const cleanProgramInput = (raw: Record<string, unknown>): Clean<ProgramInput> => {
  const name = line(raw.name)

  if (!isIn(PROGRAM_TYPES)(raw.programType)) return { error: 'Pick the program type.' }
  if (!name || name.length > 200) return { error: 'Name the program (up to 200 characters).' }
  if (!isUuid(raw.locationId)) return { error: 'Pick the location.' }
  if (raw.ownerUserId && !isUuid(raw.ownerUserId)) return { error: 'Pick the owner from the list.' }

  return {
    programType: raw.programType,
    name,
    locationId: raw.locationId,
    description: optional(raw.description, 3000),
    ownerUserId: (raw.ownerUserId as string) || null
  }
}

export type ScheduleTaskInput = {
  name: string
  area: string | null
  procedure: string | null
  frequencyDays: number
  firstDueOn: string
  assetId: string | null
  lotoProcedureId: string | null
  requiresVerification: boolean
}

export const cleanScheduleTaskInput = (raw: Record<string, unknown>): Clean<ScheduleTaskInput> => {
  const name = line(raw.name)
  const frequencyDays = intIn(raw.frequencyDays, 1, 366)

  if (!name || name.length > 200) return { error: 'Name the task (up to 200 characters).' }
  if (frequencyDays === null) return { error: 'Frequency must be 1 to 366 days.' }
  if (!isDate(raw.firstDueOn)) return { error: 'Enter when it is next due.' }
  if (raw.assetId && !isUuid(raw.assetId)) return { error: 'Pick the equipment from the list.' }
  if (raw.lotoProcedureId && !isUuid(raw.lotoProcedureId)) return { error: 'Pick the LOTO procedure from the list.' }

  return {
    name,
    area: optionalLine(raw.area, 200),
    procedure: optional(raw.procedure, 5000),
    frequencyDays,
    firstDueOn: raw.firstDueOn,
    assetId: (raw.assetId as string) || null,
    lotoProcedureId: (raw.lotoProcedureId as string) || null,
    requiresVerification: truthy(raw.requiresVerification)
  }
}

export const taskDueState = (nextDueOn: string, todayIso: string, warningDays: number) => {
  if (nextDueOn < todayIso) return 'overdue' as const
  if (nextDueOn <= addDays(todayIso, Math.min(warningDays, 3))) return 'due_soon' as const

  return 'scheduled' as const
}

/** A completed task is next due a full interval after it was done; a failed one stays due. */
export const nextDueAfter = ({
  completedOn,
  frequencyDays,
  passed,
  currentDue
}: {
  completedOn: string
  frequencyDays: number
  passed: boolean
  currentDue: string
}) => (passed ? addDays(completedOn, frequencyDays) : currentDue)

export type CompletionInput = { completedOn: string; passed: boolean; notes: string | null; preOpCheck: boolean }

export const cleanCompletionInput = (raw: Record<string, unknown>, todayIso: string): Clean<CompletionInput> => {
  const completedOn = raw.completedOn ? raw.completedOn : todayIso

  if (!isDate(completedOn)) return { error: 'Enter the date it was done.' }
  if (completedOn > todayIso) return { error: "It can't be in the future." }
  if (raw.result !== 'pass' && raw.result !== 'fail') return { error: 'Record whether it passed.' }

  const notes = optional(raw.notes, 2000)

  if (raw.result === 'fail' && !notes) return { error: 'Describe what failed.' }

  return { completedOn, passed: raw.result === 'pass', notes, preOpCheck: truthy(raw.preOpCheck) }
}

export type EmpSiteInput = {
  siteCode: string
  zone: number
  description: string
  tests: string[]
  frequencyDays: number
  firstDueOn: string
  atpLimit: number | null
}

export const cleanEmpSiteInput = (raw: Record<string, unknown>): Clean<EmpSiteInput> => {
  const siteCode = line(raw.siteCode).toUpperCase()
  const zone = intIn(raw.zone, 1, 4)
  const description = line(raw.description)
  const tests = [...new Set((Array.isArray(raw.tests) ? raw.tests : raw.tests ? [raw.tests] : []).map(String))]
  const frequencyDays = intIn(raw.frequencyDays, 1, 366)

  if (!siteCode || siteCode.length > 30) return { error: 'Give the site a code, like Z1-04.' }
  if (zone === null) return { error: 'Pick the zone (1 to 4).' }
  if (!description || description.length > 300) return { error: 'Describe where the site is.' }
  if (!tests.length || !tests.every(isIn(EMP_TESTS))) return { error: 'Pick at least one test.' }
  if (frequencyDays === null) return { error: 'Frequency must be 1 to 366 days.' }
  if (!isDate(raw.firstDueOn)) return { error: 'Enter when it is next due.' }

  const atp = toNumber(raw.atpLimit)

  if (Number.isNaN(atp) || (atp !== undefined && (atp <= 0 || atp > 1e6)))
    return { error: 'The ATP limit must be a positive number of RLU.' }
  if (tests.includes('atp') && atp === undefined) return { error: 'ATP sites need the RLU pass limit.' }

  return {
    siteCode,
    zone,
    description,
    tests: keysOf(EMP_TESTS).filter(key => tests.includes(key)),
    frequencyDays,
    firstDueOn: raw.firstDueOn,
    atpLimit: atp ?? null
  }
}

export type SampleInput = { test: string; sampledAt: string | null; labReference: string | null }

export const cleanSampleInput = (raw: Record<string, unknown>, siteTests: string[]): Clean<SampleInput> => {
  if (!siteTests.includes(String(raw.test))) return { error: 'Pick one of the tests set up for this site.' }

  const sampledAt = raw.sampledAt ? toTimestamp(raw.sampledAt) : null

  if (raw.sampledAt && !sampledAt) return { error: 'Enter when the swab was taken.' }

  return { test: String(raw.test), sampledAt, labReference: optionalLine(raw.labReference, 80) }
}

/** The result of a sample: ATP is judged against the site's RLU limit; others are recorded as negative/positive. */
export const sampleResult = ({
  test,
  value,
  result,
  atpLimit
}: {
  test: string
  value: unknown
  result: unknown
  atpLimit: number | string | null
}): Clean<{ result: 'negative' | 'positive'; value: number | null }> => {
  if (test === 'atp' || test === 'apc') {
    const number = toNumber(value)

    if (number === undefined || Number.isNaN(number) || number < 0)
      return { error: test === 'atp' ? 'Enter the RLU reading.' : 'Enter the count.' }
    if (test === 'atp') return { result: number <= Number(atpLimit) ? 'negative' : 'positive', value: number }
    if (result !== 'negative' && result !== 'positive') return { error: 'Record whether the count passed.' }

    return { result, value: number }
  }

  if (result !== 'negative' && result !== 'positive') return { error: 'Record negative or positive.' }

  return { result, value: null }
}

/** What a positive needs. Zone 1 pathogen positives put product contact in question: hold and CAPA. */
export const empFollowUp = ({ zone, test, result }: { zone: number; test: string; result: string }) => {
  if (result !== 'positive')
    return { needsCapa: false, severity: null as string | null, holdProduct: false, guidance: null as string | null }

  const pathogen = test === 'listeria_monocytogenes' || test === 'salmonella'

  if (zone === 1) {
    return {
      needsCapa: true,
      severity: pathogen ? 'critical' : 'high',
      holdProduct: pathogen || test === 'listeria_spp',
      guidance:
        'Zone 1 positive: hold product made on the line since the last negative, clean and sanitize, and swab three consecutive negatives before release.'
    }
  }

  return {
    needsCapa: true,
    severity: pathogen || zone === 2 ? 'high' : 'moderate',
    holdProduct: false,
    guidance: 'Clean and sanitize the site, swab it and the surrounding (vector) sites, and investigate the source.'
  }
}

// ---------------------------------------------------------------------------
// Management of change
// ---------------------------------------------------------------------------

export type ChangeInput = {
  title: string
  changeType: string
  locationId: string
  planId: string | null
  description: string
  reason: string
  riskAssessment: string | null
  impact: string
  requiresPlanRevision: boolean
  temporary: boolean
  expiresOn: string | null
  targetDate: string | null
}

export const cleanChangeInput = (raw: Record<string, unknown>, todayIso: string): Clean<ChangeInput> => {
  const title = line(raw.title)

  if (!title || title.length > 200) return { error: 'Give the change a title (up to 200 characters).' }
  if (!isIn(CHANGE_TYPES)(raw.changeType)) return { error: 'Pick the type of change.' }
  if (!isUuid(raw.locationId)) return { error: 'Pick the location.' }
  if (raw.planId && !isUuid(raw.planId)) return { error: 'Pick the affected plan from the list.' }

  const description = text(raw.description)
  const reason = text(raw.reason)

  if (!description) return { error: 'Describe the change.' }
  if (!reason) return { error: 'Give the reason for the change.' }
  if (!isIn(IMPACT_LEVELS)(raw.impact)) return { error: 'Rate the food safety impact.' }

  const requiresPlanRevision = truthy(raw.requiresPlanRevision)

  if (requiresPlanRevision && !raw.planId) return { error: 'Pick the plan that must be revised.' }
  if (raw.impact === 'high' && !text(raw.riskAssessment))
    return { error: 'A high-impact change needs its hazard / risk assessment.' }

  const temporary = truthy(raw.temporary)

  if (temporary && !isDate(raw.expiresOn)) return { error: 'A temporary change needs the date it ends.' }
  if (temporary && (raw.expiresOn as string) <= todayIso) return { error: 'The end date must be after today.' }
  if (raw.targetDate && !isDate(raw.targetDate)) return { error: 'Enter a valid target date.' }

  return {
    title,
    changeType: raw.changeType,
    locationId: raw.locationId,
    planId: (raw.planId as string) || null,
    description: description.slice(0, 5000),
    reason: reason.slice(0, 3000),
    riskAssessment: optional(raw.riskAssessment, 5000),
    impact: raw.impact,
    requiresPlanRevision,
    temporary,
    expiresOn: temporary ? (raw.expiresOn as string) : null,
    targetDate: (raw.targetDate as string) || null
  }
}

const CHANGE_MOVES: Record<string, string[]> = {
  draft: ['submitted', 'canceled'],
  submitted: ['approved', 'rejected', 'draft', 'canceled'],
  approved: ['implemented', 'canceled'],
  rejected: [],
  implemented: ['verified'],
  verified: [],
  canceled: []
}

export const changeMoveAllowed = (from: string, to: string) => (CHANGE_MOVES[from] || []).includes(to)

/**
 * The checks on a change's next step. Deciding needs someone other than the requester; implementing a change
 * that revises the plan needs the revision approved; verifying needs notes.
 */
export const changeStep = ({
  from,
  to,
  actorId,
  requestedBy,
  reason,
  requiresPlanRevision,
  revisionStatus
}: {
  from: string
  to: string
  actorId: string
  requestedBy: string | null
  reason: string | null
  requiresPlanRevision: boolean
  revisionStatus: string | null
}): { ok: true } | { error: string } => {
  if (!changeMoveAllowed(from, to))
    return {
      error: `A ${changeStatusLabel(from).toLowerCase()} change can't be moved to ${changeStatusLabel(to).toLowerCase()}.`
    }
  if ((to === 'approved' || to === 'rejected') && requestedBy === actorId)
    return { error: 'Someone other than the requester must approve or reject it.' }
  if ((to === 'rejected' || to === 'canceled' || (to === 'draft' && from === 'submitted')) && !reason)
    return { error: 'Give a reason.' }
  if (to === 'implemented' && requiresPlanRevision && revisionStatus !== 'approved')
    return { error: 'The revised food safety plan must be approved before the change is implemented.' }
  if (to === 'verified' && !reason) return { error: 'Record how the change was verified as effective.' }

  return { ok: true }
}
