import 'server-only'

import { redirect } from 'next/navigation'
import { createServiceRoleClient } from '@repo/supabase/server'

import { writeForgeAudit } from '@/lib/forgeAudit'
import { type EffectivePermission, getEffectiveTenantAccess } from '@/lib/forgeEffectiveAccess'
import { fetchAllRows } from '@/lib/forgeFetchAll'
import type { HrProfile } from '@/lib/forgeHrRules'
import { attendancePoints, RESTRICTED_CATEGORIES } from '@/lib/forgeHrRules'
import { fetchInChunks } from '@/lib/forgeInChunks'
import { getTenantScopeAssignments } from '@/lib/forgeScope'
import { getTenantContext } from '@/lib/forgeTenantContext'

/**
 * Slice 49: who may do what in Human Resources, and the shared reads. Everything goes through the service role after
 * the checks here. Staff rights (hr.view, hr.manage…) reach the whole company or the people at the viewer's locations or
 * divisions. hr.team reaches the people under the viewer in the supervisor chain. hr.self reaches only the viewer.
 */

export const db = () => createServiceRoleClient() as any

export const HR_BUCKET = 'forge-hr' as const

const STAFF = {
  view: 'hr.view',
  manage: 'hr.manage',
  timeOff: 'hr.time_off',
  hiring: 'hr.hiring',
  performance: 'hr.performance',
  cases: 'hr.cases',
  payView: 'hr.pay.view',
  payManage: 'hr.pay.manage'
} as const

export type StaffRight = keyof typeof STAFF

/** null lists mean the whole company. */
export type Reach = { locations: string[] | null; divisions: string[] | null }

type Access = { effective: EffectivePermission[] }
type Placed = { location_id?: string | null; division_id?: string | null }

export const hrRights = async (organizationId: string, userId: string, access: Access, strict = false) => {
  const grant = (key: string) => access.effective.find(item => item.permissionKey === key && item.allowed) || null
  let placed: Awaited<ReturnType<typeof getTenantScopeAssignments>> | null = null

  const reach = async (key: string): Promise<Reach | null> => {
    const scope = grant(key)?.scope

    if (scope === 'organization') return { locations: null, divisions: null }
    if (scope !== 'location' && scope !== 'division') return null
    placed ??= await getTenantScopeAssignments({ organizationId, userId, strict })

    return scope === 'location'
      ? { locations: placed.locationIds, divisions: [] }
      : { locations: [], divisions: placed.divisionIds }
  }

  const rights = {} as Record<StaffRight, Reach | null>

  for (const [name, key] of Object.entries(STAFF)) rights[name as StaffRight] = await reach(key)
  rights.payView = rights.payView || rights.payManage

  return { ...rights, team: Boolean(grant('hr.team')), self: Boolean(grant('hr.self')) }
}

export type HrRights = Awaited<ReturnType<typeof hrRights>>

export const everyone = (reach: Reach | null) => Boolean(reach) && reach!.locations === null

/** Whether a right reaches a record. Something with no location or division is reached only company-wide. */
export const reaches = (reach: Reach | null, row: Placed | null | undefined) =>
  Boolean(reach && row) &&
  (reach!.locations === null ||
    Boolean(row!.location_id && reach!.locations.includes(row!.location_id)) ||
    Boolean(row!.division_id && reach!.divisions?.includes(row!.division_id)))

// ---------------------------------------------------------------------------
// People
// ---------------------------------------------------------------------------

export type Person = {
  id: string
  name: string
  first_name: string
  last_name: string
  employee_number: string | null
  job: string
  email: string | null
  work_email: string | null
  phone: string | null
  employment_status: string
  employment_type: string | null
  hire_date: string | null
  termination_date: string | null
  location_id: string | null
  division_id: string | null
  department_id: string | null
  supervisor_id: string | null
  auth_user_id: string | null
  archived_at: string | null
  location: string | null
  department: string | null
}

