/**
 * Port slice 22: rules for chemical safety (catalog and approvals, SDS, container inventory, storage compatibility,
 * flammable liquid limits, GHS labels, exposure monitoring). Pure functions, shared by pages, actions and tests. The
 * database enforces the same rules in its workflow functions (supabase/migrations/20261129100000_s22_chemical_safety.sql);
 * these give the page the same answer before it asks.
 *
 * Standards: OSHA 1910.1200 (HazCom: chemical list, SDS access, GHS label elements, secondary container labels),
 * 1910.106 (flammable liquid storage limits), 1910.1000 / .1020 (exposure limits and records), NFPA 704.
 */

export const isUuid = (value: unknown): value is string => typeof value === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value)

const num = (value: unknown): number | null => {
  if (value === null || value === undefined || value === '') return null
  const number = Number(value)

  return Number.isFinite(number) ? number : null
}

const text = (value: unknown) => (typeof value === 'string' ? value.trim() : '')

const plural = (count: number, one: string, many = `${one}s`) => `${count} ${count === 1 ? one : many}`

// ---------------------------------------------------------------------------
// Dates
// ---------------------------------------------------------------------------

const utcDay = (isoDate: string) => {
  const [y, m, d] = isoDate.slice(0, 10).split('-').map(Number)

  return Date.UTC(y, m - 1, d)
}

export const addDays = (isoDate: string, days: number) => new Date(utcDay(isoDate) + days * 86400000).toISOString().slice(0, 10)

/** Date-only month arithmetic, clamped to the month end like Postgres. */
export const addMonths = (isoDate: string, months: number) => {
  const [y, m, d] = isoDate.slice(0, 10).split('-').map(Number)
  const target = new Date(Date.UTC(y, m - 1 + months, 1))
  const lastDay = new Date(Date.UTC(target.getUTCFullYear(), target.getUTCMonth() + 1, 0)).getUTCDate()

  target.setUTCDate(Math.min(d, lastDay))

  return target.toISOString().slice(0, 10)
}

export const daysBetween = (fromIso: string, toIso: string) => Math.round((utcDay(toIso) - utcDay(fromIso)) / 86400000)

export const formatDate = (iso: string | null | undefined) => {
  if (!iso) return '—'
  const [y, m, d] = iso.slice(0, 10).split('-').map(Number)

  return new Date(Date.UTC(y, m - 1, d)).toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric', timeZone: 'UTC' })
}

export const todayIn = (timeZone: string, now = new Date()) =>
  new Intl.DateTimeFormat('en-CA', { timeZone: timeZone || 'America/Chicago', year: 'numeric', month: '2-digit', day: '2-digit' }).format(now)

// ---------------------------------------------------------------------------
// Labels
// ---------------------------------------------------------------------------

export const PHYSICAL_STATES: Record<string, string> = { liquid: 'Liquid', solid: 'Solid', gas: 'Gas', aerosol: 'Aerosol' }

export const SIGNAL_WORDS: Record<string, string> = { danger: 'Danger', warning: 'Warning', none: 'No signal word' }

/** GHS pictograms, with the GHS code and the symbol name used on the label. */
export const PICTOGRAMS: Record<string, { code: string; label: string }> = {
  explosive: { code: 'GHS01', label: 'Exploding bomb' },
  flammable: { code: 'GHS02', label: 'Flame' },
  oxidizer: { code: 'GHS03', label: 'Flame over circle' },
  compressed_gas: { code: 'GHS04', label: 'Gas cylinder' },
  corrosive: { code: 'GHS05', label: 'Corrosion' },
  toxic: { code: 'GHS06', label: 'Skull and crossbones' },
  irritant: { code: 'GHS07', label: 'Exclamation mark' },
  health_hazard: { code: 'GHS08', label: 'Health hazard' },
  environment: { code: 'GHS09', label: 'Environment' }
}

export const HAZARD_CLASSES: Record<string, string> = {
  explosive: 'Explosive',
  flammable_gas: 'Flammable gas',
  flammable_aerosol: 'Flammable aerosol',
  oxidizer: 'Oxidizer',
  gas_under_pressure: 'Gas under pressure',
  flammable_liquid: 'Flammable liquid',
  flammable_solid: 'Flammable solid',
  self_reactive: 'Self-reactive',
  pyrophoric: 'Pyrophoric',
  self_heating: 'Self-heating',
  water_reactive: 'Emits flammable gas in contact with water',
  organic_peroxide: 'Organic peroxide',
  corrosive_to_metal: 'Corrosive to metals',
  acute_toxicity: 'Acute toxicity',
  skin_corrosion: 'Skin corrosion / irritation',
  eye_damage: 'Serious eye damage / irritation',
  respiratory_sensitizer: 'Respiratory sensitizer',
  skin_sensitizer: 'Skin sensitizer',
  germ_cell_mutagen: 'Germ cell mutagen',
  carcinogen: 'Carcinogen',
  reproductive_toxin: 'Reproductive toxin',
  stot: 'Specific target organ toxicity',
  aspiration: 'Aspiration hazard',
  environmental: 'Hazardous to the aquatic environment'
}

