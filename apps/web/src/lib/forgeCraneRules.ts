/**
 * Port slice 20: rules for cranes, rigging, crew qualifications and lift plans. Pure functions, shared by pages, actions
 * and tests. The database enforces the same rules in its workflow functions
 * (supabase/migrations/20261125100000_s20_cranes_rigging.sql, forge_lift_plan_evaluate in particular); these give the
 * page the same answer before it asks.
 */

export const isUuid = (value: unknown): value is string => typeof value === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value)

// ---------------------------------------------------------------------------
// Dates and formatting
// ---------------------------------------------------------------------------

/** Date-only arithmetic in UTC, clamped to the month end like Postgres. */
export const addMonths = (isoDate: string, months: number) => {
  const [y, m, d] = isoDate.slice(0, 10).split('-').map(Number)
  const target = new Date(Date.UTC(y, m - 1 + months, 1))
  const lastDay = new Date(Date.UTC(target.getUTCFullYear(), target.getUTCMonth() + 1, 0)).getUTCDate()

  target.setUTCDate(Math.min(d, lastDay))

  return target.toISOString().slice(0, 10)
}

const utcDay = (isoDate: string) => {
  const [y, m, d] = isoDate.slice(0, 10).split('-').map(Number)

  return Date.UTC(y, m - 1, d)
}

/** Whole days from one date to another (negative when `toIso` is earlier). */
export const daysBetween = (fromIso: string, toIso: string) => Math.round((utcDay(toIso) - utcDay(fromIso)) / 86400000)

export const formatDate = (iso: string | null | undefined) => {
  if (!iso) return ''
  const [y, m, d] = iso.slice(0, 10).split('-').map(Number)

  return new Date(Date.UTC(y, m - 1, d)).toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric', timeZone: 'UTC' })
}

/** Today's date (YYYY-MM-DD) in a time zone. */
export const todayIn = (timeZone: string, now = new Date()) =>
  new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(now)

export const formatLb = (value: number | string | null | undefined) => {
  if (value === null || value === undefined || value === '') return ''
  const number = Number(value)

  return Number.isFinite(number) ? `${number.toLocaleString('en-US', { maximumFractionDigits: 1 })} lb` : ''
}

const num = (value: unknown): number | null => {
  if (value === null || value === undefined || value === '') return null
  const number = Number(value)

  return Number.isFinite(number) ? number : null
}

export const DEFECT_STATUS_LABELS: Record<string, string> = { open: 'Open', repaired: 'Repaired', not_a_defect: 'Not a defect' }

// ---------------------------------------------------------------------------
// Cranes
// ---------------------------------------------------------------------------

export const CRANE_TYPES: Record<string, string> = {
  overhead_bridge: 'Overhead bridge crane',
  gantry: 'Gantry crane',
  semi_gantry: 'Semi-gantry crane',
  jib: 'Jib crane',
  monorail: 'Monorail',
  hoist: 'Hoist',
  truck_mounted: 'Truck-mounted crane',
  all_terrain: 'All-terrain crane',
  rough_terrain: 'Rough-terrain crane',
  crawler: 'Crawler crane',
  carry_deck: 'Carry deck crane',
  boom_truck: 'Boom truck',
  articulating: 'Articulating (knuckle boom) crane',
  tower: 'Tower crane',
  other: 'Other crane'
}

export const isCraneType = (value: unknown): value is string => typeof value === 'string' && value in CRANE_TYPES

export type CraneGroup = 'overhead' | 'mobile' | 'tower' | 'other'

/** Mirrors forge_crane_group. */
export const craneGroup = (type: string): CraneGroup => {
  if (['overhead_bridge', 'gantry', 'semi_gantry', 'jib', 'monorail', 'hoist'].includes(type)) return 'overhead'
  if (['truck_mounted', 'all_terrain', 'rough_terrain', 'crawler', 'carry_deck', 'boom_truck', 'articulating'].includes(type)) return 'mobile'
  if (type === 'tower') return 'tower'

  return 'other'
}

export const CRANE_GROUP_LABELS: Record<CraneGroup, string> = {
  overhead: 'Overhead, gantry, jib and monorail (OSHA 1910.179)',
  mobile: 'Mobile and crawler (OSHA 1910.180 / 1926 Subpart CC)',
  tower: 'Tower (OSHA 1926 Subpart CC)',
  other: 'Other'
}

export const CONTROL_TYPES: Record<string, string> = { cab: 'Cab', pendant: 'Pendant', radio_remote: 'Radio remote', other: 'Other' }

export type CraneInput = {
  name?: string
  location_id?: string
  crane_type?: string
  rated_capacity_lb?: string | number | null
  span_ft?: string | number | null
  max_radius_ft?: string | number | null
  boom_length_ft?: string | number | null
  lift_height_ft?: string | number | null
  control_type?: string | null
  load_tested_on?: string | null
  periodic_inspected_on?: string | null
}

/** Problems with a crane form (empty when it can be saved). */
export const craneProblems = (input: CraneInput, { newAsset = true, today = new Date().toISOString().slice(0, 10) } = {}): string[] => {
  const problems: string[] = []

  if (newAsset) {
    if (!String(input.name || '').trim()) problems.push('Give the crane a name or unit number.')
    if (!isUuid(input.location_id)) problems.push("Choose the crane's location.")
  }

  if (!isCraneType(input.crane_type)) problems.push('Choose the type of crane.')
  const capacity = num(input.rated_capacity_lb)

  if (capacity === null) problems.push('Enter the rated capacity.')
  else if (!Number.isInteger(capacity) || capacity < 50 || capacity > 4_000_000) problems.push('Rated capacity must be between 50 and 4,000,000 lb.')

  for (const [key, label, max] of [
    ['span_ft', 'Span', 1000],
    ['max_radius_ft', 'Maximum radius', 1000],
    ['boom_length_ft', 'Boom length', 1500],
    ['lift_height_ft', 'Lift height', 2000]
  ] as const) {
    const value = num(input[key])

    if (input[key] !== undefined && input[key] !== null && input[key] !== '' && (value === null || value < 1 || value > max)) problems.push(`${label} must be between 1 and ${max.toLocaleString('en-US')} ft.`)
  }

  if (input.control_type && !(input.control_type in CONTROL_TYPES)) problems.push('Choose how the crane is controlled.')
  if ((input.load_tested_on && input.load_tested_on > today) || (input.periodic_inspected_on && input.periodic_inspected_on > today))
    problems.push("Inspection and load test dates can't be in the future.")

  return problems
}

export const craneSummary = (crane: { crane_type: string; rated_capacity_lb?: number | null }) =>
  [CRANE_TYPES[crane.crane_type] || crane.crane_type, crane.rated_capacity_lb ? formatLb(crane.rated_capacity_lb) : null].filter(Boolean).join(' · ')