/** Everyone in the company, by last name. People who left stay in the list for history. */
export const loadPeople = async (organizationId: string): Promise<Person[]> => {
  const rows = await fetchAllRows<any>(
    () =>
      db()
        .from('forge_personnel')
        .select(
          'id, first_name, last_name, preferred_name, employee_number, job_title, email, work_email, phone, employment_status, employment_type, hire_date, termination_date, location_id, division_id, department_id, supervisor_personnel_id, auth_user_id, archived_at, locations(name), department:forge_departments!forge_personnel_department_id_fkey(name), position:forge_positions!forge_personnel_position_id_fkey(name)'
        )
        .eq('organization_id', organizationId)
        .order('last_name')
        .order('first_name')
        .order('id'),
    'Unable to load personnel'
  )

  return rows.map(row => ({
    ...row,
    name: [row.preferred_name || row.first_name, row.last_name].filter(Boolean).join(' '),
    job: row.job_title || row.position?.name || '',
    supervisor_id: row.supervisor_personnel_id,
    location: row.locations?.name || null,
    department: row.department?.name || null
  }))
}

export const isCurrent = (person: Person) =>
  !person.archived_at && (person.employment_status === 'active' || person.employment_status === 'leave')

/** Everyone under a person in the supervisor chain, at any depth. */
export const peopleUnder = (people: Person[], personnelId: string | null | undefined) => {
  const found = new Set<string>()
  let level = personnelId ? [personnelId] : []

  while (level.length) {
    const next = people.filter(
      person =>
        person.supervisor_id &&
        level.includes(person.supervisor_id) &&
        !found.has(person.id) &&
        person.id !== personnelId
    )

    next.forEach(person => found.add(person.id))
    level = next.map(person => person.id)
  }

  return found
}

// ---------------------------------------------------------------------------
// The signed-in person
// ---------------------------------------------------------------------------

export type HrSettings = {
  workdays: number[]
  hours_per_day: number
  pay_frequency: string
  pay_period_start: string
  attendance_months: number
  points_late: number
  points_left_early: number
  points_absent: number
  points_no_show: number
  step_coaching: number | null
  step_verbal: number | null
  step_written: number | null
  step_final: number | null
  step_termination: number | null
}

const loadSettings = async (organizationId: string): Promise<HrSettings> => {
  const read = () => db().from('forge_hr_settings').select('*').eq('organization_id', organizationId).maybeSingle()
  const { data } = await read()

  if (data) return data
  await rpc('forge_hr_ensure_defaults', { p_org: organizationId })
  const { data: made } = await read()

  if (!made) throw new Error('Unable to set up HR.')

  return made
}

const buildSession = async () => {
  const context = await getTenantContext()

  if (!context.user || !context.activeOrganization) return null
  const organizationId = context.activeOrganization.id as string
  const userId = context.user.id as string
  const access = await getEffectiveTenantAccess({ organizationId, userId })
  const rights = await hrRights(organizationId, userId, access)

  if (!rights.self && !rights.team && !Object.keys(STAFF).some(name => rights[name as StaffRight])) return null

  const [people, settings, { data: organization }] = await Promise.all([
    loadPeople(organizationId),
    loadSettings(organizationId),
    db().from('organizations').select('timezone').eq('id', organizationId).maybeSingle()
  ])

  const timeZone = organization?.timezone || 'America/Chicago'
  const byId = new Map(people.map(person => [person.id, person]))
  const me = people.find(person => person.auth_user_id === userId && !person.archived_at) || null
  const team = rights.team && me ? peopleUnder(people, me.id) : new Set<string>()
  const can = (right: StaffRight, row: Placed | null | undefined) => reaches(rights[right], row)

  return {
    organizationId,
    organizationName: context.activeOrganization.name as string,
    userId,
    access,
    rights,
    people,
    person: (id: string | null | undefined) => (id ? byId.get(id) || null : null),
    name: (id: string | null | undefined) => (id && byId.get(id)?.name) || '',
    me,
    team,
    settings,
    timeZone,
    today: new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(
      new Date()
    ),
    can,

    /** Current employees a staff right reaches. */
    reachable: (right: StaffRight) => people.filter(person => isCurrent(person) && can(right, person)),
    audit: (
      action: string,
      entityType: string,
      entityId: string,
      afterValue: Record<string, unknown> | null = null,
      reason: string | null = null
    ) =>
      writeForgeAudit({
        actorUserId: userId,
        organizationId,
        action: 'hr.' + action,
        entityType,
        entityId,
        afterValue,
        reason
      })
  }
}