export const CORROSIVE_CLASSES = ['skin_corrosion', 'corrosive_to_metal', 'eye_damage']

export const PPE_OPTIONS: Record<string, string> = {
  safety_glasses: 'Safety glasses',
  goggles: 'Chemical goggles',
  face_shield: 'Face shield',
  gloves: 'Gloves',
  chemical_gloves: 'Chemical-resistant gloves',
  apron: 'Chemical apron',
  coveralls: 'Coveralls',
  boots: 'Chemical boots',
  respirator: 'Respirator',
  scba: 'SCBA',
  hearing: 'Hearing protection'
}

export const NFPA_SPECIALS: Record<string, string> = { W: 'W: reacts with water', OX: 'OX: oxidizer', SA: 'SA: simple asphyxiant' }

export const CHEMICAL_STATUS_LABELS: Record<string, string> = {
  requested: 'Requested',
  approved: 'Approved',
  restricted: 'Approved with restrictions',
  rejected: 'Rejected',
  discontinued: 'Discontinued'
}

export const chemicalStatusTone = (status: string): 'default' | 'secondary' | 'destructive' | 'outline' =>
  status === 'approved' ? 'default' : status === 'restricted' || status === 'requested' ? 'secondary' : status === 'rejected' ? 'destructive' : 'outline'

export const STORAGE_TYPES: Record<string, string> = {
  flammable_cabinet: 'Flammable storage cabinet',
  corrosive_cabinet: 'Corrosive cabinet',
  general_cabinet: 'General cabinet',
  shelf: 'Shelf or open storage',
  inside_storage_room: 'Inside storage room',
  outdoor: 'Outdoor storage',
  gas_cage: 'Gas cylinder cage',
  other: 'Other'
}

export const CONTAINER_TYPES: Record<string, string> = {
  bottle: 'Bottle',
  can: 'Can',
  safety_can: 'Safety can',
  drum: 'Drum',
  tote: 'Tote',
  cylinder: 'Cylinder',
  bag: 'Bag',
  box: 'Box',
  aerosol: 'Aerosol can',
  other: 'Other'
}

export const UNITS: Record<string, string> = {
  mL: 'mL', L: 'L', fl_oz: 'fl oz', qt: 'qt', gal: 'gal', g: 'g', kg: 'kg', oz: 'oz', lb: 'lb', ft3: 'ft³'
}

export const CONTAINER_STATUS_LABELS: Record<string, string> = { in_use: 'In use', empty: 'Empty', disposed: 'Disposed of' }

export const INVENTORY_ACTION_LABELS: Record<string, string> = {
  added: 'Added', updated: 'Updated', moved: 'Moved', counted: 'Counted', emptied: 'Emptied', disposed: 'Disposed of'
}

export const LIMIT_TYPES: Record<string, string> = { twa: '8-hour TWA', stel: 'STEL (15 min)', ceiling: 'Ceiling' }
export const EXPOSURE_UNITS: Record<string, string> = { ppm: 'ppm', mg_m3: 'mg/m³', f_cc: 'f/cc', ug_m3: 'µg/m³' }
export const SAMPLE_TYPES: Record<string, string> = { personal: 'Personal (breathing zone)', area: 'Area' }

// ---------------------------------------------------------------------------
// CAS numbers
// ---------------------------------------------------------------------------

/** CAS Registry Number: 2-7 digits, 2 digits, check digit = sum(digit x position from the right) mod 10. */
export const casValid = (cas: string | null | undefined) => {
  if (!cas || !/^\d{2,7}-\d{2}-\d$/.test(cas)) return false
  const digits = cas.slice(0, -2).replace('-', '')
  let sum = 0

  for (let i = 1; i <= digits.length; i++) sum += Number(digits[digits.length - i]) * i

  return sum % 10 === Number(cas.slice(-1))
}

// ---------------------------------------------------------------------------
// Catalog input
// ---------------------------------------------------------------------------

export type ChemicalInput = {
  product_name?: string | null
  physical_state?: string | null
  signal_word?: string | null
  pictograms?: string[] | null
  hazard_classes?: string[] | null
  flammable_category?: number | string | null
  corrosive_kind?: string | null
  ppe_required?: string[] | null
}

export type ComponentInput = {
  name?: string | null
  cas_number?: string | null
  percent_min?: number | string | null
  percent_max?: number | string | null
}