export type DueStanding = 'current' | 'due_soon' | 'overdue' | 'none'

export const DUE_LABELS: Record<DueStanding, string> = { current: 'Current', due_soon: 'Due soon', overdue: 'Overdue', none: 'No inspection on record' }

export const dueTone = (standing: DueStanding): 'default' | 'secondary' | 'destructive' | 'outline' =>
  standing === 'current' ? 'default' : standing === 'due_soon' ? 'secondary' : 'destructive'

/** When the next periodic inspection is due, and where that leaves the crane or rigging item today. */
export const inspectionDue = (lastOn: string | null | undefined, months: number, today: string, noticeDays = 30) => {
  if (!lastOn) return { dueOn: null as string | null, standing: 'none' as DueStanding }
  const dueOn = addMonths(lastOn, months)

  if (dueOn < today) return { dueOn, standing: 'overdue' as DueStanding }
  if (daysBetween(today, dueOn) <= noticeDays) return { dueOn, standing: 'due_soon' as DueStanding }

  return { dueOn, standing: 'current' as DueStanding }
}

// ---------------------------------------------------------------------------
// Inspection checklists
// ---------------------------------------------------------------------------

export type InspectionKind = 'frequent' | 'periodic'

export const INSPECTION_KIND_LABELS: Record<InspectionKind, string> = {
  frequent: 'Shift (frequent) inspection',
  periodic: 'Periodic (annual) inspection'
}

export type InspectionItem = {
  id: string
  organization_id: string | null
  kind: InspectionKind
  label: string
  crane_groups: string[] | null
  critical: boolean
  allow_na: boolean
  sort_order: number
  archived_at?: string | null
}

export type AnswerValue = 'ok' | 'defect' | 'na'

export type InspectionAnswer = { item_id: string; answer: AnswerValue | null | ''; note?: string | null }

/** Items of a kind that apply to a crane of this type, in checklist order. */
export const applicableItems = (items: InspectionItem[], kind: InspectionKind, craneType: string) => {
  const group = craneGroup(craneType)

  return items
    .filter(item => !item.archived_at && item.kind === kind && (!item.crane_groups || item.crane_groups.length === 0 || item.crane_groups.includes(group)))
    .sort((a, b) => a.sort_order - b.sort_order || a.label.localeCompare(b.label))
}

/** The first problem with a set of answers, as the database would report it (null when it can be submitted). */
export const answersProblem = (items: InspectionItem[], answers: InspectionAnswer[]): string | null => {
  for (const item of items) {
    const matches = answers.filter(answer => answer.item_id === item.id)

    if (matches.length === 0 || !matches[0].answer) return `Answer every item: "${item.label}" is missing.`
    if (matches.length > 1) return `"${item.label}" is answered more than once.`
    const { answer, note } = matches[0]

    if (!['ok', 'defect', 'na'].includes(answer as string)) return `Answer "${item.label}" OK, defect or N/A.`
    if (answer === 'na' && !item.allow_na) return `"${item.label}" can't be marked N/A.`
    if (answer === 'defect' && !String(note || '').trim()) return `Describe the defect for "${item.label}".`
    if (note && note.trim().length > 1000) return `The note for "${item.label}" is too long.`
  }

  if (answers.some(answer => !items.some(item => item.id === answer.item_id))) return 'The checklist changed. Reload the page and answer it again.'

  return null
}

/** What a set of answers will do: pass / fail, and whether the crane goes out of service. */
export const inspectionOutcome = (items: InspectionItem[], answers: InspectionAnswer[], criticalOutOfService = true) => {
  const defects = answers.filter(answer => answer.answer === 'defect')
  const critical = defects.filter(answer => items.find(item => item.id === answer.item_id)?.critical)

  return {
    result: defects.length ? ('fail' as const) : ('pass' as const),
    defects: defects.length,
    criticalDefects: critical.length,
    outOfService: critical.length > 0 && criticalOutOfService
  }
}

/** Whether a crane has a shift inspection today, in the company's time zone. */
export const inspectedToday = (lastInspectedAt: string | null | undefined, timeZone: string, now = new Date()) =>
  Boolean(lastInspectedAt) && todayIn(timeZone, new Date(lastInspectedAt as string)) === todayIn(timeZone, now)

// ---------------------------------------------------------------------------
// Rigging gear
// ---------------------------------------------------------------------------

export type RiggingCategory = 'sling' | 'hardware' | 'below_hook'

export const RIGGING_CATEGORY_LABELS: Record<RiggingCategory, string> = {
  sling: 'Sling',
  hardware: 'Rigging hardware',
  below_hook: 'Below-the-hook device'
}

export const RIGGING_TYPES: Record<string, { label: string; category: RiggingCategory }> = {
  wire_rope_sling: { label: 'Wire rope sling', category: 'sling' },
  chain_sling: { label: 'Alloy chain sling', category: 'sling' },
  web_sling: { label: 'Synthetic web sling', category: 'sling' },
  round_sling: { label: 'Synthetic round sling', category: 'sling' },
  mesh_sling: { label: 'Metal mesh sling', category: 'sling' },
  shackle: { label: 'Shackle', category: 'hardware' },
  hook: { label: 'Hook', category: 'hardware' },
  eye_bolt: { label: 'Eye bolt', category: 'hardware' },
  hoist_ring: { label: 'Swivel hoist ring', category: 'hardware' },
  master_link: { label: 'Master link', category: 'hardware' },
  turnbuckle: { label: 'Turnbuckle', category: 'hardware' },
  wire_rope_clip: { label: 'Wire rope clip', category: 'hardware' },
  swivel: { label: 'Swivel', category: 'hardware' },
  hardware_other: { label: 'Other hardware', category: 'hardware' },
  spreader_beam: { label: 'Spreader beam', category: 'below_hook' },
  lifting_beam: { label: 'Lifting beam', category: 'below_hook' },
  plate_clamp: { label: 'Plate clamp', category: 'below_hook' },
  vacuum_lifter: { label: 'Vacuum lifter', category: 'below_hook' },
  magnet: { label: 'Lifting magnet', category: 'below_hook' },
  below_hook_other: { label: 'Other below-the-hook device', category: 'below_hook' }
}

/** Mirrors forge_rigging_category. */
export const riggingCategory = (itemType: string): RiggingCategory => RIGGING_TYPES[itemType]?.category || 'hardware'

export const RIGGING_STATUS_LABELS: Record<string, string> = { in_service: 'In service', removed: 'Removed from service', destroyed: 'Destroyed' }