/** The signed-in person's HR session, or null without any HR permission. For actions and route handlers. */
export const hrSession = buildSession

export type HrSession = NonNullable<Awaited<ReturnType<typeof buildSession>>>

/** For pages: redirects to the dashboard unless one of these rights is held. */
export const hrPage = async (...rights: (StaffRight | 'team' | 'self')[]) => {
  const session = await buildSession()

  if (!session || !rights.some(right => session.rights[right])) redirect('/dashboard')

  return session
}

// ---------------------------------------------------------------------------
// Errors written for people
// ---------------------------------------------------------------------------

export const friendly = (
  error: { code?: string; message?: string } | null | undefined,
  fallback = 'That could not be saved. Try again.'
) => {
  const message = error?.message || ''

  if (error?.code === '23505' && /duplicate key/.test(message)) return 'That is already on file.'
  if (error?.code === '23514' && /check constraint/.test(message)) return 'Check the values and try again.'
  if (
    error?.code &&
    ['23505', '23514', '22023', '42501', 'P0002'].includes(error.code) &&
    !/permission denied/.test(message)
  )
    return message

  console.error('[hr]', error?.code, message)

  return fallback
}

export class HrError extends Error {}

export const rpc = async <T = unknown>(fn: string, args: Record<string, unknown>): Promise<T> => {
  const { data, error } = await db().rpc(fn, args)

  if (error) throw new HrError(friendly(error))

  return data as T
}

/** Runs a write (insert, update) and returns its row, or throws what to tell the person. */
export const write = async <T = any>(query: any): Promise<T> => {
  const { data, error } = await query.select('*').maybeSingle()

  if (error) throw new HrError(friendly(error))
  if (!data) throw new HrError('That record was not found or has changed. Refresh and try again.')

  return data as T
}

const read = async <T = any>(query: any): Promise<T[]> => {
  const { data, error } = await query

  if (error) throw new Error('Unable to load HR records: ' + error.message)

  return (data || []) as T[]
}

const all = <T = any>(build: () => any) => fetchAllRows<T>(build, 'Unable to load HR records')

/** One record of the company by id. */
export const one = async <T = any>(
  table: string,
  organizationId: string,
  id: string,
  columns = '*'
): Promise<T | null> => {
  if (!/^[0-9a-f-]{36}$/i.test(id)) return null

  const { data } = await db()
    .from(table)
    .select(columns)
    .eq('organization_id', organizationId)
    .eq('id', id)
    .maybeSingle()

  return data || null
}

/** Names of the people behind sign-ins, for "by" lines. */
export const userNames = async (ids: (string | null | undefined)[]) => {
  const rows = await fetchInChunks<any>(
    ids,
    chunk => db().from('users').select('user_id, name, email').in('user_id', chunk).order('user_id'),
    'Unable to load names'
  )

  return new Map<string, string>(rows.map(row => [row.user_id, row.name || row.email || 'Someone']))
}

// ---------------------------------------------------------------------------
// Time off
// ---------------------------------------------------------------------------

export type LeaveType = {
  id: string
  name: string
  color: string
  is_paid: boolean
  tracks_balance: boolean
  allow_negative: boolean
  is_protected: boolean
  accrual: string
  accrual_start_on: string
  waiting_days: number
  employment_types: string[]
  max_balance: number | null
  carryover_max: number | null
  notice_days: number
  payroll_code: string | null
  sort_order: number
  tiers: { min_years: number; hours_per_year: number }[]
}

export const listLeaveTypes = async (organizationId: string) => {
  const rows = await read<any>(
    db()
      .from('forge_hr_leave_types')
      .select('*, tiers:forge_hr_leave_tiers(min_years, hours_per_year)')
      .eq('organization_id', organizationId)
      .is('archived_at', null)
      .order('sort_order')
      .order('name')
  )

  return rows.map(row => ({
    ...row,
    tiers: [...row.tiers].sort((a: any, b: any) => a.min_years - b.min_years)
  })) as LeaveType[]
}

