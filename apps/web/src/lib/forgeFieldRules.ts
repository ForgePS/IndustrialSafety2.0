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
  { key: 'inspect', label: 'Start an inspection', href: '/inspections/create', moduleRoute: '/inspections', permission: 'inspections.create' },
  { key: 'loto', label: 'LOTO', description: 'Procedures and lockouts', href: '/field/loto', moduleRoute: '/loto', permission: 'loto.view' },
  { key: 'jsa', label: 'JSAs', description: 'Read, sign, stop work', href: '/field/jsa', moduleRoute: '/jsas' },
  { key: 'forms', label: 'Forms', description: 'Fill out a form', href: '/forms', moduleRoute: '/forms', permission: 'forms.submit' },
  { key: 'training', label: 'My training', href: '/my-training', moduleRoute: '/my-training' },
  { key: 'permits', label: 'Permits', description: "Today's work permits", href: '/field/permits', moduleRoute: '/permits' },
  { key: 'sanitation', label: 'Sanitation', href: '/sanitation', moduleRoute: '/sanitation' },
  { key: 'sds', label: 'SDS / chemicals', href: '/chemicals', moduleRoute: '/chemicals' },
  { key: 'supplies', label: 'Safety supplies', href: '/supplies', moduleRoute: '/supplies', permission: 'supplies.request' },
  { key: 'fleet', label: 'Fleet / DVIR', href: '/fleet', moduleRoute: '/fleet' },
  { key: 'forklifts', label: 'Forklifts', href: '/forklifts', moduleRoute: '/forklifts' },
  { key: 'emergency', label: 'Emergency', href: '/emergency', moduleRoute: '/emergency' },
  { key: 'messages', label: 'Messages', href: '/messaging', moduleRoute: '/messaging' }
]

/** The Report tab's choices. Equipment problems go through the equipment's QR code (slice 10), so the issue lands on it. */
export const FIELD_REPORT_TYPES: FieldLink[] = [
  { key: 'incident', label: 'Incident or injury', description: 'Something happened: an injury, damage, a spill or a near miss.', href: '/incidents/create', moduleRoute: '/incidents', permission: 'incidents.create' },
  { key: 'observation', label: 'Safety observation', description: 'An unsafe act or condition, or something done well. Can be anonymous.', href: '/observations/create', moduleRoute: '/observations', permission: 'observations.create' },
  { key: 'action', label: 'Corrective action', description: 'Something that needs fixing, with who and by when.', href: '/corrective-actions/create', moduleRoute: '/corrective-actions', permission: 'corrective_actions.create' },
  { key: 'equipment', label: 'Equipment problem', description: "Scan the equipment's QR code and choose Report an issue.", href: '/field/scan', moduleRoute: null }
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