const COMMON_CRITERIA: Record<string, string> = {
  tag_missing: 'Identification tag missing or illegible',
  heat_damage: 'Heat damage',
  chemical_damage: 'Chemical or corrosion damage',
  other: 'Other damage (see notes)'
}

/** ASME B30.9 / B30.26 / B30.20 removal criteria, by item type. */
export const REMOVAL_CRITERIA: Record<string, Record<string, string>> = {
  wire_rope_sling: {
    broken_wires: 'Broken wires beyond the limit (10 in one lay or 5 in one strand)',
    wear: 'Wear or scraping of a third of the outside wire diameter',
    kinking: 'Kinking, crushing, birdcaging or other distortion',
    core_protrusion: 'Core protruding between the strands',
    end_fitting: 'End fittings cracked, deformed, worn or slipping'
  },
  chain_sling: {
    stretch: 'Stretched links beyond the manufacturer limit',
    cracks: 'Cracks in any link or fitting',
    nicks_gouges: 'Nicks, gouges or excessive wear',
    bent_links: 'Bent, twisted or distorted links',
    hook_throat: 'Hook throat opened or twisted beyond limit'
  },
  web_sling: {
    cuts: 'Cuts, tears, punctures or snags',
    red_core: 'Red warning yarns showing',
    melting: 'Melting, charring or weld spatter',
    knots: 'Knots in any part of the sling',
    broken_stitching: 'Broken or worn stitching',
    fitting_damage: 'Fittings pitted, cracked or distorted'
  },
  round_sling: {
    cuts: 'Cuts, tears, punctures or snags in the cover',
    core_exposed: 'Core yarns exposed',
    melting: 'Melting, charring or weld spatter',
    knots: 'Knots in any part of the sling',
    fitting_damage: 'Fittings pitted, cracked or distorted'
  },
  mesh_sling: {
    broken_wires: 'Broken weld or brazed joint, or a broken wire',
    distortion: 'Distortion of the mesh or handles',
    wear: 'Wear of a quarter of the wire diameter',
    fitting_damage: 'Fittings cracked or distorted'
  },
  hardware: {
    deformation: 'Bent, twisted or distorted',
    cracks: 'Cracks, nicks or gouges',
    wear: 'Wear over 10% of the original dimension',
    pin_damage: 'Pin or bolt missing, bent or not the right one',
    threads: 'Damaged threads',
    latch: 'Hook latch missing or not closing',
    throat: 'Hook throat opening increased beyond limit'
  },
  below_hook: {
    structural: 'Structural deformation, cracks or weld damage',
    markings: 'Rated load or name plate missing or illegible',
    function: 'Controls, indicators, vacuum or magnet not working',
    fasteners: 'Loose or missing fasteners or pins'
  }
}

/** The removal criteria offered when inspecting this type of item. */
export const criteriaFor = (itemType: string): Record<string, string> => {
  const category = riggingCategory(itemType)
  const specific = category === 'sling' ? REMOVAL_CRITERIA[itemType] || {} : REMOVAL_CRITERIA[category]

  return { ...specific, ...COMMON_CRITERIA }
}

export type RiggingInput = {
  tag_number?: string
  item_type?: string
  wll_lb?: string | number | null
  length_ft?: string | number | null
  location_id?: string | null
  in_service_on?: string | null
  last_inspected_on?: string | null
}

export const riggingProblems = (input: RiggingInput, today = new Date().toISOString().slice(0, 10)): string[] => {
  const problems: string[] = []
  const tag = String(input.tag_number || '').trim()
  const wll = num(input.wll_lb)
  const length = num(input.length_ft)

  if (!tag) problems.push('Enter the tag number.')
  else if (tag.length > 60) problems.push('The tag number is too long.')
  if (!input.item_type || !(input.item_type in RIGGING_TYPES)) problems.push('Choose the type of rigging.')
  if (wll === null) problems.push('Enter the rated load (working load limit).')
  else if (!Number.isInteger(wll) || wll < 1 || wll > 4_000_000) problems.push('The rated load must be a whole number of pounds, up to 4,000,000.')
  if (input.length_ft !== undefined && input.length_ft !== null && input.length_ft !== '' && (length === null || length < 0.1 || length > 2000)) problems.push('Length must be between 0.1 and 2,000 ft.')
  if (input.location_id && !isUuid(input.location_id)) problems.push('Choose a location.')
  if ((input.in_service_on && input.in_service_on > today) || (input.last_inspected_on && input.last_inspected_on > today))
    problems.push("Inspection and in-service dates can't be in the future.")

  return problems
}

// ---------------------------------------------------------------------------
// Rigging capacity
// ---------------------------------------------------------------------------

export const HITCHES: Record<string, string> = { vertical: 'Vertical', choker: 'Choker', basket: 'Basket', none: '—' }

/** ASME B30.9 hitch factors relative to the vertical rated load. */
export const hitchFactor = (itemType: string, hitch: string) =>
  hitch === 'choker' ? (itemType === 'chain_sling' ? 0.8 : 0.75) : hitch === 'basket' ? 2 : 1

/** Rated capacity of one rigging line (mirrors forge_rigging_effective_wll). */
export const effectiveCapacity = (itemType: string, wll: number, hitch: string, angleDeg: number | null | undefined) => {
  if (riggingCategory(itemType) !== 'sling') return wll

  return Math.floor(wll * hitchFactor(itemType, hitch) * Math.sin(((angleDeg ?? 90) * Math.PI) / 180))
}

// ---------------------------------------------------------------------------
// Settings
// ---------------------------------------------------------------------------

export type CraneSettings = {
  periodic_months: number
  rigging_inspection_months: number
  employer_qualification_months: number
  critical_lift_percent: number
  power_line_clearance_ft: number
  require_qualified_crew: boolean
  require_frequent_inspection: boolean
  allow_self_approve_standard: boolean
  critical_defect_out_of_service: boolean
  expiry_notice_days: number
  tandem_max_percent: number

  /** Read load charts by linear interpolation between listed radii (off: the next listed radius, conservative). */
  chart_interpolation: boolean
}

export const DEFAULT_CRANE_SETTINGS: CraneSettings = {
  periodic_months: 12,
  rigging_inspection_months: 12,
  employer_qualification_months: 36,
  critical_lift_percent: 75,
  power_line_clearance_ft: 20,
  require_qualified_crew: true,
  require_frequent_inspection: true,
  allow_self_approve_standard: true,
  critical_defect_out_of_service: true,
  expiry_notice_days: 30,
  tandem_max_percent: 75,
  chart_interpolation: false
}