/** Mirrors forge_chemical_data_problems. */
export const chemicalProblems = (input: ChemicalInput, components: ComponentInput[] = []): string[] => {
  const problems: string[] = []
  const classes = input.hazard_classes ?? []
  const pictos = input.pictograms ?? []
  const signal = input.signal_word || 'none'

  if (!text(input.product_name)) problems.push('Enter the product name as it appears on the label and SDS.')
  if (!((input.physical_state || 'liquid') in PHYSICAL_STATES)) problems.push('Choose the physical state.')
  if (!(signal in SIGNAL_WORDS)) problems.push('Choose the signal word.')
  if (!pictos.every(p => p in PICTOGRAMS)) problems.push('Choose pictograms from the list.')
  if (!classes.every(c => c in HAZARD_CLASSES)) problems.push('Choose hazard classes from the list.')
  if (!(input.ppe_required ?? []).every(p => p in PPE_OPTIONS)) problems.push('Choose PPE from the list.')
  const category = num(input.flammable_category)

  if (classes.includes('flammable_liquid') && category === null) problems.push('A flammable liquid needs its category (1-4, from section 2 of the SDS).')
  if (category !== null && !classes.includes('flammable_liquid')) problems.push('Only flammable liquids have a flammable category.')
  if (input.corrosive_kind && !classes.some(c => CORROSIVE_CLASSES.includes(c))) problems.push('Mark it corrosive before saying whether it is an acid or a base.')
  if (signal === 'none' && pictos.length > 0) problems.push('A product with pictograms has a signal word (Danger or Warning).')

  let sum = 0

  components.forEach((component, index) => {
    const n = index + 1
    const cas = text(component.cas_number)
    const min = num(component.percent_min)
    const max = num(component.percent_max)

    if (!text(component.name)) problems.push(`Ingredient ${n}: enter its name.`)
    if (cas && !casValid(cas)) problems.push(`Ingredient ${n}: ${cas} is not a valid CAS number.`)

    if ((min !== null && (min < 0 || min > 100)) || (max !== null && (max < 0 || max > 100)) || (min !== null && max !== null && min > max)) {
      problems.push(`Ingredient ${n}: the percentage range must be 0 to 100, low to high.`)
    }

    sum += min ?? 0
  })
  if (sum > 100) problems.push("The ingredients' lowest percentages add up to more than 100%.")

  return problems
}

/** Suggested pictograms for the chosen hazard classes (GHS mapping); the SDS is the source. */
export const suggestedPictograms = (classes: string[]): string[] => {
  const out = new Set<string>()
  const has = (...keys: string[]) => keys.some(k => classes.includes(k))

  if (has('explosive', 'self_reactive', 'organic_peroxide')) out.add('explosive')
  if (has('flammable_gas', 'flammable_aerosol', 'flammable_liquid', 'flammable_solid', 'self_reactive', 'pyrophoric', 'self_heating', 'water_reactive', 'organic_peroxide')) out.add('flammable')
  if (has('oxidizer')) out.add('oxidizer')
  if (has('gas_under_pressure')) out.add('compressed_gas')
  if (has('corrosive_to_metal', 'skin_corrosion', 'eye_damage')) out.add('corrosive')
  if (has('acute_toxicity')) out.add('toxic')
  if (has('skin_sensitizer')) out.add('irritant')
  if (has('respiratory_sensitizer', 'germ_cell_mutagen', 'carcinogen', 'reproductive_toxin', 'stot', 'aspiration')) out.add('health_hazard')
  if (has('environmental')) out.add('environment')

  return Object.keys(PICTOGRAMS).filter(key => out.has(key))
}

// ---------------------------------------------------------------------------
// Storage: segregation groups and flammable liquid limits
// ---------------------------------------------------------------------------

export type StorageGroup = 'flammable' | 'oxidizer' | 'acid' | 'base' | 'water_reactive' | 'toxic' | 'compressed_gas'

export const STORAGE_GROUP_LABELS: Record<StorageGroup, string> = {
  flammable: 'flammables',
  oxidizer: 'oxidizers',
  acid: 'acids',
  base: 'bases',
  water_reactive: 'water-reactives',
  toxic: 'toxics',
  compressed_gas: 'compressed gases'
}

/** Mirrors forge_chemical_storage_groups (sorted). */
export const storageGroups = (classes: string[], corrosiveKind?: string | null): StorageGroup[] => {
  const out: StorageGroup[] = []
  const has = (...keys: string[]) => keys.some(k => classes.includes(k))

  if (corrosiveKind === 'acid') out.push('acid')
  if (corrosiveKind === 'base') out.push('base')
  if (has('gas_under_pressure')) out.push('compressed_gas')
  if (has('flammable_liquid', 'flammable_gas', 'flammable_solid', 'pyrophoric', 'flammable_aerosol')) out.push('flammable')
  if (has('oxidizer', 'organic_peroxide')) out.push('oxidizer')
  if (has('acute_toxicity')) out.push('toxic')
  if (has('water_reactive')) out.push('water_reactive')

  return out
}

/** Incompatible pairs kept apart, in the order the database reports them. */
export const INCOMPATIBLE_PAIRS: Array<[StorageGroup, StorageGroup]> = [
  ['flammable', 'oxidizer'],
  ['acid', 'base'],
  ['acid', 'water_reactive'],
  ['base', 'water_reactive']
]

/** US gallons for liquid volume units; null otherwise. */
export const gallons = (amount: number, unit: string): number | null => {
  switch (unit) {
    case 'gal': return amount
    case 'qt': return amount / 4
    case 'L': return amount / 3.785411784
    case 'mL': return amount / 3785.411784
    case 'fl_oz': return amount / 128
    default: return null
  }
}

const UNPROTECTED = (storageType: string) => !['flammable_cabinet', 'inside_storage_room', 'outdoor'].includes(storageType)