export type LeaveRequest = {
  id: string
  personnel_id: string
  leave_type_id: string
  start_on: string
  end_on: string
  partial_hours: number | null
  total_hours: number
  note: string | null
  status: string
  requested_by: string | null
  decided_by: string | null
  decided_at: string | null
  decision_note: string | null
  created_at: string
  type: { name: string; color: string; is_paid: boolean } | null
}

const REQUEST = '*, type:forge_hr_leave_types(name, color, is_paid)'

export const listLeave = (
  organizationId: string,
  filter: { status?: string[]; from?: string; to?: string; personnelId?: string } = {}
) =>
  all<LeaveRequest>(() => {
    let query = db().from('forge_hr_leave_requests').select(REQUEST).eq('organization_id', organizationId)

    if (filter.status) query = query.in('status', filter.status)
    if (filter.from) query = query.gte('end_on', filter.from)
    if (filter.to) query = query.lte('start_on', filter.to)
    if (filter.personnelId) query = query.eq('personnel_id', filter.personnelId)

    return query.order('start_on').order('id')
  })

export type LedgerEntry = {
  id: string
  personnel_id: string
  leave_type_id: string
  entry_on: string
  hours: number
  kind: string
  note: string | null
  created_by: string | null
  created_at: string
}

export const listLedger = (organizationId: string, personnelId?: string) =>
  all<LedgerEntry>(() => {
    const query = db().from('forge_hr_leave_ledger').select('*').eq('organization_id', organizationId)

    return (personnelId ? query.eq('personnel_id', personnelId) : query)
      .order('entry_on', { ascending: false })
      .order('id')
  })

export type Balance = {
  type: LeaveType
  available: number
  booked: number
  used: number
  waiting: number

  /** Asked for or approved in the next year, which comes out of next year's time. */
  nextYear: number
}

/** Balances this year from the ledger: available counts everything entered through December 31, less waiting requests. */
export const balancesFrom = (
  types: LeaveType[],
  ledger: LedgerEntry[],
  requests: LeaveRequest[],
  today: string
): Balance[] => {
  const year = today.slice(0, 4)
  const yearEnd = `${year}-12-31`

  return types
    .filter(type => type.tracks_balance)
    .map(type => {
      const entries = ledger.filter(entry => entry.leave_type_id === type.id && entry.entry_on <= yearEnd)
      const total = (rows: LedgerEntry[]) => rows.reduce((sum, row) => sum + Number(row.hours), 0)
      const taken = entries.filter(entry => entry.kind === 'used' || entry.kind === 'returned')

      const waiting = requests
        .filter(
          request => request.leave_type_id === type.id && request.status === 'pending' && request.start_on <= yearEnd
        )
        .reduce((sum, request) => sum + Number(request.total_hours), 0)

      return {
        type,
        available: Math.round((total(entries) - waiting) * 100) / 100,
        booked: Math.abs(total(taken.filter(entry => entry.entry_on > today))),
        used: Math.abs(total(taken.filter(entry => entry.entry_on <= today && entry.entry_on >= `${year}-01-01`))),
        waiting,
        nextYear: requests
          .filter(
            request =>
              request.leave_type_id === type.id &&
              ['pending', 'approved'].includes(request.status) &&
              request.start_on > yearEnd
          )
          .reduce((sum, request) => sum + Number(request.total_hours), 0)
      }
    })
}

export const personBalances = async (organizationId: string, personnelId: string, today: string) => {
  const [types, ledger, requests] = await Promise.all([
    listLeaveTypes(organizationId),
    listLedger(organizationId, personnelId),
    listLeave(organizationId, { personnelId })
  ])

  return { types, ledger, requests, balances: balancesFrom(types, ledger, requests, today) }
}

export type Absence = {
  id: string
  personnel_id: string
  reason: string
  schedule: string
  start_on: string
  expected_return_on: string | null
  returned_on: string | null
  is_protected: boolean
  hours_allowed: number | null
  certification_due_on: string | null
  certification_received_on: string | null
  wc_case_id: string | null
  status: string
  notes: string | null
}