export const normalizeSettings = (row: Record<string, any> | null | undefined): CraneSettings => {
  const settings = { ...DEFAULT_CRANE_SETTINGS }

  for (const key of Object.keys(DEFAULT_CRANE_SETTINGS) as (keyof CraneSettings)[]) {
    const value = row?.[key]

    if (value === undefined || value === null) continue
    ;(settings as any)[key] = typeof DEFAULT_CRANE_SETTINGS[key] === 'boolean' ? Boolean(value) : Number(value)
  }

  return settings
}

export const settingsProblems = (input: Partial<CraneSettings>): string[] => {
  const problems: string[] = []
  const between = (value: unknown, low: number, high: number) => Number.isInteger(Number(value)) && Number(value) >= low && Number(value) <= high

  if (!between(input.periodic_months, 1, 12)) problems.push('Periodic crane inspections must be every 1 to 12 months.')
  if (!between(input.rigging_inspection_months, 1, 12)) problems.push('Rigging inspections must be every 1 to 12 months.')
  if (!between(input.employer_qualification_months, 12, 60)) problems.push('Employer qualifications must last 12 to 60 months.')
  if (!between(input.critical_lift_percent, 50, 95)) problems.push('The critical lift threshold must be 50% to 95% of capacity.')
  if (!between(input.power_line_clearance_ft, 10, 50)) problems.push('Power line clearance must be 10 to 50 ft (OSHA 1926.1408 uses 20 ft).')
  if (!between(input.expiry_notice_days, 1, 120)) problems.push('The reminder window must be 1 to 120 days.')
  if (!between(input.tandem_max_percent, 50, 100)) problems.push("The tandem lift limit must be 50% to 100% of each crane's capacity.")

  return problems
}

// ---------------------------------------------------------------------------
// Qualifications
// ---------------------------------------------------------------------------

export type CrewRole = 'operator' | 'rigger' | 'signal_person'

export const ROLE_LABELS: Record<CrewRole, string> = { operator: 'Crane operator', rigger: 'Qualified rigger', signal_person: 'Signal person' }

export const BASIS_LABELS: Record<string, string> = {
  certification: 'Certified by an accredited body',
  employer: 'Qualified by the employer'
}

/** Common accredited bodies, offered as suggestions. */
export const CERTIFYING_BODIES = ['NCCCO', 'NCCER', 'CIC (Crane Institute Certification)', 'OECP', 'IUOE']

export type QualificationInput = {
  personnel_id?: string
  role?: string
  crane_types?: string[]
  basis?: string
  certifying_body?: string | null
  certificate_number?: string | null
  issued_on?: string | null
  expires_on?: string | null
  evaluated_on?: string | null
  evaluator_name?: string | null
  evaluator_personnel_id?: string | null
}

/** Whether an operator for these crane types needs an accredited certification (1926.1427). */
export const needsCertification = (craneTypes: string[]) => craneTypes.some(type => ['mobile', 'tower'].includes(craneGroup(type)))

/** The expiry an employer-based qualification gets when none is entered. */
export const defaultExpiry = (input: QualificationInput, settings: CraneSettings) =>
  input.basis === 'employer' && input.evaluated_on ? addMonths(input.evaluated_on, settings.employer_qualification_months) : null

/** Problems with a qualification form (mirrors forge_crane_qualify). */
export const qualificationProblems = (input: QualificationInput, settings: CraneSettings, today: string): string[] => {
  const problems: string[] = []
  const role = input.role as CrewRole
  const types = (input.crane_types || []).filter(Boolean)
  const body = String(input.certifying_body || '').trim()
  const number = String(input.certificate_number || '').trim()
  const evaluator = String(input.evaluator_name || '').trim()
  const certNeeded = role === 'operator' && needsCertification(types)
  let expires = input.expires_on || null

  if (!isUuid(input.personnel_id)) problems.push('Choose the person.')
  if (!(role in ROLE_LABELS)) problems.push('Choose operator, rigger or signal person.')
  if (input.basis !== 'certification' && input.basis !== 'employer') problems.push('Choose certification or employer qualification.')

  if (role === 'operator') {
    if (!types.length) problems.push('Choose the crane types this operator may operate.')
    else if (types.some(type => !isCraneType(type))) problems.push('Unknown crane type.')
    if (certNeeded && input.basis !== 'certification') problems.push('Mobile and tower crane operators need a certification from an accredited body (OSHA 1926.1427).')
    if (!input.evaluated_on || !evaluator) problems.push("Enter the employer's evaluation of the operator: date and evaluator.")
  }

  if (input.basis === 'certification') {
    if (!body || !number) problems.push('Enter the certifying body and certificate number.')
    if (!input.issued_on) problems.push('Enter the date the certification was issued.')
    if (!expires) problems.push("Enter the certification's expiry date.")

    if (input.issued_on && expires) {
      if (expires <= input.issued_on) problems.push('The expiry must be after the issue date.')
      else if (certNeeded && expires > addMonths(input.issued_on, 60)) problems.push('Operator certifications last at most 5 years.')
    }
  } else if (input.basis === 'employer') {
    if ((!input.evaluated_on || !evaluator) && role !== 'operator') problems.push('Enter the evaluation: date and evaluator.')

    if (input.evaluated_on) {
      const limit = addMonths(input.evaluated_on, settings.employer_qualification_months)

      if (!expires) expires = limit
      else if (expires > limit) problems.push(`Employer qualifications last at most ${settings.employer_qualification_months} months from the evaluation.`)
    }
  }

  if ((input.issued_on && input.issued_on > today) || (input.evaluated_on && input.evaluated_on > today)) problems.push("Issue and evaluation dates can't be in the future.")
  if (expires && expires < today) problems.push('That qualification has already expired.')
  if (input.evaluator_personnel_id && input.evaluator_personnel_id === input.personnel_id) problems.push("People can't evaluate themselves.")

  return problems
}

export type QualificationRow = { status: string; role: string; crane_types: string[] | null; expires_on: string }

export type QualificationStanding = 'active' | 'expiring' | 'expired' | 'suspended' | 'revoked' | 'none'

export const QUALIFICATION_STANDING_LABELS: Record<QualificationStanding, string> = {
  active: 'Qualified',
  expiring: 'Expires soon',
  expired: 'Expired',
  suspended: 'Suspended',
  revoked: 'Revoked',
  none: 'Not qualified'
}

export const qualificationTone = (standing: QualificationStanding): 'default' | 'secondary' | 'destructive' | 'outline' =>
  standing === 'active' ? 'default' : standing === 'expiring' ? 'secondary' : standing === 'none' ? 'outline' : 'destructive'

/** Mirrors forge_crane_qualification_problem's order: revoked, suspended, expired. */
export const qualificationStanding = (row: QualificationRow | null | undefined, { today, noticeDays = 30 }: { today: string; noticeDays?: number }): QualificationStanding => {
  if (!row) return 'none'
  if (row.status === 'revoked') return 'revoked'
  if (row.status === 'suspended') return 'suspended'
  if (row.expires_on < today) return 'expired'
  if (daysBetween(today, row.expires_on) <= noticeDays) return 'expiring'

  return 'active'
}