export type StoredContainer = {
  location_id: string
  area: string
  storage_type: string
  container_count: number
  size: number
  unit: string
  status?: string
  chemical: { id: string; product_name: string; hazard_classes: string[]; corrosive_kind?: string | null; flammable_category?: number | null }
}

export type StorageProblem = { location_id: string; area: string; kind: 'incompatible' | 'flammable_limit'; message: string }

const round1 = (value: number) => {
  const rounded = Math.round(value * 10) / 10

  return Number.isInteger(rounded) ? `${rounded}.0` : String(rounded)
}

const capitalize = (value: string) => value.charAt(0).toUpperCase() + value.slice(1)

/** Mirrors forge_chemical_storage_problems: per location and area (case and spaces ignored). */
export const storageProblems = (containers: StoredContainer[]): StorageProblem[] => {
  const areas = new Map<string, { location_id: string; area: string; rows: StoredContainer[] }>()

  for (const container of containers) {
    if ((container.status ?? 'in_use') !== 'in_use' || container.container_count <= 0) continue
    const area = container.area.trim().toLowerCase()
    const key = `${container.location_id}|${area}`

    if (!areas.has(key)) areas.set(key, { location_id: container.location_id, area, rows: [] })
    areas.get(key)!.rows.push(container)
  }

  const problems: StorageProblem[] = []
  const keys = [...areas.keys()].sort()

  for (const key of keys) {
    const { location_id, area, rows } = areas.get(key)!

    for (const [a, b] of INCOMPATIBLE_PAIRS) {
      const withA = rows.filter(r => storageGroups(r.chemical.hazard_classes, r.chemical.corrosive_kind).includes(a))
      const withB = rows.filter(r => storageGroups(r.chemical.hazard_classes, r.chemical.corrosive_kind).includes(b))
      const distinct = new Set([...withA, ...withB].map(r => r.chemical.id))

      if (withA.length && withB.length && distinct.size > 1) {
        const names = (list: StoredContainer[]) => [...new Set(list.map(r => r.chemical.product_name))].sort().join(', ')

        problems.push({
          location_id,
          area,
          kind: 'incompatible',
          message: `${capitalize(STORAGE_GROUP_LABELS[a])} (${names(withA)}) stored with ${STORAGE_GROUP_LABELS[b]} (${names(withB)}). Keep them apart.`
        })
      }
    }

    let cab13 = 0
    let cab4 = 0
    let out1 = 0
    let out24 = 0

    for (const r of rows) {
      const category = r.chemical.hazard_classes.includes('flammable_liquid') ? r.chemical.flammable_category ?? null : null
      const gal = gallons(r.container_count * r.size, r.unit)

      if (category === null || gal === null) continue
      if (r.storage_type === 'flammable_cabinet' && category <= 3) cab13 += gal
      if (r.storage_type === 'flammable_cabinet' && category === 4) cab4 += gal
      if (UNPROTECTED(r.storage_type) && category === 1) out1 += gal
      if (UNPROTECTED(r.storage_type) && category >= 2) out24 += gal
    }

    const flam = (message: string) => problems.push({ location_id, area, kind: 'flammable_limit', message })

    if (cab13 > 60) flam(`Flammable cabinet holds ${round1(cab13)} gal of Category 1-3 flammable liquids; the limit is 60 gal.`)
    if (cab4 > 120) flam(`Flammable cabinet holds ${round1(cab4)} gal of Category 4 flammable liquids; the limit is 120 gal.`)
    if (out1 > 25) flam(`${round1(out1)} gal of Category 1 flammable liquids outside a flammable cabinet or storage room; the limit is 25 gal.`)
    if (out24 > 120) flam(`${round1(out24)} gal of Category 2-4 flammable liquids outside a flammable cabinet or storage room; the limit is 120 gal.`)
  }

  return problems
}

/** The problems a new or changed container would add to its area (what the database refuses when blocking is on). */
export const newStorageProblems = (existing: StoredContainer[], candidate: StoredContainer, replacesIndex?: number) => {
  const before = existing.filter((_, i) => i !== replacesIndex)
  const area = candidate.area.trim().toLowerCase()
  const inArea = (p: StorageProblem) => p.location_id === candidate.location_id && p.area === area
  const old = new Set(storageProblems(before).filter(inArea).map(p => p.message))

  return storageProblems([...before, candidate]).filter(p => inArea(p) && !old.has(p.message))
}

// ---------------------------------------------------------------------------
// Containers
// ---------------------------------------------------------------------------

export type ContainerInput = {
  chemical_id?: string | null
  location_id?: string | null
  area?: string | null
  container_count?: number | string | null
  size?: number | string | null
  unit?: string | null
  received_on?: string | null
  expires_on?: string | null
}

