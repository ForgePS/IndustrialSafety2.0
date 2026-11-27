/**
 * Import Center rules (port slice 23), shared by the pages and the server adapters and mirrored by
 * supabase/migrations/20261130110000_s23_import_center.sql.
 *
 * A file is parsed (parseCsv), its headers mapped to an import type's fields (mapImportHeaders, with each field's
 * aliases, including 1.0's column names), each row cleaned and checked (mapImportRow), matched against existing records
 * by the type's match keys (importMatchKeys), then staged. The database keeps the job's state machine
 * (IMPORT_TRANSITIONS mirrors it) and the rollback window.
 */

import { parseCsv, parseDateText } from './forgeFleetImportRules.ts'

export { parseCsv }

export const IMPORT_TYPES = ['personnel', 'locations', 'departments', 'positions', 'training_completions', 'vehicles', 'chemicals', 'chemical_containers'] as const
export type ImportType = (typeof IMPORT_TYPES)[number]

export const IMPORT_TYPE_LABELS: Record<ImportType, string> = {
  personnel: 'Personnel',
  locations: 'Locations',
  departments: 'Departments',
  positions: 'Positions',
  training_completions: 'Training records',
  vehicles: 'Fleet vehicles',
  chemicals: 'Chemicals (catalog)',
  chemical_containers: 'Chemical containers (inventory)'
}

/**
 * The permission a person needs, company-wide, on the target records, on top of imports.run. These are the keys the
 * app's own forms check (forge_permission_registry): creating people, configuring the personnel structure (departments
 * and positions), company settings (locations have no permission of their own), recording training, adding vehicles,
 * managing the chemical catalog and keeping the inventory.
 */
export const IMPORT_TYPE_PERMISSION: Record<ImportType, string> = {
  personnel: 'personnel.create',
  locations: 'tenant.settings.manage',
  departments: 'personnel.configure',
  positions: 'personnel.configure',
  training_completions: 'training.record_completion',
  vehicles: 'fleet.create',
  chemicals: 'chemicals.manage',
  chemical_containers: 'chemicals.inventory'
}

/** Where updating existing records needs another permission than creating them (duplicate mode "update"). */
export const IMPORT_UPDATE_PERMISSION: Partial<Record<ImportType, string>> = {
  personnel: 'personnel.edit',
  vehicles: 'fleet.edit'
}

/** The table each import type writes. */
export const IMPORT_TARGET_TABLE: Record<ImportType, string> = {
  personnel: 'forge_personnel',
  locations: 'locations',
  departments: 'forge_departments',
  positions: 'forge_positions',
  training_completions: 'forge_training_completions',
  vehicles: 'forge_fleet_vehicles',
  chemicals: 'forge_chemicals',
  chemical_containers: 'forge_chemical_containers'
}

/** Import types that take a default location for rows that name none. */
export const DEFAULT_LOCATION_TYPES: readonly ImportType[] = ['personnel', 'departments', 'chemical_containers']

export type ImportFieldKind = 'text' | 'long' | 'date' | 'number' | 'bool' | 'email' | 'list' | 'enum'

export type ImportField = {
  key: string
  label: string
  kind: ImportFieldKind
  required?: boolean
  max?: number
  options?: readonly string[]

  /** Header spellings that map to this field (compared lower-case with spaces, dashes and underscores removed). */
  aliases?: string[]
  hint?: string
}

const f = (key: string, label: string, kind: ImportFieldKind, extra: Partial<ImportField> = {}): ImportField => ({ key, label, kind, max: kind === 'long' ? 4000 : 200, ...extra })