/** Whether the person may act in the role (expiring soon still can). */
export const canActAs = (standing: QualificationStanding) => standing === 'active' || standing === 'expiring'

export type QualificationAction = 'suspend' | 'reinstate' | 'revoke'

export const qualificationActions = (row: QualificationRow): QualificationAction[] => {
  if (row.status === 'revoked') return []
  if (row.status === 'suspended') return ['reinstate', 'revoke']

  return ['suspend', 'revoke']
}

// ---------------------------------------------------------------------------
// Lift plans
// ---------------------------------------------------------------------------

export const LIFT_STATUS_LABELS: Record<string, string> = {
  draft: 'Draft',
  submitted: 'Waiting for approval',
  approved: 'Approved',
  completed: 'Completed',
  canceled: 'Canceled'
}

export const WEIGHT_SOURCES: Record<string, string> = {
  manufacturer: "Manufacturer's data / shipping papers",
  scale: 'Weighed on a scale',
  drawing: 'Engineering drawing',
  calculated: 'Calculated from dimensions',
  estimate: 'Estimate'
}

export const COMMUNICATION: Record<string, string> = { radio: 'Radio', hand_signals: 'Hand signals', voice: 'Voice', other: 'Other' }

export type LiftPlanFields = {
  lift_date?: string | null
  load_description?: string | null
  load_weight_lb?: number | string | null
  weight_source?: string | null
  rigging_weight_lb?: number | string | null
  deductions_lb?: number | string | null
  radius_ft?: number | string | null
  capacity_at_radius_lb?: number | string | null
  steps?: string | null
  multi_crane?: boolean
  personnel_lift?: boolean
  over_occupied?: boolean
  blind_lift?: boolean
  power_line_distance_ft?: number | string | null
  power_line_measures?: string | null
  other_critical_reason?: string | null
  operator_personnel_id?: string | null
  rigger_personnel_id?: string | null
  signal_personnel_id?: string | null
  director_personnel_id?: string | null
  load_chart_id?: string | null
  secondary_crane_id?: string | null
  secondary_load_chart_id?: string | null
  secondary_radius_ft?: number | string | null
  secondary_capacity_at_radius_lb?: number | string | null
  secondary_deductions_lb?: number | string | null
  primary_share_percent?: number | string | null
  secondary_operator_personnel_id?: string | null
  personnel_justification?: string | null
  platform_description?: string | null
  platform_rated_capacity_lb?: number | string | null
  platform_weight_lb?: number | string | null
  platform_max_occupants?: number | string | null
  platform_occupants?: number | string | null
  occupant_weight_lb?: number | string | null
  platform_gear_weight_lb?: number | string | null
  proof_test_on?: string | null
  proof_test_load_lb?: number | string | null
  prelift_meeting_on?: string | null
  trial_lift_on?: string | null
}

// ---------------------------------------------------------------------------
// Load charts
// ---------------------------------------------------------------------------

export type ChartPoint = { radius_ft: number; capacity_lb: number }
export type ChartDeduction = { label: string; weight_lb: number }
export type LoadChart = { id: string; crane_id: string; name: string; archived_at?: string | null; points: ChartPoint[]; deductions?: ChartDeduction[] }

/** The total of a chart's deductions (mirrors forge_crane_chart_deductions_lb). */
export const chartDeductionsTotal = (chart: Pick<LoadChart, 'deductions'> | null | undefined) => (chart?.deductions || []).reduce((total, item) => total + (Number(item.weight_lb) || 0), 0)

/**
 * A chart's rated capacity at a radius (mirrors forge_crane_chart_reading): the capacity at the first listed radius at
 * or beyond it, or, with `interpolate`, the straight line between the listed radii either side, rounded down to the
 * pound; less the chart's deductions. Off the chart (beyond the last point or inside the first) gives null and says
 * which; deductions that leave nothing give a null capacity with the listed value kept.
 */
export const chartCapacity = (
  points: ChartPoint[],
  radius: number | string | null | undefined,
  { interpolate = false, deductions = 0 }: { interpolate?: boolean; deductions?: number } = {}
): { capacity: number | null; listed: number | null; deductions: number; off: 'beyond' | 'inside' | null; min: number | null; max: number | null } => {
  const sorted = points.map(point => ({ radius_ft: Number(point.radius_ft), capacity_lb: Number(point.capacity_lb) })).sort((a, b) => a.radius_ft - b.radius_ft)
  const min = sorted.length ? sorted[0].radius_ft : null
  const max = sorted.length ? sorted[sorted.length - 1].radius_ft : null
  const value = num(radius)

  if (value === null || min === null || max === null) return { capacity: null, listed: null, deductions, off: null, min, max }
  if (value > max) return { capacity: null, listed: null, deductions, off: 'beyond', min, max }
  if (value < min) return { capacity: null, listed: null, deductions, off: 'inside', min, max }

  const above = sorted.find(point => point.radius_ft >= value)!
  const below = [...sorted].reverse().find(point => point.radius_ft <= value)!

  const listed =
    !interpolate || above.radius_ft === below.radius_ft
      ? above.capacity_lb
      : Math.floor(below.capacity_lb + ((above.capacity_lb - below.capacity_lb) * (value - below.radius_ft)) / (above.radius_ft - below.radius_ft))

  const net = Math.round((listed - deductions) * 10) / 10

  return { capacity: net > 0 ? net : null, listed, deductions, off: null, min, max }
}

/** Problems with a chart's deductions as typed (mirrors forge_crane_load_chart_save). */
export const chartDeductionProblems = (deductions: { label?: unknown; weight_lb?: unknown }[]) => {
  const problems: string[] = []

  if (deductions.length > 20) problems.push('A load chart can have at most 20 deductions.')

  for (const item of deductions) {
    const label = String(item.label || '').trim()
    const weight = num(item.weight_lb)

    if (!label) problems.push('Say what each deduction is for (for example "Stowed jib").')
    else if (weight === null || weight <= 0 || weight > 1000000) problems.push(`The deduction "${label.slice(0, 100)}" needs a weight above zero.`)
  }

  return problems
}