export const listAbsences = (organizationId: string, personnelId?: string) =>
  all<Absence>(() => {
    const query = db().from('forge_hr_absences').select('*').eq('organization_id', organizationId)

    return (personnelId ? query.eq('personnel_id', personnelId) : query)
      .order('start_on', { ascending: false })
      .order('id')
  })

export type Holiday = { id: string; holiday_on: string; name: string; hours: number; location_id: string | null }

export const listHolidays = (organizationId: string, from: string, to: string) =>
  read<Holiday>(
    db()
      .from('forge_hr_holidays')
      .select('*')
      .eq('organization_id', organizationId)
      .gte('holiday_on', from)
      .lte('holiday_on', to)
      .order('holiday_on')
      .limit(1000)
  )

export type AttendanceEntry = {
  id: string
  personnel_id: string
  event_on: string
  kind: string
  minutes: number | null
  excused: boolean
  protected_leave: boolean
  note: string | null
  points: number
  counts_until: string
  removed_at: string | null
  removed_reason: string | null
}

export const listAttendance = (organizationId: string, filter: { personnelId?: string; countingOn?: string } = {}) =>
  all<AttendanceEntry>(() => {
    let query = db().from('forge_hr_attendance').select('*').eq('organization_id', organizationId)

    if (filter.personnelId) query = query.eq('personnel_id', filter.personnelId)
    if (filter.countingOn) query = query.is('removed_at', null).gt('counts_until', filter.countingOn)

    return query.order('event_on', { ascending: false }).order('id')
  })

export const pointsByPerson = (rows: AttendanceEntry[], today: string) => {
  const grouped = new Map<string, AttendanceEntry[]>()

  for (const row of rows) grouped.set(row.personnel_id, [...(grouped.get(row.personnel_id) || []), row])

  return new Map([...grouped].map(([id, list]) => [id, attendancePoints(list, today)]))
}

// ---------------------------------------------------------------------------
// Onboarding
// ---------------------------------------------------------------------------

export type JourneyStep = {
  id: string
  journey_id: string
  title: string
  detail: string | null
  step_kind: string
  owner: string
  due_on: string
  profile_field: string | null
  document_id: string | null
  course_id: string | null
  upload_category: string | null
  status: string
  done_on: string | null
  done_by: string | null
  note: string | null
  sort_order: number
}

export type Journey = {
  id: string
  personnel_id: string
  kind: 'onboarding' | 'offboarding'
  name: string
  anchor_on: string
  separation_type: string | null
  separation_reason: string | null
  rehire_eligible: boolean | null
  status: string
  completed_at: string | null
  steps: JourneyStep[]
}

export const listJourneys = async (organizationId: string, filter: { status?: string; personnelId?: string } = {}) => {
  await rpc('forge_hr_sync_steps', { p_org: organizationId })

  const rows = await all<Journey>(() => {
    let query = db()
      .from('forge_hr_journeys')
      .select('*, steps:forge_hr_journey_steps(*)')
      .eq('organization_id', organizationId)

    if (filter.status) query = query.eq('status', filter.status)
    if (filter.personnelId) query = query.eq('personnel_id', filter.personnelId)

    return query.order('anchor_on', { ascending: false }).order('id')
  })

  return rows.map(row => ({
    ...row,
    steps: [...row.steps].sort((a, b) => a.due_on.localeCompare(b.due_on) || a.sort_order - b.sort_order)
  }))
}

export type ChecklistItem = {
  id: string
  title: string
  detail: string | null
  step_kind: string
  owner: string
  due_days: number
  profile_field: string | null
  document_id: string | null
  course_id: string | null
  upload_category: string | null
  sort_order: number
}

export type Checklist = {
  id: string
  kind: string
  name: string
  description: string | null
  is_default: boolean
  items: ChecklistItem[]
}

export const listChecklists = async (organizationId: string) => {
  const rows = await read<Checklist>(
    db()
      .from('forge_hr_checklists')
      .select('*, items:forge_hr_checklist_items(*)')
      .eq('organization_id', organizationId)
      .is('archived_at', null)
      .order('kind', { ascending: false })
      .order('name')
  )

  return rows.map(row => ({ ...row, items: [...row.items].sort((a, b) => a.sort_order - b.sort_order) }))
}

