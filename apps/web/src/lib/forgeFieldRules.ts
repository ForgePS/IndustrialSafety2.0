import { fieldFormHrefFor } from './forgeFieldFormsRules.ts'
import { fieldModuleScanLink } from './forgeFieldModuleRules.ts'

/**
 * Field slice F1 (docs/PORT_F1_FIELD_SHELL.md): the rules of the Field app's frame, Home and My Work. Pure, so the
 * tests can load them without a server.
 */

export const FIELD_ACCESS = 'field.access'

/** Where the Field app starts, and the cookies it keeps. */
export const FIELD_HOME = '/field'
export const FIELD_LOCATION_COOKIE = 'forge-field-location'

export type FieldTab = { key: 'home' | 'work' | 'scan' | 'report' | 'me'; label: string; href: string }

/** Decision 6 of the plan: Home | My Work | Scan | Report | Me, with alerts on the bell. */
export const FIELD_TABS: FieldTab[] = [
  { key: 'home', label: 'Home', href: '/field' },
  { key: 'work', label: 'My Work', href: '/field/work' },
  { key: 'scan', label: 'Scan', href: '/field/scan' },
  { key: 'report', label: 'Report', href: '/field/report' },
  { key: 'me', label: 'Me', href: '/field/me' }
]

/** The tab a path belongs to; alerts and anything unknown light none. */
export const activeFieldTab = (pathname: string): FieldTab['key'] | null => {
  const path = pathname.replace(/\/+$/, '') || '/'

  if (path === FIELD_HOME) return 'home'

  for (const tab of FIELD_TABS) if (tab.key !== 'home' && (path === tab.href || path.startsWith(tab.href + '/'))) return tab.key

  // F2: a scanned code's pages, equipment and locations are reached by scanning.
  if (/^(\/scan|\/field\/equipment|\/field\/location)(\/|$)/.test(path)) return 'scan'

  return null
}

/**
 * A screen the Field app links to. It shows only when the company has the module and the person may open it (the
 * module's menu entry is visible to them: `moduleRoute`), and when they hold `permission` if one is named.
 * `href` is a desktop page until the slice that builds its Field screen.
 */
export type FieldLink = { key: string; label: string; description?: string; href: string; moduleRoute: string | null; permission?: string }

export const FIELD_QUICK_ACTIONS: FieldLink[] = [
  { key: 'report', label: 'Report', description: 'Incident, observation or problem', href: '/field/report', moduleRoute: null },
  { key: 'scan', label: 'Scan a QR code', description: 'Equipment, location or form', href: '/field/scan', moduleRoute: null },
  { key: 'inspect', label: 'Inspections', description: 'Start, continue or review', href: '/field/inspections', moduleRoute: '/inspections', permission: 'inspections.view' },
  { key: 'actions', label: 'My corrective actions', href: '/field/actions', moduleRoute: '/corrective-actions', permission: 'corrective_actions.view' },
  { key: 'loto', label: 'LOTO', description: 'Procedures and lockouts', href: '/field/loto', moduleRoute: '/loto', permission: 'loto.view' },
  { key: 'jsa', label: 'JSAs', description: 'Read, sign, stop work', href: '/field/jsa', moduleRoute: '/jsas' },
  { key: 'forms', label: 'Forms', description: 'Fill out a form', href: '/field/forms', moduleRoute: '/forms', permission: 'forms.submit' },
  { key: 'training', label: 'My training', href: '/field/training', moduleRoute: '/my-training', permission: 'my_training.view' },
  { key: 'permits', label: 'Permits', description: "Today's work permits", href: '/field/permits', moduleRoute: '/permits' },
  { key: 'sanitation', label: 'Sanitation', href: '/field/sanitation', moduleRoute: '/sanitation' },
  { key: 'sds', label: 'SDS / chemicals', href: '/field/sds', moduleRoute: '/chemicals' },
  { key: 'supplies', label: 'Safety supplies', href: '/field/supplies', moduleRoute: null, permission: 'supplies.request' },
  { key: 'fleet', label: 'Fleet / DVIR', href: '/field/fleet', moduleRoute: '/fleet' },
  { key: 'forklifts', label: 'Forklifts', href: '/field/forklifts', moduleRoute: '/forklifts' },
  { key: 'cranes', label: 'Cranes', description: 'Shift inspections, rigging', href: '/field/cranes', moduleRoute: '/cranes' },
  { key: 'machines', label: 'Machines', description: 'Pre-use inspections', href: '/field/machines', moduleRoute: '/machines' },
  { key: 'warehouse', label: 'Warehouse', description: 'Dock checks, racks', href: '/field/warehouse', moduleRoute: '/warehouse' },
  { key: 'manufacturing', label: 'Production lines', description: 'Startup checks, stops', href: '/field/manufacturing', moduleRoute: '/manufacturing' },
  { key: 'emergency', label: 'Emergency', href: '/field/emergency', moduleRoute: null },
  { key: 'messages', label: 'Messages', href: '/field/messages', moduleRoute: '/messaging' }
]