/** Problems with a chart's points as typed (mirrors forge_crane_load_chart_save). */
export const chartProblems = (name: string, points: { radius_ft: unknown; capacity_lb: unknown }[], crane: { rated_capacity_lb: number; max_radius_ft?: number | null }) => {
  const problems: string[] = []
  const lb = (value: number) => value.toLocaleString('en-US')

  if (!String(name || '').trim()) problems.push('Name the configuration this chart is for.')
  if (points.length < 2) problems.push('A load chart needs at least two radius points.')
  if (points.length > 200) problems.push('A load chart can have at most 200 points.')
  const parsed = points.map(point => ({ radius_ft: num(point.radius_ft), capacity_lb: num(point.capacity_lb) }))

  if (parsed.some(point => point.radius_ft === null || point.radius_ft <= 0 || point.capacity_lb === null || point.capacity_lb <= 0)) {
    problems.push('Every point needs a radius and a capacity above zero.')

    return problems
  }

  const sorted = (parsed as ChartPoint[]).sort((a, b) => a.radius_ft - b.radius_ft || a.capacity_lb - b.capacity_lb)

  sorted.forEach((point, index) => {
    if (point.capacity_lb > crane.rated_capacity_lb)
      problems.push(`The capacity at ${point.radius_ft} ft (${lb(point.capacity_lb)} lb) is more than the crane's rated capacity (${lb(crane.rated_capacity_lb)} lb).`)
    if (crane.max_radius_ft && point.radius_ft > crane.max_radius_ft) problems.push(`The radius ${point.radius_ft} ft is beyond the crane's maximum (${crane.max_radius_ft} ft).`)
    const previous = sorted[index - 1]

    if (previous && previous.radius_ft === point.radius_ft) problems.push(`The radius ${point.radius_ft} ft is listed twice.`)
    else if (previous && point.capacity_lb > previous.capacity_lb)
      problems.push(
        `Capacity can't go up as the radius gets longer (${point.radius_ft} ft: ${lb(point.capacity_lb)} lb after ${lb(previous.capacity_lb)} lb at ${previous.radius_ft} ft). Check the chart.`
      )
  })

  return problems
}

export type LiftRiggingLine = { rigging_item_id: string; tag_number: string; item_type: string; wll_lb: number; hitch: string; sling_angle_deg: number | null; share: 'leg' | 'full' }

/** The charts a lift plan names, when known (the form passes the cranes' charts). */
export type LiftCharts = { primary?: LoadChart | null; secondary?: LoadChart | null }

/** A side's capacity: read from the chart when the plan names one and it is known, otherwise the typed (or saved) number. */
const sideCapacity = (chartId: string | null | undefined, chart: LoadChart | null | undefined, radius: unknown, typed: unknown, interpolate = false) =>
  chartId && chart ? chartCapacity(chart.points, radius as number | string | null, { interpolate, deductions: chartDeductionsTotal(chart) }).capacity : num(typed)

// ---------------------------------------------------------------------------
// Lifting personnel (OSHA 1926.1431)
// ---------------------------------------------------------------------------

/** The loaded platform and rigging may use at most this % of the crane's capacity at the radius (1926.1431(f)(1)(ii)). */
export const PERSONNEL_LIFT_MAX_PERCENT = 50

/** The platform's proof test load: 125% of its rated capacity (1926.1431(j)). */
export const PROOF_TEST_FACTOR = 1.25

/**
 * A personnel lift's numbers (mirrors forge_lift_plan_save / _evaluate): the people and gear on the platform, the loaded
 * platform (the lift's load), the total with rigging, and the proof test load needed.
 */
export const personnelNumbers = (plan: LiftPlanFields) => {
  const platform = num(plan.platform_weight_lb)
  const people = num(plan.occupant_weight_lb)
  const gear = num(plan.platform_gear_weight_lb) || 0
  const rated = num(plan.platform_rated_capacity_lb)
  const platformLoad = (people || 0) + gear
  const load = platform !== null && people !== null ? platform + platformLoad : null

  return {
    platformLoad,
    load,
    total: load === null ? null : load + (num(plan.rigging_weight_lb) || 0),
    proofNeeded: rated === null ? null : Math.ceil(rated * PROOF_TEST_FACTOR)
  }
}

/** What a personnel lift needs before it can be submitted (mirrors the 1926.1431 part of forge_lift_plan_evaluate). */
export const personnelLiftProblems = (plan: LiftPlanFields, percents: { percent: number | null; secondaryPercent: number | null }) => {
  const problems: string[] = []

  if (!plan.personnel_lift) return problems
  const numbers = personnelNumbers(plan)
  const rated = num(plan.platform_rated_capacity_lb)
  const max = num(plan.platform_max_occupants)
  const occupants = num(plan.platform_occupants)
  const proofLoad = num(plan.proof_test_load_lb)
  const lb = (value: number) => value.toLocaleString('en-US')

  if (!String(plan.personnel_justification || '').trim())
    problems.push('Explain why reaching the work area by conventional means (ladder, scaffold, aerial lift) would be more hazardous or is not possible (OSHA 1926.1431(a)).')
  if (rated === null) problems.push("Enter the personnel platform's rated capacity.")
  if (num(plan.platform_weight_lb) === null) problems.push('Enter the weight of the empty personnel platform.')
  if (max === null) problems.push('Enter the most people the platform is rated for.')
  if (occupants === null) problems.push('Enter how many people ride the platform.')
  else if (max !== null && occupants > max) problems.push(`The platform is rated for at most ${max} people; this lift has ${occupants}.`)
  if (num(plan.occupant_weight_lb) === null) problems.push('Enter the weight of the people riding the platform.')
  else if (rated !== null && numbers.platformLoad > rated)
    problems.push(`The people and gear (${lb(numbers.platformLoad)} lb) are more than the platform's rated capacity (${lb(rated)} lb).`)

  if (!plan.proof_test_on || proofLoad === null) problems.push("Record the platform's proof test (date and load): 125% of its rated capacity, held 5 minutes (OSHA 1926.1431(j)).")
  else {
    if (numbers.proofNeeded !== null && proofLoad < numbers.proofNeeded)
      problems.push(`The proof test load (${lb(proofLoad)} lb) is less than 125% of the platform's rated capacity (${lb(numbers.proofNeeded)} lb).`)
    if (plan.lift_date && plan.proof_test_on > plan.lift_date) problems.push("The platform's proof test must be done before the lift.")
  }

  if (percents.percent !== null && percents.percent > PERSONNEL_LIFT_MAX_PERCENT)
    problems.push(
      `A personnel lift may use at most ${PERSONNEL_LIFT_MAX_PERCENT}% of the crane's capacity at the radius (OSHA 1926.1431(f)(1)(ii)). The loaded platform and rigging are ${percents.percent}%.`
    )
  if (percents.secondaryPercent !== null && percents.secondaryPercent > PERSONNEL_LIFT_MAX_PERCENT)
    problems.push(
      `A personnel lift may use at most ${PERSONNEL_LIFT_MAX_PERCENT}% of each crane's capacity at the radius (OSHA 1926.1431(f)(1)(ii)). The second crane's share is ${percents.secondaryPercent}%.`
    )

  return problems
}