// ---------------------------------------------------------------------------
// Hiring
// ---------------------------------------------------------------------------

export type Job = {
  id: string
  job_number: string
  title: string
  position_id: string | null
  department_id: string | null
  location_id: string | null
  hiring_manager_id: string | null
  employment_type: string
  openings: number
  pay_type: string
  pay_min: number | null
  pay_max: number | null
  description: string | null
  target_start_on: string | null
  status: string
  opened_on: string
  closed_on: string | null
  location: { name: string } | null
  department: { name: string } | null
}

const JOB = '*, location:locations(name), department:forge_departments(name)'

export const listJobs = (organizationId: string) =>
  all<Job>(() =>
    db()
      .from('forge_hr_jobs')
      .select(JOB)
      .eq('organization_id', organizationId)
      .order('opened_on', { ascending: false })
      .order('id')
  )
export const loadJob = (organizationId: string, id: string) => one<Job>('forge_hr_jobs', organizationId, id, JOB)

export type Applicant = {
  id: string
  job_id: string
  first_name: string
  last_name: string
  email: string | null
  phone: string | null
  source: string
  stage: string
  stage_at: string
  rating: number | null
  close_reason: string | null
  offer_pay_type: string | null
  offer_rate: number | null
  offer_start_on: string | null
  offer_status: string | null
  personnel_id: string | null
  created_at: string
}

export const listApplicants = (organizationId: string, jobId?: string) =>
  all<Applicant>(() => {
    const query = db().from('forge_hr_applicants').select('*').eq('organization_id', organizationId)

    return (jobId ? query.eq('job_id', jobId) : query).order('stage_at').order('id')
  })

export type Interview = {
  id: string
  applicant_id: string
  scheduled_at: string
  place: string | null
  interviewer_id: string | null
  status: string
  score: number | null
  recommendation: string | null
  notes: string | null
}

export const listInterviews = (organizationId: string, applicantId?: string) =>
  all<Interview>(() => {
    const query = db().from('forge_hr_interviews').select('*').eq('organization_id', organizationId)

    return (applicantId ? query.eq('applicant_id', applicantId) : query).order('scheduled_at').order('id')
  })

// ---------------------------------------------------------------------------
// Reviews and goals
// ---------------------------------------------------------------------------

export type Review = {
  id: string
  cycle_id: string | null
  personnel_id: string
  reviewer_id: string
  name: string
  period_start: string
  period_end: string
  due_on: string
  questions: any[]
  self_answers: any
  manager_answers: any
  overall: number | null
  summary: string | null
  status: string
  self_submitted_at: string | null
  manager_submitted_at: string | null
  signed_name: string | null
  signed_at: string | null
  employee_comment: string | null
}

export const listReviews = (organizationId: string, personnelId?: string) =>
  all<Review>(() => {
    const query = db().from('forge_hr_reviews').select('*').eq('organization_id', organizationId)

    return (personnelId ? query.eq('personnel_id', personnelId) : query)
      .order('due_on', { ascending: false })
      .order('id')
  })

export type Goal = {
  id: string
  personnel_id: string
  title: string
  detail: string | null
  due_on: string | null
  progress: number
  status: string
}

export const listGoals = (organizationId: string, personnelId?: string) =>
  all<Goal>(() => {
    const query = db().from('forge_hr_goals').select('*').eq('organization_id', organizationId).neq('status', 'dropped')

    return (personnelId ? query.eq('personnel_id', personnelId) : query).order('due_on').order('id')
  })

export type ReviewTemplate = { id: string; name: string; questions: any[]; self_review: boolean }

export const listReviewTemplates = (organizationId: string) =>
  read<ReviewTemplate>(
    db()
      .from('forge_hr_review_templates')
      .select('*')
      .eq('organization_id', organizationId)
      .is('archived_at', null)
      .order('name')
  )

// ---------------------------------------------------------------------------
// Cases
// ---------------------------------------------------------------------------