/** The Report tab's choices. Equipment problems go through the equipment's QR code (slice 10), so the issue lands on it (F7b's screen). */
export const FIELD_REPORT_TYPES: FieldLink[] = [
  { key: 'incident', label: 'Incident or injury', description: 'Someone was hurt, something was damaged, or there was a spill.', href: '/field/report/incident', moduleRoute: '/incidents', permission: 'incidents.create' },
  { key: 'near_miss', label: 'Near miss', description: 'Something almost happened. Nobody was hurt.', href: '/field/report/near-miss', moduleRoute: '/incidents', permission: 'incidents.create' },
  { key: 'hazard', label: 'Hazard', description: 'An unsafe condition that needs fixing. Can be anonymous.', href: '/field/report/hazard', moduleRoute: '/observations', permission: 'observations.create' },
  { key: 'observation', label: 'Safety observation', description: 'An unsafe act, or something done well. Can be anonymous.', href: '/field/report/observation', moduleRoute: '/observations', permission: 'observations.create' },
  { key: 'equipment', label: 'Equipment problem', description: 'Something is broken or unsafe. Scan its QR code or pick it from the list.', href: '/field/report/equipment', moduleRoute: null },
  { key: 'security', label: 'Security', description: 'Theft, trespass, a threat or a broken lock.', href: '/field/report/security', moduleRoute: '/incidents', permission: 'incidents.create' },
  { key: 'action', label: 'Corrective action', description: 'Something that needs fixing, with who and by when.', href: '/corrective-actions/create', moduleRoute: '/corrective-actions', permission: 'corrective_actions.create' }
]

export type FieldAccessView = { moduleRoutes: ReadonlySet<string>; permissions: ReadonlySet<string> }

export const fieldLinkAvailable = (link: FieldLink, view: FieldAccessView) =>
  (link.moduleRoute === null || view.moduleRoutes.has(link.moduleRoute)) && (!link.permission || view.permissions.has(link.permission))

export const availableFieldLinks = (links: FieldLink[], view: FieldAccessView) => links.filter(link => fieldLinkAvailable(link, view))

// ---------------------------------------------------------------------------------------------------------------------
// My Work
// ---------------------------------------------------------------------------------------------------------------------

export type WorkKind = 'task' | 'corrective_action' | 'inspection' | 'training' | 'form' | 'jsa' | 'document'

export const WORK_KIND_LABELS: Record<WorkKind, string> = {
  task: 'Task',
  corrective_action: 'Corrective action',
  inspection: 'Inspection',
  training: 'Training',
  form: 'Form',
  jsa: 'JSA sign-off',
  document: 'Document to read'
}

export type WorkItem = {
  kind: WorkKind
  id: string
  title: string
  detail: string | null

  /** Date only (YYYY-MM-DD), or null when it has none. */
  due: string | null
  href: string
  locationId: string | null
  locationName: string | null
}

export type WorkBucket = 'overdue' | 'today' | 'upcoming' | 'no_date'