/** What must be recorded on the day before a personnel lift is completed (mirrors day_problems in forge_lift_plan_evaluate). */
export const personnelDayProblems = (plan: LiftPlanFields) => {
  const problems: string[] = []

  if (!plan.personnel_lift) return problems
  if (!plan.prelift_meeting_on) problems.push('Hold and record the pre-lift meeting with the operator, signal person, the people on the platform and the lift director (OSHA 1926.1431(s)).')
  if (!plan.trial_lift_on) problems.push('Do and record the trial lift with the unoccupied platform, loaded at least to the planned weight (OSHA 1926.1431(h)).')
  else if (plan.lift_date && plan.trial_lift_on !== plan.lift_date) problems.push(`The trial lift must be on the day of the lift (${formatDate(plan.lift_date)}). Record it again.`)
  else if (plan.prelift_meeting_on && plan.prelift_meeting_on > plan.trial_lift_on) problems.push('The pre-lift meeting must come before the trial lift.')

  return problems
}

const round1 = (value: number) => Math.round(value * 10) / 10

/**
 * The numbers behind a lift (mirrors forge_lift_plan_evaluate): gross load on the crane, % of capacity at the radius
 * (read from the load chart when one is named), critical or standard and why, and each rigging line's rated capacity
 * against its share of the load. With 3 or more sling legs only 2 are assumed to carry the load. In a tandem lift each
 * crane carries its share of the hook load (load + rigging) plus its own deductions.
 */
export const liftMath = (plan: LiftPlanFields, rigging: LiftRiggingLine[], settings: CraneSettings, charts: LiftCharts = {}) => {
  // A personnel lift's load is the loaded platform (the database stores it so on save).
  const load = (plan.personnel_lift ? personnelNumbers(plan).load : null) ?? num(plan.load_weight_lb)
  const tandem = Boolean(plan.secondary_crane_id)
  const interpolate = Boolean(settings.chart_interpolation)
  const capacity = sideCapacity(plan.load_chart_id, charts.primary, plan.radius_ft, plan.capacity_at_radius_lb, interpolate)
  const secondaryCapacity = tandem ? sideCapacity(plan.secondary_load_chart_id, charts.secondary, plan.secondary_radius_ft, plan.secondary_capacity_at_radius_lb, interpolate) : null
  const hook = load === null ? null : load + (num(plan.rigging_weight_lb) || 0)
  const share = tandem ? (num(plan.primary_share_percent) ?? 50) : 100
  const primaryGross = hook === null ? null : round1((hook * share) / 100 + (num(plan.deductions_lb) || 0))
  const secondaryGross = hook === null || !tandem ? null : round1((hook * (100 - share)) / 100 + (num(plan.secondary_deductions_lb) || 0))
  const gross = primaryGross === null ? null : primaryGross + (secondaryGross || 0)
  const percent = primaryGross !== null && capacity ? round1((primaryGross / capacity) * 100) : null
  const secondaryPercent = secondaryGross !== null && secondaryCapacity ? round1((secondaryGross / secondaryCapacity) * 100) : null
  const topPercent = percent === null && secondaryPercent === null ? null : Math.max(percent ?? -Infinity, secondaryPercent ?? -Infinity)
  const reasons: string[] = []

  if (topPercent !== null && topPercent >= settings.critical_lift_percent) reasons.push(`${topPercent}% of capacity (critical from ${settings.critical_lift_percent}%)`)
  if (plan.multi_crane || tandem) reasons.push('More than one crane')
  if (plan.personnel_lift) reasons.push('Lifts personnel')
  if (plan.over_occupied) reasons.push('Over occupied areas')
  if (plan.blind_lift) reasons.push('Blind lift')
  const powerLine = num(plan.power_line_distance_ft)
  const nearPowerLines = powerLine !== null && powerLine < settings.power_line_clearance_ft

  if (nearPowerLines) reasons.push(`Within ${settings.power_line_clearance_ft} ft of power lines`)
  if (String(plan.other_critical_reason || '').trim()) reasons.push(String(plan.other_critical_reason).trim())

  const riggingLoad = (load || 0) + (num(plan.rigging_weight_lb) || 0)
  const legs = rigging.filter(line => riggingCategory(line.item_type) === 'sling' && line.share === 'leg').length
  const perLeg = riggingLoad / Math.max(Math.min(legs, 2), 1)

  const lines = rigging.map(line => {
    const category = riggingCategory(line.item_type)
    const effective = effectiveCapacity(line.item_type, line.wll_lb, line.hitch, line.sling_angle_deg)
    const required = Math.ceil(line.share === 'full' || category === 'below_hook' ? riggingLoad : perLeg)

    return { ...line, category, effective, required, ok: load === null || effective >= required }
  })

  return {
    gross,
    percent,
    capacity,
    tandem,
    share: tandem ? share : null,
    primaryGross,
    secondaryGross,
    secondaryCapacity,
    secondaryPercent,
    category: reasons.length ? ('critical' as const) : ('standard' as const),
    criticalReasons: reasons,
    nearPowerLines,
    legs,
    lines
  }
}

type CraneForPlan = { crane_type: string; rated_capacity_lb: number; max_radius_ft?: number | null }