export const containerProblems = (
  input: ContainerInput,
  chemical: { product_name: string; status: string; allowed_location_ids?: string[] | null } | null,
  requireApproval: boolean,
  today: string
): string[] => {
  const problems: string[] = []

  if (!chemical) {
    problems.push('Choose the chemical.')
  } else {
    if (chemical.status === 'rejected' || chemical.status === 'discontinued') problems.push(`${chemical.product_name} is ${chemical.status}; it can't be stocked.`)
    if (chemical.status === 'requested' && requireApproval) problems.push(`${chemical.product_name} is waiting for approval. Containers can be recorded once it is approved.`)
    const allowed = chemical.allowed_location_ids ?? []

    if (chemical.status === 'restricted' && allowed.length > 0 && input.location_id && !allowed.includes(input.location_id)) {
      problems.push(`${chemical.product_name} is not approved for that location.`)
    }
  }

  if (!isUuid(input.location_id)) problems.push('Choose the location.')
  if (!text(input.area)) problems.push('Name the room or storage area (for example "Paint room, cabinet 2").')
  const count = num(input.container_count) ?? 1

  if (!Number.isInteger(count) || count < 1 || count > 10000) problems.push('The number of containers must be 1 to 10,000.')
  const size = num(input.size)

  if (size === null || size <= 0) problems.push('Enter the container size.')
  if (!input.unit || !(input.unit in UNITS)) problems.push('Choose the unit.')
  if (input.received_on && input.received_on > today) problems.push("The received date can't be in the future.")
  if (input.received_on && input.expires_on && input.expires_on < input.received_on) problems.push('The expiry date is before the received date.')

  return problems
}

export const totalQuantity = (count: number, size: number, unit: string) => {
  const total = Math.round(count * size * 1000) / 1000

  return `${total} ${UNITS[unit] ?? unit}`
}

// ---------------------------------------------------------------------------
// Standing
// ---------------------------------------------------------------------------

export type ChemicalSettings = {
  require_approval: boolean
  require_sds_for_approval: boolean
  sds_review_months: number
  inventory_count_days: number
  block_storage_problems: boolean
  expiry_notice_days: number
}

export const DEFAULT_CHEMICAL_SETTINGS: ChemicalSettings = {
  require_approval: true,
  require_sds_for_approval: true,
  sds_review_months: 36,
  inventory_count_days: 365,
  block_storage_problems: false,
  expiry_notice_days: 30
}

export const normalizeChemicalSettings = (row: Record<string, any> | null | undefined): ChemicalSettings => {
  const d = DEFAULT_CHEMICAL_SETTINGS
  const bool = (value: unknown, fallback: boolean) => (typeof value === 'boolean' ? value : fallback)

  const int = (value: unknown, fallback: number) => {
    const n = num(value)

    return n === null ? fallback : Math.trunc(n)
  }

  return {
    require_approval: bool(row?.require_approval, d.require_approval),
    require_sds_for_approval: bool(row?.require_sds_for_approval, d.require_sds_for_approval),
    sds_review_months: int(row?.sds_review_months, d.sds_review_months),
    inventory_count_days: int(row?.inventory_count_days, d.inventory_count_days),
    block_storage_problems: bool(row?.block_storage_problems, d.block_storage_problems),
    expiry_notice_days: int(row?.expiry_notice_days, d.expiry_notice_days)
  }
}

export const chemicalSettingsProblems = (input: Partial<ChemicalSettings>): string[] => {
  const problems: string[] = []

  const inRange = (value: unknown, min: number, max: number) => {
    const n = num(value)

    return n !== null && Number.isInteger(n) && n >= min && n <= max
  }

  if (!inRange(input.sds_review_months, 6, 60)) problems.push('SDS reviews must be every 6 to 60 months.')
  if (!inRange(input.inventory_count_days, 30, 730)) problems.push('Containers must be counted every 30 to 730 days.')
  if (!inRange(input.expiry_notice_days, 1, 120)) problems.push('The reminder window must be 1 to 120 days.')

  return problems
}

export type DueStanding = 'current' | 'due_soon' | 'overdue' | 'none'

export const DUE_LABELS: Record<DueStanding, string> = { current: 'Current', due_soon: 'Due soon', overdue: 'Overdue', none: 'None on record' }

export const dueStanding = (dueOn: string | null | undefined, today: string, noticeDays = 30): { standing: DueStanding; daysLeft: number | null } => {
  if (!dueOn) return { standing: 'none', daysLeft: null }
  const daysLeft = daysBetween(today, dueOn)

  return { standing: daysLeft < 0 ? 'overdue' : daysLeft <= noticeDays ? 'due_soon' : 'current', daysLeft }
}

export type ContainerForStanding = {
  status: string
  location_id: string
  expires_on?: string | null
  secondary_container?: boolean
  labeled?: boolean
  last_counted_on?: string | null
  created_at?: string | null
}