export const WORK_BUCKETS: Array<{ key: WorkBucket; label: string }> = [
  { key: 'overdue', label: 'Overdue' },
  { key: 'today', label: 'Today' },
  { key: 'upcoming', label: 'Upcoming' },
  { key: 'no_date', label: 'No due date' }
]

/** Takes the date part of a date or timestamp. Timestamps are read as written (the modules store due dates as the day). */
export const dueDay = (value: string | null | undefined) => {
  const day = value ? String(value).slice(0, 10) : ''

  return /^\d{4}-\d{2}-\d{2}$/.test(day) ? day : null
}

export const workBucket = (item: Pick<WorkItem, 'due'>, todayIso: string): WorkBucket => {
  if (!item.due) return 'no_date'
  if (item.due < todayIso) return 'overdue'
  if (item.due === todayIso) return 'today'

  return 'upcoming'
}

const KIND_ORDER: WorkKind[] = ['inspection', 'jsa', 'corrective_action', 'task', 'form', 'training', 'document']

/** Earliest due first; same day by kind, then title. */
export const compareWork = (a: WorkItem, b: WorkItem) =>
  (a.due || '9999-99-99').localeCompare(b.due || '9999-99-99') || KIND_ORDER.indexOf(a.kind) - KIND_ORDER.indexOf(b.kind) || a.title.localeCompare(b.title) || a.id.localeCompare(b.id)

/** With a location chosen, work at that location and work tied to none; without one, everything. */
export const matchesFieldLocation = (item: Pick<WorkItem, 'locationId'>, locationId: string | null) => !locationId || !item.locationId || item.locationId === locationId

export const groupWork = (items: WorkItem[], todayIso: string) => {
  const groups: Record<WorkBucket, WorkItem[]> = { overdue: [], today: [], upcoming: [], no_date: [] }

  for (const item of [...items].sort(compareWork)) groups[workBucket(item, todayIso)].push(item)

  return groups
}

export const workCounts = (items: WorkItem[], todayIso: string) => {
  const groups = groupWork(items, todayIso)

  return { total: items.length, overdue: groups.overdue.length, today: groups.today.length }
}

/**
 * Whether an inspection assigned to (or done by) the person is one their inspections.view grant opens, the same way
 * getScopedInspections reads the register: own = theirs as inspector; assigned = inspector or assignee; location and
 * division = where it is.
 */
export const inspectionInScope = (
  row: { inspector_user_id?: string | null; assigned_to_user_id?: string | null; location_id?: string | null; division_id?: string | null },
  scope: string | null,
  who: { userId: string; locationIds: readonly string[]; divisionIds: readonly string[] }
) => {
  switch (scope) {
    case 'organization':
      return true
    case 'own':
      return row.inspector_user_id === who.userId
    case 'assigned':
      return row.inspector_user_id === who.userId || row.assigned_to_user_id === who.userId
    case 'location':
      return Boolean(row.location_id && who.locationIds.includes(row.location_id))
    case 'division':
      return Boolean(row.division_id && who.divisionIds.includes(row.division_id))
    default:
      return false
  }
}

/** Open statuses per kind: what still needs the person. */
export const OPEN_TASK_STATUSES = ['open', 'in_progress', 'blocked']
export const OPEN_ACTION_STATUSES = ['open', 'in_progress']
export const OPEN_INSPECTION_STATUSES = ['draft', 'in_progress', 'returned']
export const OPEN_TRAINING_STATUSES = ['assigned', 'in_progress', 'overdue']
export const OPEN_JSA_EXECUTION_STATUSES = ['planned', 'briefing', 'active']

// ---------------------------------------------------------------------------------------------------------------------
// Getting to the Field app
// ---------------------------------------------------------------------------------------------------------------------

/** Phones only: tablets and desktops keep the full site without a prompt. */
export const isPhoneUserAgent = (userAgent: string | null | undefined) => {
  const ua = String(userAgent || '')

  if (/iPad|Tablet/i.test(ua)) return false
  if (/Android/i.test(ua)) return /Mobile/i.test(ua)

  return /iPhone|iPod|Mobile/i.test(ua)
}