/** One crane's side of the lift (mirrors forge_lift_plan_crane_check, without status and inspection dates). */
const craneSideProblems = (
  label: 'crane' | 'second crane',
  crane: CraneForPlan,
  chartId: string | null | undefined,
  chart: LoadChart | null | undefined,
  radius: unknown,
  typed: unknown,
  interpolate = false
) => {
  const problems: string[] = []
  const radiusValue = num(radius)

  if (['mobile', 'tower'].includes(craneGroup(crane.crane_type)) && radiusValue === null) problems.push(label === 'crane' ? 'Enter the lift radius.' : `Enter the ${label}'s radius.`)
  if (crane.max_radius_ft && (radiusValue || 0) > crane.max_radius_ft)
    problems.push(`${label === 'crane' ? 'The radius' : `The ${label}'s radius`} is beyond the ${label}'s maximum (${crane.max_radius_ft} ft).`)

  if (chartId) {
    if (!chart) return problems

    if (chart.archived_at) problems.push(`The load chart "${chart.name}" is archived. Choose a current chart for the ${label}.`)
    else if (radiusValue === null) problems.push(`Enter the ${label === 'crane' ? 'lift' : `${label}'s`} radius to read the load chart.`)
    else {
      const reading = chartCapacity(chart.points, radiusValue, { interpolate, deductions: chartDeductionsTotal(chart) })

      if (reading.off === 'beyond') problems.push(`The radius (${radiusValue} ft) is beyond the load chart "${chart.name}" (up to ${reading.max} ft).`)
      else if (reading.off === 'inside') problems.push(`The radius (${radiusValue} ft) is inside the minimum radius of the load chart "${chart.name}" (${reading.min} ft).`)
      else if (reading.capacity === null)
        problems.push(`The deductions on the load chart "${chart.name}" (${reading.deductions.toLocaleString('en-US')} lb) leave no capacity at ${radiusValue} ft.`)
    }

    return problems
  }

  const capacity = num(typed)

  if (capacity === null) problems.push(`Choose a load chart, or enter the ${label}'s rated capacity for this configuration and radius.`)
  else if (capacity > crane.rated_capacity_lb)
    problems.push(`The capacity at the radius can't be more than the ${label}'s rated capacity (${crane.rated_capacity_lb.toLocaleString('en-US')} lb).`)

  return problems
}

/**
 * Problems a lift plan form can see for itself. Crane status, inspection dates, rigging status and crew qualifications
 * come from the database (forge_lift_plan_evaluate), which repeats all of these.
 */
export const liftPlanProblems = (
  plan: LiftPlanFields & { crane_id?: string | null },
  rigging: LiftRiggingLine[],
  settings: CraneSettings,
  crane?: CraneForPlan | null,
  secondary?: CraneForPlan | null,
  charts: LiftCharts = {}
) => {
  const problems: string[] = []
  const math = liftMath(plan, rigging, settings, charts)
  const tandem = Boolean(plan.secondary_crane_id)

  if (!plan.lift_date) problems.push('Enter the lift date.')
  if (!String(plan.load_description || '').trim()) problems.push('Describe the load.')

  // A personnel lift's load is the loaded platform (forge_lift_plan_save works it out).
  if (num(plan.load_weight_lb) === null && !(plan.personnel_lift && personnelNumbers(plan).load !== null)) problems.push('Enter the load weight.')
  if (!plan.weight_source) problems.push('Say how the load weight is known.')
  if (!plan.crane_id) problems.push('Choose the crane.')
  const interpolate = Boolean(settings.chart_interpolation)

  if (crane) problems.push(...craneSideProblems('crane', crane, plan.load_chart_id, charts.primary, plan.radius_ft, plan.capacity_at_radius_lb, interpolate))
  if (tandem && plan.secondary_crane_id === plan.crane_id) problems.push('The second crane must be a different crane.')
  else if (tandem && secondary)
    problems.push(...craneSideProblems('second crane', secondary, plan.secondary_load_chart_id, charts.secondary, plan.secondary_radius_ft, plan.secondary_capacity_at_radius_lb, interpolate))
  if (!tandem && plan.multi_crane) problems.push('Choose the second crane for a multi-crane lift.')

  if (math.percent !== null && math.percent > 100)
    problems.push(`${tandem ? "The crane's share" : 'The lift'} is ${math.percent}% of the crane's capacity at that radius. More than 100% is never allowed.`)
  else if (tandem && math.percent !== null && math.percent > settings.tandem_max_percent)
    problems.push(`In a tandem lift each crane may carry at most ${settings.tandem_max_percent}% of its capacity. The crane's share is ${math.percent}%.`)
  if (math.secondaryPercent !== null && math.secondaryPercent > 100)
    problems.push(`The second crane's share is ${math.secondaryPercent}% of its capacity at that radius. More than 100% is never allowed.`)
  else if (math.secondaryPercent !== null && math.secondaryPercent > settings.tandem_max_percent)
    problems.push(`In a tandem lift each crane may carry at most ${settings.tandem_max_percent}% of its capacity. The second crane's share is ${math.secondaryPercent}%.`)
  if (math.nearPowerLines && !String(plan.power_line_measures || '').trim())
    problems.push('Describe the power line precautions: de-energized, a spotter, a proximity alarm or a range limiter (OSHA 1926.1408).')

  if (math.category === 'critical') {
    if (plan.weight_source === 'estimate') problems.push('A critical lift needs a verified load weight, not an estimate.')
    if (!plan.director_personnel_id) problems.push('Name the lift director for a critical lift.')
    if (!String(plan.steps || '').trim()) problems.push('Write out the lift steps for a critical lift.')
  }

  if (!plan.operator_personnel_id) problems.push('Name the crane operator.')

  if (tandem) {
    if (!plan.secondary_operator_personnel_id) problems.push("Name the second crane's operator.")
    else if (plan.secondary_operator_personnel_id === plan.operator_personnel_id) problems.push('Each crane needs its own operator.')
  }

  if (!plan.rigger_personnel_id) problems.push('Name the rigger.')
  if (plan.blind_lift && !plan.signal_personnel_id) problems.push('A blind lift needs a signal person.')
  if (plan.signal_personnel_id && (plan.signal_personnel_id === plan.operator_personnel_id || (tandem && plan.signal_personnel_id === plan.secondary_operator_personnel_id)))
    problems.push("The operator can't also be the signal person.")
  problems.push(...personnelLiftProblems(plan, { percent: math.percent, secondaryPercent: math.secondaryPercent }))
  if (!rigging.length) problems.push('List the rigging gear for the lift.')

  for (const line of math.lines) {
    if (line.category === 'sling' && line.hitch === 'none') problems.push(`Choose the hitch for ${line.tag_number}.`)
    if (line.category === 'sling' && (line.sling_angle_deg ?? 90) < 30) problems.push(`${line.tag_number}: sling angles under 30° are not allowed.`)
    if (!line.ok)
      problems.push(
        `${line.tag_number}: rated ${line.effective.toLocaleString('en-US')} lb${line.category === 'sling' ? ` in a ${line.hitch} hitch at ${line.sling_angle_deg ?? 90}°` : ''}, less than its share of the load (${line.required.toLocaleString('en-US')} lb).`
      )
  }

  return problems
}

export type LiftAction = 'edit' | 'submit' | 'approve' | 'return' | 'complete' | 'cancel'

/** Which actions a lift plan offers this person. Self-approval is decided by the database. */
export const liftActions = (plan: { status: string }, { canPlan, canApprove, canManage }: { canPlan: boolean; canApprove: boolean; canManage: boolean }): LiftAction[] => {
  const actions: LiftAction[] = []

  if (plan.status === 'draft' && canPlan) actions.push('edit', 'submit')
  if (plan.status === 'submitted' && canApprove) actions.push('approve', 'return')
  if (plan.status === 'approved' && (canPlan || canApprove)) actions.push('complete')
  if (plan.status === 'approved' && canApprove) actions.push('return')
  if (['draft', 'submitted', 'approved'].includes(plan.status) && (canPlan || canApprove || canManage)) actions.push('cancel')

  return actions
}