export const IMPORT_FIELDS: Record<Exclude<ImportType, 'vehicles'>, ImportField[]> = {
  personnel: [
    f('first_name', 'First name', 'text', { required: true, max: 100, aliases: ['first', 'firstname', 'givenname', 'fname'] }),
    f('last_name', 'Last name', 'text', { required: true, max: 100, aliases: ['last', 'lastname', 'surname', 'familyname', 'lname'] }),
    f('employee_number', 'Employee number', 'text', { max: 64, aliases: ['employeeid', 'employeeno', 'empno', 'empid', 'badge', 'badgenumber', 'employeenumber', 'payrollid'] }),
    f('email', 'Email', 'email', { max: 254, aliases: ['emailaddress', 'workemail', 'mail'] }),
    f('phone', 'Phone', 'text', { max: 40, aliases: ['phonenumber', 'mobile', 'cell', 'telephone'] }),
    f('job_title', 'Job title', 'text', { max: 150, aliases: ['title', 'jobtitle', 'role'] }),
    f('employment_status', 'Employment status', 'enum', { options: ['active', 'inactive', 'leave', 'terminated'], aliases: ['status', 'employmentstatus'] }),
    f('employment_type', 'Employment type', 'text', { max: 64, aliases: ['employmenttype', 'type', 'worktype'], hint: 'For example full-time, part-time or seasonal.' }),
    f('hire_date', 'Hire date', 'date', { aliases: ['hired', 'hiredate', 'startdate', 'datehired'] }),
    f('location', 'Location', 'text', { aliases: ['site', 'sitename', 'sitecode', 'location', 'locationcode', 'facility', 'plant'], hint: 'Location name or code.' }),
    f('department', 'Department', 'text', { aliases: ['department', 'dept', 'departmentname'] }),
    f('position', 'Position', 'text', { aliases: ['position', 'positionname'] }),
    f('supervisor_email', 'Supervisor email', 'email', { aliases: ['supervisor', 'supervisoremail', 'manageremail', 'manager'] })
  ],
  locations: [
    f('name', 'Name', 'text', { required: true, max: 150, aliases: ['sitename', 'locationname', 'site', 'facility'] }),
    f('code', 'Code', 'text', { max: 32, aliases: ['sitecode', 'locationcode', 'shortcode'] }),
    f('address', 'Address', 'text', { max: 300, aliases: ['street', 'address1', 'streetaddress'] }),
    f('city', 'City', 'text', { max: 100 }),
    f('region', 'State or region', 'text', { max: 100, aliases: ['state', 'province', 'stateprovince'] }),
    f('postal_code', 'Postal code', 'text', { max: 20, aliases: ['zip', 'zipcode', 'postcode'] }),
    f('country_code', 'Country', 'text', { max: 100, aliases: ['country'], hint: 'Two-letter code, for example US.' })
  ],
  departments: [
    f('name', 'Name', 'text', { required: true, max: 150, aliases: ['department', 'departmentname'] }),
    f('code', 'Code', 'text', { max: 32, aliases: ['departmentcode'] }),
    f('location', 'Location', 'text', { aliases: ['site', 'sitecode', 'locationcode'], hint: 'Leave blank for a company-wide department.' })
  ],
  positions: [
    f('name', 'Name', 'text', { required: true, max: 150, aliases: ['position', 'positionname', 'title'] }),
    f('code', 'Code', 'text', { max: 32, aliases: ['positioncode'] }),
    f('department', 'Department', 'text', { aliases: ['dept', 'departmentname'] })
  ],
  training_completions: [
    f('employee_number', 'Employee number', 'text', { aliases: ['employeeid', 'employeeno', 'empno', 'badge'] }),
    f('email', 'Email', 'email', { aliases: ['emailaddress', 'employeeemail'] }),
    f('course', 'Course', 'text', { required: true, aliases: ['coursename', 'coursecode', 'training', 'trainingname', 'class'] }),
    f('completed_at', 'Completed on', 'date', { required: true, aliases: ['completed', 'completiondate', 'completedon', 'date', 'trainingdate'] }),
    f('expires_at', 'Expires on', 'date', { aliases: ['expires', 'expiration', 'expirationdate', 'expiry', 'expirydate', 'due', 'duedate'] }),
    f('hours', 'Hours', 'number', { aliases: ['duration', 'credithours'] }),
    f('score', 'Score', 'number', { aliases: ['grade', 'percent'] }),
    f('result', 'Result', 'enum', { options: ['passed', 'failed', 'attended'], aliases: ['outcome', 'passfail'] }),
    f('instructor', 'Instructor', 'text', { max: 150, aliases: ['trainer', 'taughtby'] }),
    f('certificate_number', 'Certificate number', 'text', { max: 100, aliases: ['certificate', 'certno', 'cardnumber'] })
  ],
  chemicals: [
    f('product_name', 'Product name', 'text', { required: true, max: 300, aliases: ['name', 'product', 'chemical', 'chemicalname', 'productname', 'tradename'] }),
    f('manufacturer', 'Manufacturer', 'text', { max: 200, aliases: ['supplier', 'vendor', 'mfr', 'maker'] }),
    f('product_code', 'Product code', 'text', { max: 100, aliases: ['productcode', 'sku', 'partnumber', 'itemnumber'] }),
    f('intended_use', 'Intended use', 'long', { aliases: ['use', 'intendeduse', 'purpose', 'applicationmethod'] }),
    f('signal_word', 'Signal word', 'enum', { options: ['danger', 'warning', 'none'], aliases: ['signalword', 'signal'] }),
    f('ppe', 'PPE', 'list', { aliases: ['ppe', 'pperequired', 'ppe_required', 'protectiveequipment'], hint: 'Separate items with ; or |.' }),
    f('conditions', 'Conditions of use', 'long', { aliases: ['concentration', 'contacttime', 'conditions', 'restrictions', 'restrictedareas'], hint: '1.0 concentration, contact time and restricted areas land here.' }),
    f('approved_locations', 'Approved locations', 'list', { aliases: ['approvedareas', 'approvedlocations', 'approvedsites'], hint: 'Location names or codes; the chemical is restricted to them.' }),
    f('sds_url', 'SDS link', 'text', { max: 2000, aliases: ['sds', 'sdsurl', 'sdslink', 'msds'] }),
    f('sds_revision_date', 'SDS revision date', 'date', { aliases: ['sdsdate', 'sdsrevision', 'revisiondate'] }),
    f('status', 'Status', 'enum', { options: ['approved', 'restricted', 'requested', 'discontinued'], aliases: ['status', 'approvalstatus'] })
  ],
  chemical_containers: [
    f('product_name', 'Product name', 'text', { required: true, aliases: ['name', 'product', 'chemical', 'chemicalname'] }),
    f('manufacturer', 'Manufacturer', 'text', { aliases: ['supplier', 'vendor'] }),
    f('location', 'Location', 'text', { required: true, aliases: ['site', 'sitecode', 'locationcode'] }),
    f('area', 'Storage area', 'text', { required: true, max: 200, aliases: ['storagelocation', 'storagearea', 'room', 'area'] }),
    f('storage_type', 'Storage type', 'enum', {
      options: ['flammable_cabinet', 'corrosive_cabinet', 'general_cabinet', 'shelf', 'inside_storage_room', 'outdoor', 'gas_cage', 'other'],
      aliases: ['storagetype', 'cabinet']
    }),
    f('container_count', 'Count', 'number', { aliases: ['count', 'qty', 'quantity', 'containers', 'onhand'] }),
    f('size', 'Size', 'number', { required: true, aliases: ['containersize', 'volume'] }),
    f('unit', 'Unit', 'enum', { required: true, options: ['ml', 'l', 'fl_oz', 'qt', 'gal', 'g', 'kg', 'oz', 'lb'], aliases: ['uom', 'units'] }),
    f('lot_number', 'Lot', 'text', { max: 120, aliases: ['lot', 'lotnumber', 'batch'] }),
    f('expires_on', 'Expires on', 'date', { aliases: ['expirationdate', 'expiration', 'expiry', 'expires'] }),
    f('received_on', 'Received on', 'date', { aliases: ['received', 'receiveddate', 'datereceived'] })
  ]
}