export type HrCase = {
  id: string
  case_number: string
  kind: string
  title: string
  detail: string
  severity: string
  source: string
  reported_by_id: string | null
  location_id: string | null
  assigned_to: string | null
  status: string
  due_on: string | null
  outcome: string | null
  resolution: string | null
  closed_at: string | null
  created_at: string
  people: { id: string; personnel_id: string; role: string }[]
}

/** Whether this person may work the case: the right must reach its location, and it must not be about them. */
export const canWorkCase = (session: HrSession, item: HrCase) =>
  (everyone(session.rights.cases) || session.can('cases', item)) &&
  !item.people.some(person => person.role === 'about' && person.personnel_id === session.me?.id)

export const listCases = async (session: HrSession) => {
  if (!session.rights.cases) return []

  const rows = await all<HrCase>(() =>
    db()
      .from('forge_hr_cases')
      .select('*, people:forge_hr_case_people(id, personnel_id, role)')
      .eq('organization_id', session.organizationId)
      .order('created_at', { ascending: false })
      .order('id')
  )

  return rows.filter(item => canWorkCase(session, item))
}

export const loadCase = (organizationId: string, id: string) =>
  one<HrCase>('forge_hr_cases', organizationId, id, '*, people:forge_hr_case_people(id, personnel_id, role)')

// ---------------------------------------------------------------------------
// Pay, benefits, payroll
// ---------------------------------------------------------------------------

export type Pay = {
  id: string
  personnel_id: string
  effective_on: string
  pay_type: string
  rate: number
  overtime_eligible: boolean
  reason: string
  note: string | null
  voided_at: string | null
  void_reason: string | null
}

export const listPay = (organizationId: string, personnelId?: string) =>
  all<Pay>(() => {
    const query = db().from('forge_hr_pay').select('*').eq('organization_id', organizationId)

    return (personnelId ? query.eq('personnel_id', personnelId) : query)
      .order('effective_on', { ascending: false })
      .order('id')
  })

/** The pay in effect on a day: the latest entry that isn't voided. */
export const currentPay = (rows: Pay[], personnelId: string, day: string) =>
  rows.find(row => row.personnel_id === personnelId && !row.voided_at && row.effective_on <= day) || null

export type Plan = {
  id: string
  kind: string
  name: string
  provider: string | null
  waiting_days: number
  employee_cost: number
  employer_cost: number
  payroll_code: string | null
  notes: string | null
  archived_at: string | null
}

export const listPlans = (organizationId: string) =>
  read<Plan>(
    db().from('forge_hr_benefit_plans').select('*').eq('organization_id', organizationId).order('kind').order('name')
  )

export type Enrollment = {
  id: string
  personnel_id: string
  plan_id: string
  coverage: string
  employee_cost: number
  employer_cost: number
  start_on: string
  end_on: string | null
}

export const listEnrollments = (organizationId: string, personnelId?: string) =>
  all<Enrollment>(() => {
    const query = db().from('forge_hr_enrollments').select('*').eq('organization_id', organizationId)

    return (personnelId ? query.eq('personnel_id', personnelId) : query)
      .order('start_on', { ascending: false })
      .order('id')
  })

export type PayrollRun = {
  id: string
  run_number: string
  period_start: string
  period_end: string
  pay_on: string
  status: string
  locked_at: string | null
  locked_by: string | null
  void_reason: string | null
  created_by: string | null
}

export const listPayrollRuns = (organizationId: string) =>
  read<PayrollRun>(
    db()
      .from('forge_hr_payroll_runs')
      .select('*')
      .eq('organization_id', organizationId)
      .order('period_start', { ascending: false })
      .order('created_at', { ascending: false })
      .limit(200)
  )

// ---------------------------------------------------------------------------
// HR profile and files
// ---------------------------------------------------------------------------

export type ProfileRow = HrProfile & { personnel_id: string; workdays: number[] | null; hours_per_day: number | null }

export const loadProfile = async (organizationId: string, personnelId: string): Promise<ProfileRow | null> => {
  const { data } = await db()
    .from('forge_hr_profiles')
    .select('*')
    .eq('organization_id', organizationId)
    .eq('personnel_id', personnelId)
    .maybeSingle()

  return data || null
}