/** The dismissal is remembered per person on the device. */
export const fieldBannerKey = (userId: string) => `forge-field-banner-dismissed:${userId}`

/** A chosen location is kept only while it is still one the person can pick. */
export const pickFieldLocation = (cookieValue: string | null | undefined, options: ReadonlyArray<{ id: string }>) =>
  cookieValue && options.some(option => option.id === cookieValue) ? cookieValue : null

// ---------------------------------------------------------------------------------------------------------------------
// Me
// ---------------------------------------------------------------------------------------------------------------------

export type CertificationRow = {
  id: string
  course_id: string
  completed_at: string
  expires_at: string | null
  certificate_number?: string | null
  result?: string | null
  approval_status?: string | null
  forge_training_courses?: { title?: string | null } | null
}

export type CertificationState = 'valid' | 'expiring' | 'expired' | 'no_expiry'

const addDays = (iso: string, days: number) => {
  const date = new Date(`${iso}T00:00:00Z`)

  date.setUTCDate(date.getUTCDate() + days)

  return date.toISOString().slice(0, 10)
}

/**
 * The person's newest passed completion per course, with whether it's still current. Failed and rejected completions
 * don't count; expiring = within 30 days.
 */
export const currentCertifications = (rows: CertificationRow[], todayIso: string) => {
  const newest = new Map<string, CertificationRow>()

  for (const row of rows) {
    if (row.result && !['pass', 'passed', 'complete', 'completed'].includes(String(row.result).toLowerCase())) continue
    if (row.approval_status && ['rejected', 'pending'].includes(String(row.approval_status).toLowerCase())) continue
    const before = newest.get(row.course_id)

    if (!before || String(row.completed_at) > String(before.completed_at)) newest.set(row.course_id, row)
  }

  return [...newest.values()]
    .map(row => {
      const expires = dueDay(row.expires_at)
      const state: CertificationState = !expires ? 'no_expiry' : expires < todayIso ? 'expired' : expires <= addDays(todayIso, 30) ? 'expiring' : 'valid'

      return { id: row.id, title: row.forge_training_courses?.title || 'Training', completed: dueDay(row.completed_at), expires, certificateNumber: row.certificate_number || null, state }
    })
    .sort((a, b) => ['expired', 'expiring', 'valid', 'no_expiry'].indexOf(a.state) - ['expired', 'expiring', 'valid', 'no_expiry'].indexOf(b.state) || a.title.localeCompare(b.title))
}

// ---------------------------------------------------------------------------------------------------------------------
// Scan (F2)
// ---------------------------------------------------------------------------------------------------------------------

type FieldScanAction = { id: string; label: string; description: string; href?: string; locked?: 'identify' | 'sign_in' }

/**
 * Field slice F2: the scan menu as the Field app shows it to a signed-in member. Equipment opens its Field page
 * instead of the full asset record; a location gets its Field overview. Everything else is unchanged.
 */
export const fieldScanActions = <A extends FieldScanAction>(
  actions: A[],
  target: { type: string; id: string; locationId?: string | null; token?: string },
  view: FieldAccessView
): A[] => {
  const mayOpenAssets = view.moduleRoutes.has('/assets') && view.permissions.has('assets_equipment.view')

  // F5: a form QR code or a form linked to the code opens the Field form screen.
  const mayFillForms = view.moduleRoutes.has('/forms') && view.permissions.has('forms.submit')

  const rewritten = actions.map(action =>
    action.id === 'open_record' && target.type === 'asset' && mayOpenAssets
      ? { ...action, label: 'Equipment details', description: 'Status, inspections, open issues and service history.', href: fieldEquipmentPath(target.id) }
      : action.id === 'fill_form' && action.href && mayFillForms
        ? { ...action, description: 'Opens the form here.', href: fieldFormHrefFor(action.href) }
        : action.id === 'report_issue' && target.token && !action.locked && (target.type === 'asset' || target.type === 'vehicle')
          ? { ...action, href: fieldProblemPath({ code: target.token }) }
          : action
  )

  if (target.type === 'location' && target.locationId) {
    rewritten.push({ id: 'open_record', label: 'Location overview', description: 'Open work, permits, lockouts and equipment here.', href: fieldLocationPath(target.locationId) } as A)
  }

  // F8a: a rack, dock door or line opens its Field page. The checks stay on the scan pages, which record the scan.
  const modulePage = fieldModuleScanLink(target, view.moduleRoutes)

  if (modulePage) rewritten.push({ id: 'open_record', ...modulePage } as A)

  return rewritten
}