export const fieldsFor = (type: ImportType): ImportField[] => (type === 'vehicles' ? [] : IMPORT_FIELDS[type])

export const headerToken = (header: string) =>
  header
    .replace(/^﻿/, '')
    .trim()
    .toLowerCase()
    .replace(/[\s_\-./()#]+/g, '')

/**
 * Map headers to field keys. A saved mapping (profile) wins, then an exact key or label, then an alias. A field is
 * mapped from one column only; later duplicates are left unmapped.
 */
export const mapImportHeaders = (type: ImportType, headers: string[], saved: Record<string, string | null> = {}) => {
  const fields = fieldsFor(type)
  const byToken = new Map<string, string>()

  for (const field of fields) {
    for (const token of [field.key, field.label, ...(field.aliases ?? [])].map(headerToken)) {
      if (!byToken.has(token)) byToken.set(token, field.key)
    }
  }

  const used = new Set<string>()
  const mapping: Record<string, string | null> = {}

  for (const header of headers) {
    const fromSaved = Object.prototype.hasOwnProperty.call(saved, header) ? saved[header] : undefined
    const key = fromSaved !== undefined ? fromSaved : (byToken.get(headerToken(header)) ?? null)

    mapping[header] = key && fields.some(field => field.key === key) && !used.has(key) ? key : null
    if (mapping[header]) used.add(mapping[header] as string)
  }

  const missing = fields.filter(field => field.required && !used.has(field.key)).map(field => field.label)

  return { mapping, missing, unmapped: headers.filter(header => header.trim() && !mapping[header]) }
}

/** Problems with a mapping as a whole (before any row is read). */
export const mappingProblems = (type: ImportType, mapping: Record<string, string | null>) => {
  const fields = fieldsFor(type)
  const keys = Object.values(mapping).filter(Boolean) as string[]
  const problems: string[] = []

  for (const field of fields) {
    if (field.required && !keys.includes(field.key)) problems.push(`Map a column to ${field.label}.`)
  }

  const seen = new Set<string>()

  for (const key of keys) {
    const label = fields.find(field => field.key === key)?.label ?? key

    if (seen.has(key)) problems.push(`${label} is mapped from more than one column.`)
    seen.add(key)
  }

  if (type === 'training_completions' && !keys.includes('employee_number') && !keys.includes('email')) {
    problems.push('Map a column to Employee number or Email so each record finds its person.')
  }

  return problems
}

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/
const truthy = new Set(['y', 'yes', 'true', '1', 'x'])
const falsy = new Set(['n', 'no', 'false', '0', ''])

const enumValue = (value: string, options: readonly string[]) => {
  const token = value.trim().toLowerCase().replace(/[\s-]+/g, '_')
  const aliases: Record<string, string> = { pass: 'passed', fail: 'failed', complete: 'passed', completed: 'passed', loa: 'leave', on_leave: 'leave', term: 'terminated', 'fl.oz': 'fl_oz', floz: 'fl_oz', liter: 'l', liters: 'l', litre: 'l', gallon: 'gal', gallons: 'gal', quart: 'qt', quarts: 'qt', pound: 'lb', pounds: 'lb', lbs: 'lb', milliliter: 'ml', milliliters: 'ml', kilogram: 'kg', kilograms: 'kg', gram: 'g', grams: 'g', ounce: 'oz', ounces: 'oz', flammable: 'flammable_cabinet', corrosive: 'corrosive_cabinet', cabinet: 'general_cabinet', room: 'inside_storage_room', storage_room: 'inside_storage_room', shelf_storage: 'shelf', active: 'active', inactive: 'inactive' }
  const resolved = options.includes(token) ? token : aliases[token]

  return resolved && options.includes(resolved) ? resolved : null
}

/** A 1.0 JSON array cell ('["Goggles","Gloves"]') or a ; | , separated list. */
export const parseListCell = (value: string): string[] => {
  const text = value.trim()

  if (!text) return []

  if (text.startsWith('[')) {
    try {
      const parsed = JSON.parse(text)

      if (Array.isArray(parsed)) return parsed.map(item => String(item).trim()).filter(Boolean)
    } catch {
      // fall through to the separators
    }
  }

  return text
    .split(/[;|]|,(?=\s*\S)/)
    .map(item => item.trim())
    .filter(Boolean)
}

export type MappedImportRow = {
  rowNumber: number
  raw: Record<string, string>
  mapped: Record<string, unknown>
  problems: string[]
  warnings: string[]
}

/** Clean one data row with the mapping. rowNumber is the line in the file (the header is line 1). */
export const mapImportRow = (type: ImportType, headers: string[], cells: string[], mapping: Record<string, string | null>, rowNumber: number): MappedImportRow => {
  const fields = fieldsFor(type)
  const raw: Record<string, string> = {}
  const mapped: Record<string, unknown> = {}
  const problems: string[] = []
  const warnings: string[] = []

  headers.forEach((header, index) => {
    raw[header] = (cells[index] ?? '').trim()
  })

  for (const [header, key] of Object.entries(mapping)) {
    if (!key) continue
    const field = fields.find(item => item.key === key)

    if (!field) continue
    const value = raw[header] ?? ''

    if (!value) continue

    if (field.kind === 'date') {
      const iso = parseDateText(value)

      if (iso) mapped[key] = iso
      else problems.push(`${field.label} "${value}" isn't a date.`)
    } else if (field.kind === 'number') {
      const number = Number(value.replace(/,/g, ''))

      if (Number.isFinite(number) && number >= 0) mapped[key] = number
      else problems.push(`${field.label} "${value}" isn't a number.`)
    } else if (field.kind === 'bool') {
      const token = value.toLowerCase()

      if (truthy.has(token)) mapped[key] = true
      else if (falsy.has(token)) mapped[key] = false
      else problems.push(`${field.label} "${value}" should be yes or no.`)
    } else if (field.kind === 'email') {
      if (EMAIL.test(value)) mapped[key] = value.toLowerCase()
      else problems.push(`${field.label} "${value}" isn't an email address.`)
    } else if (field.kind === 'enum') {
      const resolved = enumValue(value, field.options ?? [])

      if (resolved) mapped[key] = resolved
      else problems.push(`${field.label} "${value}" isn't one of: ${(field.options ?? []).join(', ')}.`)
    } else if (field.kind === 'list') {
      mapped[key] = parseListCell(value)
    } else {
      if (field.max && value.length > field.max) problems.push(`${field.label} is longer than ${field.max} characters.`)
      else mapped[key] = value
    }
  }

  for (const field of fields) {
    if (field.required && (mapped[field.key] === undefined || mapped[field.key] === '')) {
      if (!problems.some(problem => problem.startsWith(field.label + ' '))) problems.push(`${field.label} is required.`)
    }
  }

  if (type === 'training_completions') {
    if (!mapped.employee_number && !mapped.email) problems.push('Give the employee number or email of the person trained.')
    if (mapped.expires_at && mapped.completed_at && String(mapped.expires_at) < String(mapped.completed_at)) problems.push('Expires on is before Completed on.')
    if (typeof mapped.score === 'number' && mapped.score > 100) problems.push('Score is a percentage (0–100).')
  }

  if (type === 'locations' && mapped.country_code) {
    const code = String(mapped.country_code).toUpperCase()

    if (/^[A-Z]{2}$/.test(code)) mapped.country_code = code
    else problems.push('Country should be a two-letter code, for example US.')
  }

  if (type === 'chemical_containers') {
    if (mapped.container_count === undefined) mapped.container_count = 1
    else if (!Number.isInteger(mapped.container_count)) problems.push('Count must be a whole number.')
    if (mapped.size === 0) problems.push('Size must be more than 0.')
    if (mapped.expires_on && mapped.received_on && String(mapped.expires_on) < String(mapped.received_on)) warnings.push('Expires on is before Received on.')
  }

  if (type === 'chemicals') {
    if (mapped.sds_url && !/^https?:\/\//i.test(String(mapped.sds_url))) {
      warnings.push('The SDS link isn\'t a web address, so no SDS is added; attach the sheet on the chemical page.')
      delete mapped.sds_url
    }

    if (mapped.sds_url && !mapped.sds_revision_date) warnings.push('The SDS link has no revision date; today is used.')
  }

  if (type === 'personnel' && !mapped.employee_number && !mapped.email) {
    warnings.push('No employee number or email, so this person can\'t be matched to an existing record and is always created.')
  }

  return { rowNumber, raw, mapped, problems, warnings }
}

const norm = (value: unknown) =>
  String(value ?? '')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, ' ')

/**
 * The keys a row is matched on, most specific first; an existing record matches when it shares any key.
 * Empty parts drop the key.
 */
export const importMatchKeys = (type: ImportType, row: Record<string, unknown>): string[] => {
  const keys: (string | null)[] = []

  switch (type) {
    case 'personnel':
      keys.push(row.employee_number ? `emp:${norm(row.employee_number)}` : null, row.email ? `email:${norm(row.email)}` : null)
      break
    case 'locations':
      keys.push(row.code ? `code:${norm(row.code)}` : null, row.name ? `name:${norm(row.name)}` : null)
      break
    case 'departments':
      keys.push(row.name ? `name:${norm(row.name)}@${norm(row.location_id ?? row.location)}` : null)
      break
    case 'positions':
      keys.push(row.name ? `name:${norm(row.name)}@${norm(row.department_id ?? row.department)}` : null)
      break
    case 'training_completions':
      keys.push(row.personnel_id && row.course_id && row.completed_at ? `tc:${row.personnel_id}:${row.course_id}:${String(row.completed_at).slice(0, 10)}` : null)
      break
    case 'chemicals':

    case 'chemical_containers': {
      const product = row.product_name ? `chem:${norm(row.product_name)}|${norm(row.manufacturer)}` : null

      keys.push(type === 'chemicals' ? product : product && row.location_id && row.area ? `${product}@${row.location_id}/${norm(row.area)}/${norm(row.lot_number)}` : null)
      break
    }

    case 'vehicles':
      keys.push(row.vin ? `vin:${norm(row.vin)}` : null, row.unit_number ? `unit:${norm(row.unit_number)}` : null)
      break
  }

  return keys.filter(Boolean) as string[]
}

/** Rows later in the file that repeat an earlier row's key are problems (the file disagrees with itself). */
export const inFileDuplicates = (type: ImportType, rows: { rowNumber: number; mapped: Record<string, unknown> }[]) => {
  const firstSeen = new Map<string, number>()
  const result = new Map<number, string>()

  for (const row of rows) {
    for (const key of importMatchKeys(type, row.mapped)) {
      const earlier = firstSeen.get(key)

      if (earlier !== undefined && !result.has(row.rowNumber)) result.set(row.rowNumber, `Repeats row ${earlier} of the file.`)
      if (earlier === undefined) firstSeen.set(key, row.rowNumber)
    }
  }

  return result
}

export type DuplicateMode = 'skip' | 'update'

/** The planned operation for a valid row given whether it matched an existing record. */
export const plannedOperation = (matched: boolean, mode: DuplicateMode, type: ImportType): 'create' | 'update' | 'skip' => {
  if (!matched) return 'create'
  if (type === 'training_completions') return 'skip' // a completion is a fact; the same one twice is not an update

  return mode === 'update' ? 'update' : 'skip'
}

/** Only the fields the row actually gives are written on update; empty cells never clear a value. */
export const updatePatch = (existing: Record<string, unknown>, incoming: Record<string, unknown>) => {
  const patch: Record<string, unknown> = {}

  for (const [key, value] of Object.entries(incoming)) {
    if (value === undefined || value === null || value === '') continue
    if (Array.isArray(value) && value.length === 0) continue
    if (JSON.stringify(existing[key] ?? null) !== JSON.stringify(value)) patch[key] = value
  }

  return patch
}

// ---------------------------------------------------------------------------
// Job state machine (mirror of forge_import_transition and friends)
// ---------------------------------------------------------------------------

export const IMPORT_STATUSES = [
  'uploaded',
  'validated',
  'awaiting_approval',
  'approved',
  'running',
  'completed',
  'completed_with_errors',
  'failed',
  'rolling_back',
  'rolled_back',
  'partially_rolled_back',
  'canceled',
  'quarantined'
] as const
export type ImportStatus = (typeof IMPORT_STATUSES)[number]

export const IMPORT_STATUS_LABELS: Record<ImportStatus, string> = {
  uploaded: 'Uploaded',
  validated: 'Ready to run',
  awaiting_approval: 'Waiting for approval',
  approved: 'Approved',
  running: 'Running',
  completed: 'Completed',
  completed_with_errors: 'Completed with errors',
  failed: 'Failed',
  rolling_back: 'Rolling back',
  rolled_back: 'Rolled back',
  partially_rolled_back: 'Partly rolled back',
  canceled: 'Canceled',
  quarantined: 'Quarantined'
}

/** Port slice 23c: the malware scan verdict kept on the job. 'overridden' is a 'failed' scan a manager released. */
export const SCAN_VERDICTS = ['clean', 'infected', 'suspicious', 'failed', 'overridden'] as const
export type ScanVerdictLabel = (typeof SCAN_VERDICTS)[number]

export const SCAN_VERDICT_LABELS: Record<ScanVerdictLabel, string> = {
  clean: 'Clean',
  infected: 'Infected',
  suspicious: 'Suspicious',
  failed: 'Waiting for a scan review',
  overridden: 'Released after review'
}

/** A job whose file may be mapped and run (the database refuses the rest). */
export const scanPassed = (verdict: string | null | undefined) => verdict === 'clean' || verdict === 'overridden'

export type ImportAction = 'validate' | 'submit' | 'approve' | 'reject' | 'start' | 'finish' | 'fail' | 'cancel' | 'rollback'

export const IMPORT_TRANSITIONS: Record<ImportAction, readonly ImportStatus[]> = {
  validate: ['uploaded', 'validated', 'awaiting_approval'],
  submit: ['validated'],
  approve: ['awaiting_approval'],
  reject: ['awaiting_approval'],
  start: ['validated', 'approved', 'running'],
  finish: ['running'],
  fail: ['running'],
  cancel: ['uploaded', 'validated', 'awaiting_approval', 'approved'],
  rollback: ['completed', 'completed_with_errors']
}

export type ImportJobLike = {
  status: ImportStatus
  needs_approval?: boolean
  created_by?: string | null
  completed_at?: string | null
  to_create?: number
  to_update?: number
}

export const DEFAULT_IMPORT_SETTINGS = { approval_row_threshold: 100, rollback_days: 30, max_rows: 5000 }
export type ImportSettings = typeof DEFAULT_IMPORT_SETTINGS

export const needsApproval = (toApply: number, settings: ImportSettings = DEFAULT_IMPORT_SETTINGS) => toApply >= settings.approval_row_threshold

export const rollbackOpen = (job: Pick<ImportJobLike, 'status' | 'completed_at'>, settings: ImportSettings = DEFAULT_IMPORT_SETTINGS, now = new Date()) => {
  if (!IMPORT_TRANSITIONS.rollback.includes(job.status) || !job.completed_at) return false

  return now.getTime() - Date.parse(job.completed_at) <= settings.rollback_days * 86400_000
}

/** Why an action can't be taken right now (null when it can), in the database's words. */
export const importActionProblem = (job: ImportJobLike, action: ImportAction, actorId: string | null, settings: ImportSettings = DEFAULT_IMPORT_SETTINGS, now = new Date()): string | null => {
  if (!IMPORT_TRANSITIONS[action].includes(job.status)) return `This import is ${IMPORT_STATUS_LABELS[job.status].toLowerCase()}.`
  if (action === 'submit' && !job.needs_approval) return 'This import is small enough to run without approval.'
  if (action === 'approve' && actorId && job.created_by === actorId) return 'Someone other than the person who uploaded the file must approve it.'
  if (action === 'start' && job.status === 'validated' && job.needs_approval) return 'This import needs approval before it runs.'
  if (action === 'start' && job.status !== 'running' && (job.to_create ?? 0) + (job.to_update ?? 0) === 0) return 'There is nothing to import: every row has problems or is skipped.'
  if (action === 'rollback' && !rollbackOpen(job, settings, now)) return `This import finished more than ${settings.rollback_days} days ago; it can no longer be rolled back.`

  return null
}

export const importSettingsProblems = (settings: Partial<ImportSettings>) => {
  const problems: string[] = []

  const check = (value: unknown, min: number, max: number, label: string) => {
    if (!Number.isInteger(value) || (value as number) < min || (value as number) > max) problems.push(`${label} must be a whole number from ${min} to ${max}.`)
  }

  check(settings.approval_row_threshold, 1, 100000, 'Approval threshold')
  check(settings.rollback_days, 0, 365, 'Rollback window')
  check(settings.max_rows, 1, 50000, 'Largest file')

  return problems
}

/** A CSV template for a type: the field labels as headers. */
export const importTemplateHeaders = (type: ImportType) => fieldsFor(type).map(field => field.label)

/** "1 row", "3 rows". */
export const rowsLabel = (count: number) => `${count} ${count === 1 ? 'row' : 'rows'}`

// ---------------------------------------------------------------------------
// Adapter helpers (pure)
// ---------------------------------------------------------------------------

const PPE_WORDS: [RegExp, string][] = [
  [/scba|self.?contained/, 'scba'],
  [/respirat|mask|n95|papr/, 'respirator'],
  [/goggle/, 'goggles'],
  [/face.?shield|faceshield/, 'face_shield'],
  [/glass|spectacle/, 'safety_glasses'],
  [/(chemical|nitrile|neoprene|butyl|pvc|rubber|viton).*glove|glove.*(chemical|nitrile|neoprene|butyl|pvc|rubber|viton)/, 'chemical_gloves'],
  [/glove/, 'gloves'],
  [/apron/, 'apron'],
  [/coverall|tyvek|suit/, 'coveralls'],
  [/boot/, 'boots'],
  [/hearing|ear.?(plug|muff)/, 'hearing']
]

/** 1.0 free-text PPE ("Nitrile gloves", "Goggles") → the catalog's PPE keys; what isn't recognised is returned too. */
export const ppeKeys = (items: string[]) => {
  const keys: string[] = []
  const unknown: string[] = []

  for (const item of items) {
    const text = item.trim().toLowerCase()
    const match = PPE_WORDS.find(([pattern]) => pattern.test(text))

    if (!match) unknown.push(item)
    else if (!keys.includes(match[1])) keys.push(match[1])
  }

  return { keys, unknown }
}

/** The container units as the database spells them. */
export const containerUnit = (unit: string) => (unit === 'ml' ? 'mL' : unit === 'l' ? 'L' : unit)

/** A short name for a row, for the preview and results. */
export const importRowLabel = (type: ImportType, mapped: Record<string, unknown>, rowNumber: number) => {
  const text = (value: unknown) => (value === undefined || value === null ? '' : String(value).trim())
  let label = ''

  switch (type) {
    case 'personnel':
      label = [`${text(mapped.first_name)} ${text(mapped.last_name)}`.trim(), text(mapped.employee_number) || text(mapped.email)].filter(Boolean).join(' · ')
      break
    case 'training_completions':
      label = [text(mapped.employee_number) || text(mapped.email), text(mapped.course), text(mapped.completed_at)].filter(Boolean).join(' · ')
      break
    case 'chemicals':
      label = [text(mapped.product_name), text(mapped.manufacturer)].filter(Boolean).join(' · ')
      break
    case 'chemical_containers':
      label = [text(mapped.product_name), text(mapped.location), text(mapped.area)].filter(Boolean).join(' · ')
      break
    case 'vehicles':
      label = [text(mapped.unit_number) && `Unit ${text(mapped.unit_number)}`, text(mapped.vin), [text(mapped.year), text(mapped.make), text(mapped.model)].filter(Boolean).join(' ')].filter(Boolean).join(' · ')
      break
    default:
      label = [text(mapped.name), text(mapped.code)].filter(Boolean).join(' · ')
  }

  return label || `Row ${rowNumber}`
}

export const ROW_STATUS_LABELS: Record<string, string> = {
  staged: 'Ready',
  invalid: 'Has problems',
  pending: 'Waiting',
  created: 'Created',
  updated: 'Updated',
  skipped: 'Skipped',
  failed: 'Failed',
  rolled_back: 'Rolled back',
  rollback_refused: 'Kept'
}

export const OPERATION_LABELS: Record<string, string> = { create: 'Create', update: 'Update', skip: 'Skip' }

/** Two values the same for rollback purposes (dates, numbers and arrays as the database returns them). */
export const sameValue = (a: unknown, b: unknown) => {
  const norm = (value: unknown): string => {
    if (value === undefined || value === null || value === '') return 'null'
    if (Array.isArray(value)) return JSON.stringify(value.map(item => String(item)))
    if (typeof value === 'number' || typeof value === 'boolean') return String(value)
    if (typeof value === 'object') return JSON.stringify(value)
    const textValue = String(value)

    if (/^-?\d+(\.\d+)?$/.test(textValue)) return String(Number(textValue))

    return textValue
  }

  return norm(a) === norm(b)
}

/** The fields of a record that changed since an import wrote it (rollback refuses to overwrite them). */
export const changedSince = (current: Record<string, unknown>, after: Record<string, unknown>, keys: string[]) => keys.filter(key => !sameValue(current[key], after[key]))