/** Mirrors forge_chemical_standing. */
export const chemicalStanding = (input: {
  chemical: { status: string; sds_review_due_on?: string | null; allowed_location_ids?: string[] | null }
  hasCurrentSds: boolean
  containers: ContainerForStanding[]
  settings: ChemicalSettings
  today: string
}): string[] => {
  const { chemical, hasCurrentSds, settings, today } = input
  const inUse = input.containers.filter(c => c.status === 'in_use')
  const problems: string[] = []
  const are = (n: number) => (n === 1 ? ' is' : 's are')

  if (['requested', 'rejected', 'discontinued'].includes(chemical.status) && inUse.length > 0) {
    problems.push(`Not approved, but ${inUse.length} container${are(inUse.length)} in use.`)
  }

  if (['approved', 'restricted'].includes(chemical.status) || inUse.length > 0) {
    if (!hasCurrentSds) problems.push('No safety data sheet on file.')
    else if (chemical.sds_review_due_on && chemical.sds_review_due_on < today) problems.push(`SDS review overdue (due ${formatDate(chemical.sds_review_due_on)}).`)
  }

  const allowed = chemical.allowed_location_ids ?? []

  if (chemical.status === 'restricted' && allowed.length > 0) {
    const n = inUse.filter(c => !allowed.includes(c.location_id)).length

    if (n > 0) problems.push(`${n} container${are(n)} at a location it isn't approved for.`)
  }

  const expired = inUse.filter(c => c.expires_on && c.expires_on < today).length

  if (expired > 0) problems.push(`${plural(expired, 'expired container')}.`)
  const unlabeled = inUse.filter(c => c.secondary_container && c.labeled === false).length

  if (unlabeled > 0) problems.push(`${plural(unlabeled, 'unlabeled secondary container')}.`)

  const uncounted = inUse.filter(c => {
    const from = c.last_counted_on || c.created_at?.slice(0, 10)

    return from ? addDays(from, settings.inventory_count_days) < today : false
  }).length

  if (uncounted > 0) problems.push(`${uncounted} container${uncounted === 1 ? '' : 's'} not counted in ${settings.inventory_count_days} days.`)

  return problems
}

// ---------------------------------------------------------------------------
// Review and SDS
// ---------------------------------------------------------------------------

export type ReviewDecision = 'approve' | 'restrict' | 'reject'

export const reviewProblems = (
  status: string,
  decision: ReviewDecision,
  input: { note?: string | null; conditions?: string | null; allowed_location_ids?: string[] | null },
  hasCurrentSds: boolean,
  settings: ChemicalSettings
): string[] => {
  if (status === 'rejected' || status === 'discontinued') return [`This chemical is ${status}. Request it again as a new chemical.`]
  if (decision === 'reject' && status !== 'requested') return ['Only a requested chemical can be rejected. Discontinue it instead.']
  if (decision === 'reject' && !text(input.note)) return ['Say why the chemical is rejected.']

  if (decision === 'restrict' && !text(input.conditions) && !(input.allowed_location_ids ?? []).length) {
    return ['A restricted approval needs conditions of use or the locations it is approved for.']
  }

  if (decision !== 'reject' && settings.require_sds_for_approval && !hasCurrentSds) return ['Add the safety data sheet before approving the chemical.']

  return []
}