/** Field slice F7b: reporting a problem with equipment, by its QR code or its record. */
export const fieldProblemPath = ({ code, assetId }: { code?: string; assetId?: string }) => (code ? `/field/report/equipment?code=${encodeURIComponent(code)}` : `/field/report/equipment?asset=${assetId}`)

export const fieldEquipmentPath = (assetId: string) => `/field/equipment/${assetId}`
export const fieldLocationPath = (locationId: string) => `/field/location/${locationId}`

// ---------------------------------------------------------------------------------------------------------------------
// Equipment (F2)
// ---------------------------------------------------------------------------------------------------------------------

export const EQUIPMENT_STATUS_LABELS: Record<string, string> = {
  active: 'In service',
  out_of_service: 'Out of service',
  maintenance: 'In maintenance',
  reserved: 'Reserved',
  retired: 'Retired'
}

/** Which service change the equipment page offers: out of service from in service, back from out of service; none when retired or otherwise. */
export const serviceChangeFor = (status: string | null | undefined): 'out_of_service' | 'active' | null =>
  status === 'out_of_service' ? 'active' : status === 'active' || status === 'maintenance' || status === 'reserved' ? 'out_of_service' : null

/** Taking equipment out of service needs a reason (as on the scan menu); returning it doesn't. */
export const validateServiceChange = (to: string, reason: string | null | undefined) => {
  if (to !== 'out_of_service' && to !== 'active') return 'Choose out of service or return to service.'
  if (to === 'out_of_service' && !String(reason || '').trim()) return 'Say why it is out of service.'
  if (String(reason || '').length > 500) return 'Keep the reason under 500 characters.'

  return null
}

/** Search on the equipment list: number, name, serial or type, any order of words, case ignored. */
export const matchesEquipmentSearch = (
  asset: { asset_number?: string | null; name?: string | null; serial_number?: string | null; asset_type?: string | null },
  query: string | null | undefined
) => {
  const words = String(query || '')
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean)

  if (!words.length) return true

  const haystack = [asset.asset_number, asset.name, asset.serial_number, asset.asset_type].filter(Boolean).join(' ').toLowerCase()

  return words.every(word => haystack.includes(word))
}

/** Out of service first, then by number. */
export const compareEquipment = (a: { status?: string | null; asset_number?: string | null; name?: string | null }, b: typeof a) =>
  Number(b.status === 'out_of_service') - Number(a.status === 'out_of_service') ||
  String(a.asset_number || '').localeCompare(String(b.asset_number || ''), undefined, { numeric: true }) ||
  String(a.name || '').localeCompare(String(b.name || ''))

// ---------------------------------------------------------------------------------------------------------------------
// Reports (F3)
// ---------------------------------------------------------------------------------------------------------------------

export type FieldReportModule = 'incident' | 'observation'

export type FieldReportKind = {
  slug: string
  module: FieldReportModule
  label: string
  intro: string

  /** Values set for the person, and not shown. */
  presets: Record<string, string>

  /** Starting values the person can change. */
  defaults?: Record<string, string>

  /** Options left out of a select: they need the full form (consents, refusals). */
  excludedOptions?: Record<string, string[]>
  titleHint?: string
}

/** Incident types whose extra sections (consents, refusal) live on the full form only. */
export const DESKTOP_ONLY_INCIDENT_TYPES = ['medical_refusal', 'drug_alcohol']