export const listProfiles = (organizationId: string) =>
  all<ProfileRow>(() =>
    db().from('forge_hr_profiles').select('*').eq('organization_id', organizationId).order('personnel_id')
  )

export type HrFile = {
  id: string
  personnel_id: string | null
  applicant_id: string | null
  case_id: string | null
  category: string
  name: string
  storage_path: string
  content_type: string
  size_bytes: number
  expires_on: string | null
  employee_can_see: boolean
  created_at: string
  uploaded_by: string | null
}

export const listFiles = (
  organizationId: string,
  owner: { personnelId?: string; applicantId?: string; caseId?: string; expiringBy?: string }
) =>
  all<HrFile>(() => {
    let query = db().from('forge_hr_files').select('*').eq('organization_id', organizationId).is('archived_at', null)

    if (owner.personnelId) query = query.eq('personnel_id', owner.personnelId)
    if (owner.applicantId) query = query.eq('applicant_id', owner.applicantId)
    if (owner.caseId) query = query.eq('case_id', owner.caseId)
    if (owner.expiringBy) query = query.not('personnel_id', 'is', null).lte('expires_on', owner.expiringBy)

    return query.order('created_at', { ascending: false }).order('id')
  })

/** Whether the viewer may open a file. I-9, tax and medical files need Manage HR Records, even for people who see the rest. */
export const canOpenFile = async (session: HrSession, file: HrFile) => {
  if (file.personnel_id) {
    const person = session.person(file.personnel_id)

    if (session.can('manage', person)) return true
    if (file.employee_can_see && session.rights.self && session.me?.id === file.personnel_id) return true

    return session.can('view', person) && !RESTRICTED_CATEGORIES.includes(file.category)
  }

  if (file.applicant_id) {
    const applicant = await one<Applicant>('forge_hr_applicants', session.organizationId, file.applicant_id)
    const job = applicant && (await loadJob(session.organizationId, applicant.job_id))

    return Boolean(job) && canHire(session, job)
  }

  const item = file.case_id ? await loadCase(session.organizationId, file.case_id) : null

  return Boolean(item) && canWorkCase(session, item!)
}

/** A job with no location is company-wide. */
export const canHire = (session: HrSession, job: Pick<Job, 'location_id'> | null) =>
  Boolean(job) && (everyone(session.rights.hiring) || session.can('hiring', job))

// ---------------------------------------------------------------------------
// Choices for forms
// ---------------------------------------------------------------------------

export const structureChoices = async (organizationId: string) => {
  const active = (table: string, columns = 'id, name') =>
    read<any>(
      db()
        .from(table)
        .select(columns)
        .eq('organization_id', organizationId)
        .eq('is_active', true)
        .order('name')
        .limit(1000)
    )

  const [locations, departments, positions] = await Promise.all([
    active('locations'),
    active('forge_departments'),
    active('forge_positions')
  ])

  const options = (rows: any[]) => rows.map(row => ({ key: row.id as string, label: row.name as string }))

  return { locations: options(locations), departments: options(departments), positions: options(positions) }
}

export const personOptions = (people: Person[]) =>
  people.map(person => ({
    key: person.id,
    label: `${person.last_name}, ${person.first_name}${person.employee_number ? ` (${person.employee_number})` : ''}`
  }))

export const documentAndCourseChoices = async (organizationId: string) => {
  const [documents, courses] = await Promise.all([
    read<any>(
      db()
        .from('forge_documents')
        .select('id, name')
        .eq('organization_id', organizationId)
        .eq('status', 'published')
        .is('archived_at', null)
        .order('name')
        .limit(1000)
    ),
    read<any>(
      db()
        .from('forge_training_courses')
        .select('id, title')
        .eq('organization_id', organizationId)
        .eq('is_active', true)
        .order('title')
        .limit(1000)
    )
  ])

  return {
    documents: documents.map(row => ({ key: row.id, label: row.name })),
    courses: courses.map(row => ({ key: row.id, label: row.title }))
  }
}