export const sdsProblems = (
  input: { revision_date?: string | null; storage_path?: string | null; document_id?: string | null; url?: string | null },
  currentRevision: string | null,
  today: string
): string[] => {
  const problems: string[] = []
  const sources = [input.storage_path, input.document_id, input.url].filter(v => text(v ?? '')).length

  if (!input.revision_date) problems.push('Enter the SDS revision date (section 16, or the date on the sheet).')
  else if (input.revision_date > today) problems.push("The revision date can't be in the future.")
  if (sources !== 1) problems.push('Upload the SDS file, choose a document, or give a link.')
  if (input.url && !/^https?:\/\//i.test(input.url.trim())) problems.push('The link must start with http:// or https://.')

  if (input.revision_date && currentRevision && input.revision_date < currentRevision) {
    problems.push(`That SDS (revised ${formatDate(input.revision_date)}) is older than the current one (revised ${formatDate(currentRevision)}).`)
  }

  return problems
}

export const sdsReviewDue = (reviewedOn: string, months: number) => addMonths(reviewedOn, months)

// ---------------------------------------------------------------------------
// Exposure monitoring
// ---------------------------------------------------------------------------

export type ExposureInput = {
  chemical_id?: string | null
  sample_type?: string | null
  personnel_id?: string | null
  sampled_on?: string | null
  limit_type?: string | null
  unit?: string | null
  result?: number | string | null
  limit_value?: number | string | null
  duration_minutes?: number | string | null
}

export const exposureProblems = (input: ExposureInput, today: string): string[] => {
  const problems: string[] = []
  const type = input.sample_type || 'personal'

  if (!isUuid(input.chemical_id)) problems.push('Choose the chemical.')
  if (!(type in SAMPLE_TYPES)) problems.push('Choose personal or area sample.')
  if (type === 'personal' && !isUuid(input.personnel_id)) problems.push('A personal sample needs the person sampled.')
  if (!input.sampled_on || input.sampled_on > today) problems.push('Enter the sample date (not in the future).')
  if (!input.limit_type || !(input.limit_type in LIMIT_TYPES)) problems.push('Choose the limit type (8-hour TWA, STEL or ceiling).')
  if (!input.unit || !(input.unit in EXPOSURE_UNITS)) problems.push('Choose the unit.')
  const result = num(input.result)

  if (result === null || result < 0) problems.push('Enter the result (0 or more).')
  const limit = num(input.limit_value)

  if (limit === null || limit <= 0) problems.push('Enter the exposure limit it is compared with (PEL or TLV).')
  const minutes = num(input.duration_minutes)

  if (minutes !== null && (minutes < 1 || minutes > 1440)) problems.push('The sample duration must be 1 to 1,440 minutes.')

  return problems
}

export type ExposureResult = 'over_limit' | 'action_level' | 'below'

export const EXPOSURE_RESULT_LABELS: Record<ExposureResult, string> = { over_limit: 'Over the limit', action_level: 'At or above the action level', below: 'Below the action level' }

/** Over the limit, at or above the action level (half the limit, the usual OSHA action level), or below. */
export const exposureResult = (result: number, limit: number): ExposureResult => (result > limit ? 'over_limit' : result >= limit / 2 ? 'action_level' : 'below')

/** Percent of the limit, one decimal. */
export const percentOfLimit = (result: number, limit: number) => Math.round((result / limit) * 1000) / 10

// ---------------------------------------------------------------------------
// GHS label (1910.1200(f)(1) / (f)(6))
// ---------------------------------------------------------------------------

export type LabelChemical = {
  product_name: string
  manufacturer?: string | null
  manufacturer_phone?: string | null
  emergency_phone?: string | null
  signal_word: string
  pictograms: string[]
  hazard_statements?: string | null
  precautionary_statements?: string | null
  ppe_required?: string[] | null
  nfpa_health?: number | null
  nfpa_flammability?: number | null
  nfpa_instability?: number | null
  nfpa_special?: string | null
}

/** The label elements, and what is missing for a complete GHS label. */
export const labelContent = (chemical: LabelChemical) => {
  const lines = (value?: string | null) => (value ?? '').split(/\r?\n/).map(l => l.trim()).filter(Boolean)
  const missing: string[] = []
  const hazards = lines(chemical.hazard_statements)
  const precautions = lines(chemical.precautionary_statements)

  if (chemical.pictograms.length > 0 && chemical.signal_word === 'none') missing.push('signal word')
  if (chemical.pictograms.length > 0 && hazards.length === 0) missing.push('hazard statements')
  if (chemical.pictograms.length > 0 && precautions.length === 0) missing.push('precautionary statements')
  if (!text(chemical.manufacturer)) missing.push('supplier name')

  return {
    productName: chemical.product_name,
    signalWord: chemical.signal_word === 'none' ? null : SIGNAL_WORDS[chemical.signal_word],
    pictograms: chemical.pictograms.filter(p => p in PICTOGRAMS).map(p => ({ key: p, ...PICTOGRAMS[p] })),
    hazards,
    precautions,
    ppe: (chemical.ppe_required ?? []).map(p => PPE_OPTIONS[p] ?? p),
    supplier: [chemical.manufacturer, chemical.manufacturer_phone].filter(Boolean).join(' · ') || null,
    emergencyPhone: chemical.emergency_phone || null,
    nfpa:
      chemical.nfpa_health === null || chemical.nfpa_health === undefined
        ? null
        : { health: chemical.nfpa_health, flammability: chemical.nfpa_flammability ?? 0, instability: chemical.nfpa_instability ?? 0, special: chemical.nfpa_special ?? null },
    missing
  }
}

// ---------------------------------------------------------------------------
// EPCRA Tier II (40 CFR 370), mirrors the s22c database helpers
// ---------------------------------------------------------------------------

/** Water is 8.34 lb per US gallon: a specific gravity times this is the density. */
export const WATER_LB_PER_GAL = 8.34

/** Pounds per gallon from a density, or from a specific gravity when there is no density. */
export const densityLbPerGal = (density: number | string | null | undefined, specificGravity: number | string | null | undefined): number | null => {
  const d = num(density)

  if (d !== null && d > 0) return d
  const sg = num(specificGravity)

  return sg !== null && sg > 0 ? sg * WATER_LB_PER_GAL : null
}

/** Mirrors forge_chemical_pounds: weights directly, volumes through the density; null for cubic feet or no density. */
export const poundsFrom = (amount: number, unit: string, densityLbGal: number | null): number | null => {
  switch (unit) {
    case 'lb': return amount
    case 'kg': return amount * 2.20462262
    case 'oz': return amount / 16
    case 'g': return amount / 453.59237
    case 'ft3': return null

    default: {
      const gal = gallons(amount, unit)

      return gal === null || densityLbGal === null ? null : gal * densityLbGal
    }
  }
}

/** Tier II range codes 01-13 (pounds). */
export const TIER2_RANGES: Array<{ code: string; min: number; max: number | null }> = [
  { code: '01', min: 0, max: 99 },
  { code: '02', min: 100, max: 499 },
  { code: '03', min: 500, max: 999 },
  { code: '04', min: 1000, max: 4999 },
  { code: '05', min: 5000, max: 9999 },
  { code: '06', min: 10000, max: 24999 },
  { code: '07', min: 25000, max: 49999 },
  { code: '08', min: 50000, max: 74999 },
  { code: '09', min: 75000, max: 99999 },
  { code: '10', min: 100000, max: 499999 },
  { code: '11', min: 500000, max: 999999 },
  { code: '12', min: 1000000, max: 9999999 },
  { code: '13', min: 10000000, max: null }
]

/** Mirrors forge_chemical_tier2_range. */
export const tier2RangeCode = (lb: number | null | undefined): string | null => {
  if (lb === null || lb === undefined || !Number.isFinite(lb)) return null
  const bounds = [100, 500, 1000, 5000, 10000, 25000, 50000, 75000, 100000, 500000, 1000000, 10000000]
  const index = bounds.findIndex(bound => lb < bound)

  return String((index === -1 ? bounds.length : index) + 1).padStart(2, '0')
}

export const tier2RangeLabel = (code: string | null | undefined) => {
  const range = TIER2_RANGES.find(item => item.code === code)

  if (!range) return ''

  return range.max === null ? `${range.code} (${range.min.toLocaleString('en-US')} lb or more)` : `${range.code} (${range.min.toLocaleString('en-US')}-${range.max.toLocaleString('en-US')} lb)`
}

/** Mirrors forge_chemical_tier2_threshold: 10,000 lb; for an EHS 500 lb or the TPQ, whichever is lower. */
export const tier2Threshold = (ehs: boolean, tpqLb?: number | null) => (ehs ? Math.min(500, tpqLb && tpqLb > 0 ? tpqLb : 500) : 10000)

/** Whether a maximum amount on hand reaches Tier II reporting (the EHS share of a mixture against the EHS threshold). */
export const tier2Reportable = (maxLb: number, ehs: boolean, tpqLb?: number | null, ehsFraction = 1) => maxLb >= 10000 || (ehs && maxLb * ehsFraction >= tier2Threshold(true, tpqLb))

/** The OSHA HazCom hazard categories Tier II reports, from the GHS hazard classes. Mirrors forge_chemical_tier2_hazards. */
export const TIER2_HAZARD_CATEGORIES: Array<{ classes: string[]; label: string }> = [
  { classes: ['explosive'], label: 'Explosive' },
  { classes: ['flammable_gas', 'flammable_aerosol', 'flammable_liquid', 'flammable_solid'], label: 'Flammable (gases, aerosols, liquids, or solids)' },
  { classes: ['oxidizer'], label: 'Oxidizer (liquid, solid or gas)' },
  { classes: ['self_reactive'], label: 'Self-reactive' },
  { classes: ['pyrophoric'], label: 'Pyrophoric (liquid or solid)' },
  { classes: ['self_heating'], label: 'Self-heating' },
  { classes: ['organic_peroxide'], label: 'Organic peroxide' },
  { classes: ['corrosive_to_metal'], label: 'Corrosive to metal' },
  { classes: ['gas_under_pressure'], label: 'Gas under pressure (compressed gas)' },
  { classes: ['water_reactive'], label: 'In contact with water emits flammable gas' },
  { classes: ['acute_toxicity'], label: 'Acute toxicity (any route of exposure)' },
  { classes: ['skin_corrosion'], label: 'Skin corrosion or irritation' },
  { classes: ['eye_damage'], label: 'Serious eye damage or eye irritation' },
  { classes: ['respiratory_sensitizer', 'skin_sensitizer'], label: 'Respiratory or skin sensitization' },
  { classes: ['germ_cell_mutagen'], label: 'Germ cell mutagenicity' },
  { classes: ['carcinogen'], label: 'Carcinogenicity' },
  { classes: ['reproductive_toxin'], label: 'Reproductive toxicity' },
  { classes: ['stot'], label: 'Specific target organ toxicity (single or repeated exposure)' },
  { classes: ['aspiration'], label: 'Aspiration hazard' }
]

export const tier2HazardCategories = (classes: string[], physicalState?: string | null) =>
  TIER2_HAZARD_CATEGORIES.filter(item => item.classes.some(name => classes.includes(name))).map(item =>
    item.label === 'Pyrophoric (liquid or solid)' && physicalState === 'gas' ? 'Pyrophoric gas' : item.label
  )

/** Problems with a chemical's Tier II and training fields. Mirrors forge_chemical_reporting_problems (less the company course check). */
export const reportingProblems = (input: { density_lb_per_gal?: number | string | null; specific_gravity?: number | string | null; ehs?: boolean | null; ehs_tpq_lb?: number | string | null }) => {
  const problems: string[] = []
  const density = num(input.density_lb_per_gal)
  const sg = num(input.specific_gravity)
  const tpq = num(input.ehs_tpq_lb)

  if (density !== null && (density <= 0 || density > 30)) problems.push('The density must be more than 0 and at most 30 lb/gal.')
  if (sg !== null && (sg <= 0 || sg > 25)) problems.push('The specific gravity must be more than 0 and at most 25.')
  if (tpq !== null && (tpq <= 0 || tpq > 10000)) problems.push('The threshold planning quantity must be 1 to 10,000 lb.')
  if (tpq !== null && !input.ehs) problems.push('Mark it an extremely hazardous substance before giving its threshold planning quantity.')

  return problems
}

/** "3 people at Main Plant lack HazCom." Mirrors the training lines of forge_chemical_standing. */
export const trainingGapLine = (count: number, locationName: string, courseTitle: string) =>
  `${count} ${count === 1 ? 'person' : 'people'} at ${locationName} ${count === 1 ? 'lacks' : 'lack'} ${courseTitle}.`