export const FIELD_REPORT_KINDS: FieldReportKind[] = [
  { slug: 'incident', module: 'incident', label: 'Incident or injury', intro: 'Tell us what happened. Safety reviews it and follows up.', presets: {}, excludedOptions: { incident_type: [...DESKTOP_ONLY_INCIDENT_TYPES, 'near_miss', 'security'] } },
  { slug: 'near-miss', module: 'incident', label: 'Near miss', intro: 'Something almost happened. Reporting it helps stop the next one.', presets: { incident_type: 'near_miss' } },
  { slug: 'security', module: 'incident', label: 'Security', intro: 'Theft, trespass, a threat or a broken lock.', presets: { incident_type: 'security' } },
  { slug: 'hazard', module: 'observation', label: 'Hazard', intro: 'An unsafe condition that needs fixing.', presets: { observation_type: 'UNSAFE' }, defaults: { reporting_mode: 'named' }, titleHint: 'What is the hazard?' },
  { slug: 'observation', module: 'observation', label: 'Safety observation', intro: 'An unsafe act or condition, or something done well.', presets: {}, defaults: { reporting_mode: 'named' } }
]

export const fieldReportKind = (slug: string | null | undefined) => FIELD_REPORT_KINDS.find(kind => kind.slug === slug) || null

export const fieldReportPermission = (kind: FieldReportKind) => (kind.module === 'incident' ? 'incidents.create' : 'observations.create')
export const fieldReportModuleRoute = (kind: FieldReportKind) => (kind.module === 'incident' ? '/incidents' : '/observations')

type FormFieldLike = { key: string; fieldType: string; sectionKey: string; sectionLabel: string; required: boolean; readOnly?: boolean; sortOrder?: number; lookupOptions: Array<{ key: string; label: string }> }

/**
 * The form's fields as the Field report shows them: preset fields hidden, excluded options removed, read-only
 * fields left out, grouped into steps by section (empty sections dropped). Steps and fields follow the configured
 * field order (the form loader sorts sections by label, which would open a hazard on "Assignment").
 */
export const fieldReportSteps = <F extends FormFieldLike>(fields: F[], kind: FieldReportKind) => {
  const steps: Array<{ key: string; label: string; fields: F[] }> = []

  const ordered = fields
    .map((field, index) => ({ field, index }))
    .sort((a, b) => (a.field.sortOrder ?? a.index) - (b.field.sortOrder ?? b.index) || a.index - b.index)
    .map(entry => entry.field)

  for (const field of ordered) {
    if (field.key in kind.presets || field.readOnly) continue

    const excluded = kind.excludedOptions?.[field.key]
    const shown = excluded ? { ...field, lookupOptions: field.lookupOptions.filter(option => !excluded.includes(option.key)) } : field
    let step = steps.find(entry => entry.key === field.sectionKey)

    if (!step) {
      step = { key: field.sectionKey, label: field.sectionLabel, fields: [] }
      steps.push(step)
    }

    step.fields.push(shown)
  }

  return steps.filter(step => step.fields.length)
}

/** Starting values: location / division from context, now for date-times, presets on top. Saved drafts win, except presets. */
export const fieldReportDefaults = (
  fields: Array<{ key: string; fieldType: string }>,
  kind: FieldReportKind,
  context: { locationId: string | null; divisionId?: string | null; nowLocal: string },
  draft: Record<string, unknown> | null = null
) => {
  const values: Record<string, string | boolean> = {}

  for (const field of fields) {
    if (field.fieldType === 'checkbox' || field.fieldType === 'switch') values[field.key] = false
    else if (field.fieldType === 'location') values[field.key] = context.locationId || ''
    else if (field.fieldType === 'division') values[field.key] = context.divisionId || ''
    else if (field.fieldType === 'datetime') values[field.key] = context.nowLocal
    else values[field.key] = ''
  }

  for (const [key, value] of Object.entries(kind.defaults || {})) if (key in values) values[key] = value

  for (const [key, value] of Object.entries(draft || {})) if (key in values && ((typeof value === 'string' && value.trim()) || typeof value === 'boolean')) values[key] = value

  return { ...values, ...kind.presets }
}

/** A step's missing required answers, by field key. */
export const missingRequired = (fields: Array<{ key: string; required: boolean; fieldType: string }>, values: Record<string, unknown>) =>
  fields.filter(field => field.required && field.fieldType !== 'checkbox' && field.fieldType !== 'switch' && !String(values[field.key] ?? '').trim()).map(field => field.key)

/** "2026-12-18T09:05" in the device's own time, for datetime-local inputs. */
export const localDateTime = (date: Date) => {
  const pad = (n: number) => String(n).padStart(2, '0')

  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`
}

/** A report being written is kept on the phone per company and person, so nobody sees another's. */
export const fieldReportDraftKey = (organizationId: string, userId: string, slug: string) => `forge-field-report:${organizationId}:${userId}:${slug}`

/** Beside a draft that came back from the server refused: the unsent report it replaces once it is sent again. */
export const fieldReportFixKey = (draftKey: string) => `${draftKey}:fixes`

/**
 * How long after filing a report its reporter may still attach photos without edit permission. A day, because photos
 * taken offline are sent after the report and the connection can drop in between (F7a).
 */
export const REPORT_PHOTO_WINDOW_MINUTES = 24 * 60

export const withinReportPhotoWindow = (createdAt: string | null | undefined, now: Date = new Date()) => {
  const created = createdAt ? new Date(createdAt).getTime() : NaN

  return Number.isFinite(created) && now.getTime() - created >= -60_000 && now.getTime() - created <= REPORT_PHOTO_WINDOW_MINUTES * 60_000
}

// ---------------------------------------------------------------------------------------------------------------------
// Inspections (F3)
// ---------------------------------------------------------------------------------------------------------------------

export const FIELD_INSPECTION_GROUPS: Array<{ key: 'overdue' | 'today' | 'upcoming' | 'completed'; label: string }> = [
  { key: 'overdue', label: 'Overdue' },
  { key: 'today', label: 'Due today' },
  { key: 'upcoming', label: 'Upcoming' },
  { key: 'completed', label: 'Completed' }
]

export const FINISHED_INSPECTION_STATUSES = ['submitted', 'approved', 'closed']

/** Which group an inspection goes in; null for statuses the hub doesn't show (canceled, archived). */
export const fieldInspectionGroup = (inspection: { status: string; inspection_date?: string | null }, todayIso: string) => {
  if (FINISHED_INSPECTION_STATUSES.includes(inspection.status)) return 'completed' as const
  if (!OPEN_INSPECTION_STATUSES.includes(inspection.status)) return null

  const day = dueDay(inspection.inspection_date)

  if (!day || day === todayIso) return 'today' as const

  return day < todayIso ? ('overdue' as const) : ('upcoming' as const)
}

export const fieldInspectionPath = (id: string) => `/field/inspections/${id}`
export const fieldActionPath = (id: string) => `/field/actions/${id}`

// ---------------------------------------------------------------------------------------------------------------------
// Corrective actions (F3)
// ---------------------------------------------------------------------------------------------------------------------

export const CAPA_STATUS_LABELS: Record<string, string> = {
  open: 'Open',
  in_progress: 'In progress',
  pending_verification: 'Waiting for verification',
  verified: 'Verified',
  closed: 'Closed',
  canceled: 'Canceled'
}

/** "Mark complete" is offered on open and in-progress actions to someone with corrective_actions.submit. */
export const canCompleteCapa = (status: string, permissions: ReadonlySet<string>) => ['open', 'in_progress'].includes(status) && permissions.has('corrective_actions.submit')

/** What the completion note must say: required, and kept to the form's limit. */
export const validateCompletionNote = (note: string | null | undefined) => {
  const text = String(note || '').trim()

  if (!text) return 'Say what was done.'
  if (text.length > 4000) return 'Keep it under 4,000 characters.'

  return null
}
