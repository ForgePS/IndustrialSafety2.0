/**
 * Slice 49: Human Resources rules shared by the server, the pages and the tests. No "@/" imports, so the unit tests can
 * load it. Anything that must hold no matter who writes (balances, points, who may decide) is in the database.
 */

export type Option = { key: string; label: string }

const labelOf = (options: readonly Option[]) => (key: string | null | undefined) =>
  options.find(option => option.key === key)?.label || key || ''

export const ATTENDANCE_KINDS = [
  { key: 'late', label: 'Late' },
  { key: 'left_early', label: 'Left early' },
  { key: 'absent', label: 'Absent' },
  { key: 'no_show', label: 'No call, no show' }
] as const
export const ABSENCE_REASONS = [
  { key: 'fmla', label: 'FMLA' },
  { key: 'medical', label: 'Medical (not FMLA)' },
  { key: 'workers_comp', label: "Workers' compensation" },
  { key: 'parental', label: 'Parental' },
  { key: 'military', label: 'Military' },
  { key: 'personal', label: 'Personal' },
  { key: 'other', label: 'Other' }
] as const
export const ABSENCE_SCHEDULES = [
  { key: 'continuous', label: 'All at once' },
  { key: 'reduced', label: 'Reduced hours' },
  { key: 'intermittent', label: 'On and off' }
] as const
export const STEP_KINDS = [
  { key: 'task', label: 'To do' },
  { key: 'form', label: 'Form completed' },
  { key: 'document', label: 'Document to sign' },
  { key: 'training', label: 'Training course' },
  { key: 'upload', label: 'File to upload' },
  { key: 'equipment', label: 'Equipment' }
] as const
export const STEP_OWNERS = [
  { key: 'hr', label: 'HR' },
  { key: 'supervisor', label: 'Supervisor' },
  { key: 'employee', label: 'Employee' }
] as const
export const SEPARATION_TYPES = [
  { key: 'voluntary', label: 'Resigned' },
  { key: 'involuntary', label: 'Terminated' },
  { key: 'retirement', label: 'Retired' },
  { key: 'layoff', label: 'Laid off' },
  { key: 'end_of_season', label: 'End of season' },
  { key: 'other', label: 'Other' }
] as const
export const PROFILE_FORMS = [
  { key: 'i9_section1_on', label: 'I-9 Section 1' },
  { key: 'i9_section2_on', label: 'I-9 Section 2' },
  { key: 'w4_on', label: 'W-4' },
  { key: 'state_tax_on', label: 'State tax form' },
  { key: 'direct_deposit_on', label: 'Direct deposit' },
  { key: 'new_hire_reported_on', label: 'New hire report' }
] as const
export const JOB_STATUSES = [
  { key: 'draft', label: 'Draft' },
  { key: 'open', label: 'Open' },
  { key: 'on_hold', label: 'On hold' },
  { key: 'filled', label: 'Filled' },
  { key: 'closed', label: 'Closed' }
] as const
export const STAGES = [
  { key: 'applied', label: 'Applied' },
  { key: 'screen', label: 'Screening' },
  { key: 'interview', label: 'Interview' },
  { key: 'offer', label: 'Offer' },
  { key: 'hired', label: 'Hired' }
] as const
export const CLOSED_STAGES = [
  { key: 'rejected', label: 'Not selected' },
  { key: 'withdrawn', label: 'Withdrew' }
] as const
export const SOURCES = [
  { key: 'referral', label: 'Employee referral' },
  { key: 'walk_in', label: 'Walk-in' },
  { key: 'job_board', label: 'Job board' },
  { key: 'company_site', label: 'Company website' },
  { key: 'agency', label: 'Staffing agency' },
  { key: 'rehire', label: 'Former employee' },
  { key: 'other', label: 'Other' }
] as const
export const RECOMMENDATIONS = [
  { key: 'hire', label: 'Hire' },
  { key: 'maybe', label: 'Maybe' },
  { key: 'no', label: "Don't hire" }
] as const
export const REVIEW_STATUSES = [
  { key: 'self', label: 'Self-review' },
  { key: 'manager', label: 'Supervisor writing' },
  { key: 'shared', label: 'Waiting for signature' },
  { key: 'complete', label: 'Complete' },
  { key: 'canceled', label: 'Canceled' }
] as const
export const RATINGS = [
  { key: '1', label: 'Needs work now' },
  { key: '2', label: 'Improving' },
  { key: '3', label: 'Meets expectations' },
  { key: '4', label: 'Above expectations' },
  { key: '5', label: 'Outstanding' }
] as const
export const CASE_KINDS = [
  { key: 'question', label: 'Question' },
  { key: 'complaint', label: 'Complaint' },
  { key: 'harassment', label: 'Harassment or discrimination' },
  { key: 'investigation', label: 'Investigation' },
  { key: 'accommodation', label: 'Accommodation request' },
  { key: 'grievance', label: 'Grievance' },
  { key: 'pay', label: 'Pay or hours' },
  { key: 'other', label: 'Other' }
] as const
export const CASE_STATUSES = [
  { key: 'open', label: 'New' },
  { key: 'working', label: 'In progress' },
  { key: 'closed', label: 'Closed' }
] as const
export const SEVERITIES = [
  { key: 'low', label: 'Low' },
  { key: 'normal', label: 'Normal' },
  { key: 'high', label: 'High' },
  { key: 'urgent', label: 'Urgent' }
] as const
export const OUTCOMES = [
  { key: 'answered', label: 'Answered' },
  { key: 'substantiated', label: 'Substantiated' },
  { key: 'unsubstantiated', label: 'Not substantiated' },
  { key: 'inconclusive', label: 'Inconclusive' },
  { key: 'granted', label: 'Granted' },
  { key: 'denied', label: 'Denied' },
  { key: 'withdrawn', label: 'Withdrawn' }
] as const
export const CASE_ROLES = [
  { key: 'about', label: 'Who it is about' },
  { key: 'reported', label: 'Reported it' },
  { key: 'witness', label: 'Witness' }
] as const
export const FILE_CATEGORIES = [
  { key: 'license', label: 'License' },
  { key: 'certification', label: 'Certification' },
  { key: 'offer', label: 'Offer letter' },
  { key: 'policy', label: 'Signed policy' },
  { key: 'review', label: 'Review' },
  { key: 'tax', label: 'Tax form' },
  { key: 'i9', label: 'I-9' },
  { key: 'medical', label: 'Medical' },
  { key: 'resume', label: 'Resume' },
  { key: 'case', label: 'Case file' },
  { key: 'other', label: 'Other' }
] as const
export const PAY_TYPES = [
  { key: 'hourly', label: 'Hourly' },
  { key: 'salary', label: 'Salary (per year)' }
] as const
export const PAY_REASONS = [
  { key: 'hire', label: 'Hired' },
  { key: 'merit', label: 'Merit raise' },
  { key: 'promotion', label: 'Promotion' },
  { key: 'market', label: 'Market adjustment' },
  { key: 'cost_of_living', label: 'Cost of living' },
  { key: 'transfer', label: 'Transfer' },
  { key: 'correction', label: 'Correction' },
  { key: 'other', label: 'Other' }
] as const
export const PLAN_KINDS = [
  { key: 'medical', label: 'Medical' },
  { key: 'dental', label: 'Dental' },
  { key: 'vision', label: 'Vision' },
  { key: 'life', label: 'Life' },
  { key: 'disability', label: 'Disability' },
  { key: 'retirement', label: 'Retirement' },
  { key: 'hsa', label: 'HSA / FSA' },
  { key: 'other', label: 'Other' }
] as const
export const COVERAGES = [
  { key: 'employee', label: 'Employee only' },
  { key: 'employee_spouse', label: 'Employee + spouse' },
  { key: 'employee_children', label: 'Employee + children' },
  { key: 'family', label: 'Family' },
  { key: 'waived', label: 'Waived' }
] as const
export const PAY_FREQUENCIES = [
  { key: 'weekly', label: 'Every week' },
  { key: 'biweekly', label: 'Every two weeks' },
  { key: 'semimonthly', label: 'Twice a month' },
  { key: 'monthly', label: 'Once a month' }
] as const
export const EMPLOYMENT_TYPES = [
  { key: 'full_time', label: 'Full-time' },
  { key: 'part_time', label: 'Part-time' },
  { key: 'seasonal', label: 'Seasonal' },
  { key: 'temporary', label: 'Temporary' },
  { key: 'contractor', label: 'Contractor' }
] as const
export const LEAVE_COLORS = ['violet', 'blue', 'green', 'amber', 'red', 'slate'] as const
export const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'] as const

export const attendanceLabel = labelOf(ATTENDANCE_KINDS)
export const absenceLabel = labelOf(ABSENCE_REASONS)
export const separationLabel = labelOf(SEPARATION_TYPES)
export const ownerLabel = labelOf(STEP_OWNERS)
export const jobStatusLabel = labelOf(JOB_STATUSES)
export const stageLabel = labelOf([...STAGES, ...CLOSED_STAGES])
export const sourceLabel = labelOf(SOURCES)
export const recommendationLabel = labelOf(RECOMMENDATIONS)
export const reviewStatusLabel = labelOf(REVIEW_STATUSES)
export const ratingLabel = labelOf(RATINGS)
export const caseKindLabel = labelOf(CASE_KINDS)
export const caseStatusLabel = labelOf(CASE_STATUSES)
export const severityLabel = labelOf(SEVERITIES)
export const outcomeLabel = labelOf(OUTCOMES)
export const caseRoleLabel = labelOf(CASE_ROLES)
export const fileCategoryLabel = labelOf(FILE_CATEGORIES)
export const payReasonLabel = labelOf(PAY_REASONS)
export const planKindLabel = labelOf(PLAN_KINDS)
export const coverageLabel = labelOf(COVERAGES)
export const employmentTypeLabel = labelOf(EMPLOYMENT_TYPES)

/** Files kept apart from the general employee file: only people who manage HR records open them. */
export const RESTRICTED_CATEGORIES = ['i9', 'medical', 'tax']

/** What an employee may upload for themselves. */
export const EMPLOYEE_UPLOAD_CATEGORIES = ['license', 'certification', 'policy', 'other']

// ---------------------------------------------------------------------------
// Dates, numbers
// ---------------------------------------------------------------------------

const ISO = /^\d{4}-\d{2}-\d{2}$/

export const isDay = (value: string) =>
  ISO.test(value) && new Date(value + 'T00:00:00Z').toISOString().slice(0, 10) === value

export const addDays = (day: string, days: number) =>
  new Date(Date.parse(day + 'T12:00:00Z') + days * 86_400_000).toISOString().slice(0, 10)

export const daysBetween = (from: string, to: string) =>
  Math.round((Date.parse(to + 'T12:00:00Z') - Date.parse(from + 'T12:00:00Z')) / 86_400_000)

export const weekday = (day: string) => new Date(day + 'T12:00:00Z').getUTCDay()

/** Hours without trailing zeros: 8, 7.5. */
export const hours = (value: number | string | null | undefined) => String(Math.round(Number(value || 0) * 100) / 100)

export const money = (value: number | string | null | undefined, cents = true) =>
  Number(value || 0).toLocaleString('en-US', {
    style: 'currency',
    currency: 'USD',
    minimumFractionDigits: cents ? 2 : 0,
    maximumFractionDigits: cents ? 2 : 0
  })

export const payText = (type: string | null | undefined, rate: number | string | null | undefined) =>
  type && rate ? (type === 'hourly' ? `${money(rate)} / hour` : `${money(rate, false)} / year`) : 'Not entered'

/** Years and months worked: "3 yr 2 mo". */
export const tenure = (hired: string | null | undefined, today: string) => {
  if (!hired || hired > today) return ''
  const [y1, m1, d1] = hired.split('-').map(Number) as [number, number, number]
  const [y2, m2, d2] = today.split('-').map(Number) as [number, number, number]
  const months = (y2 - y1) * 12 + (m2 - m1) - (d2 < d1 ? 1 : 0)
  const years = Math.floor(months / 12)

  return [years ? `${years} yr` : '', months % 12 || !years ? `${months % 12} mo` : ''].filter(Boolean).join(' ')
}

/** "Sep 3" or "Sep 3 – 7" or "Sep 28 – Oct 2". */
export const daySpan = (from: string, to: string) => {
  const format = (day: string, options: Intl.DateTimeFormatOptions) =>
    new Date(day + 'T12:00:00Z').toLocaleDateString('en-US', { timeZone: 'UTC', ...options })

  const start = format(from, { month: 'short', day: 'numeric' })

  if (from === to) return start

  return `${start} – ${from.slice(0, 7) === to.slice(0, 7) ? format(to, { day: 'numeric' }) : format(to, { month: 'short', day: 'numeric' })}`
}

/** The date a number of business days (Monday to Friday) after a day. */
export const addBusinessDays = (day: string, count: number) => {
  let current = day

  for (let left = count; left > 0; ) {
    current = addDays(current, 1)
    if (weekday(current) !== 0 && weekday(current) !== 6) left -= 1
  }

  return current
}

// ---------------------------------------------------------------------------
// New hire paperwork
// ---------------------------------------------------------------------------

export type HrProfile = {
  i9_section1_on?: string | null
  i9_section2_on?: string | null
  i9_reverify_on?: string | null
  w4_on?: string | null
  state_tax_on?: string | null
  direct_deposit_on?: string | null
  new_hire_reported_on?: string | null
}

export type PaperworkItem = { key: string; label: string; done: string | null; due: string | null; overdue: boolean }

/** Each form with when it was completed, or when it was due. Section 2 is due three business days after the first day. */
export const paperwork = (profile: HrProfile | null, hired: string | null, today: string): PaperworkItem[] => {
  const due: Record<string, string | null> = {
    i9_section1_on: hired,
    i9_section2_on: hired && addBusinessDays(hired, 3),
    w4_on: hired,
    state_tax_on: hired,
    direct_deposit_on: null,
    new_hire_reported_on: hired && addDays(hired, 20)
  }

  return PROFILE_FORMS.map(form => {
    const done = profile?.[form.key] || null
    const dueOn = due[form.key] ?? null

    return { key: form.key, label: form.label, done, due: dueOn, overdue: !done && Boolean(dueOn) && dueOn! < today }
  })
}

// ---------------------------------------------------------------------------
// Attendance
// ---------------------------------------------------------------------------

export type AttendanceSettings = {
  step_coaching: number | null
  step_verbal: number | null
  step_written: number | null
  step_final: number | null
  step_termination: number | null
}

export type AttendanceRow = {
  points: number | string
  event_on: string
  counts_until: string
  removed_at?: string | null
}

/** Points counting today. The day an entry runs out no longer counts. */
export const attendancePoints = (rows: AttendanceRow[], today: string) =>
  Math.round(
    rows
      .filter(row => !row.removed_at && row.event_on <= today && row.counts_until > today)
      .reduce((sum, row) => sum + Number(row.points), 0) * 100
  ) / 100

const STEPS = [
  { setting: 'step_termination', action: 'termination', label: 'Termination review' },
  { setting: 'step_final', action: 'final_warning', label: 'Final written warning' },
  { setting: 'step_written', action: 'written_warning', label: 'Written warning' },
  { setting: 'step_verbal', action: 'verbal_warning', label: 'Verbal warning' },
  { setting: 'step_coaching', action: 'coaching', label: 'Documented coaching' }
] as const

/** The highest step these points have reached, and how far the next one is. */
export const attendanceStep = (points: number, settings: AttendanceSettings) => {
  const steps = STEPS.filter(step => settings[step.setting] !== null && settings[step.setting] !== undefined).map(
    step => ({
      action: step.action as string,
      label: step.label as string,
      at: Number(settings[step.setting])
    })
  )

  const reached = steps.filter(step => points >= step.at).sort((a, b) => b.at - a.at)[0] || null
  const next = steps.filter(step => points < step.at).sort((a, b) => a.at - b.at)[0] || null

  return { reached, next }
}

// ---------------------------------------------------------------------------
// Onboarding
// ---------------------------------------------------------------------------

export type StepLike = { status: string; due_on: string; owner: string }

export const journeyProgress = (steps: StepLike[], today: string) => {
  const done = steps.filter(step => step.status !== 'open').length

  return {
    done,
    total: steps.length,
    percent: steps.length ? Math.round((done / steps.length) * 100) : 100,
    overdue: steps.filter(step => step.status === 'open' && step.due_on < today).length
  }
}

/** "Before the first day", "First day", "First week"… so a long checklist reads in order. */
export const stepPhase = (due: string, anchor: string, kind: string) => {
  const days = daysBetween(anchor, due)

  if (kind === 'offboarding') return days < 0 ? 'Before the last day' : days === 0 ? 'Last day' : 'After they leave'
  if (days < 0) return 'Before the first day'
  if (days === 0) return 'First day'
  if (days <= 7) return 'First week'
  if (days <= 31) return 'First month'

  return 'First 90 days'
}

// ---------------------------------------------------------------------------
// Reviews
// ---------------------------------------------------------------------------

export type ReviewQuestion = { key: string; prompt: string; help?: string; kind: 'rating' | 'text' }
export type ReviewAnswers = Record<string, { rating?: number | null; text?: string | null }>

/** Only answers to this review's own questions, with ratings 1 to 5 and text up to 4,000 characters. */
export const cleanAnswers = (questions: ReviewQuestion[], raw: unknown): ReviewAnswers => {
  const input = (raw && typeof raw === 'object' ? raw : {}) as Record<string, any>
  const out: ReviewAnswers = {}

  for (const question of questions) {
    const answer = input[question.key]

    if (!answer || typeof answer !== 'object') continue
    const rating = Number(answer.rating)

    const text = String(answer.text ?? '')
      .trim()
      .slice(0, 4000)

    out[question.key] = {
      ...(question.kind === 'rating' && Number.isInteger(rating) && rating >= 1 && rating <= 5 ? { rating } : {}),
      ...(text ? { text } : {})
    }
  }

  return out
}

export const unanswered = (questions: ReviewQuestion[], answers: ReviewAnswers) =>
  questions.filter(question =>
    question.kind === 'rating' ? !answers[question.key]?.rating : !answers[question.key]?.text
  )

export const overallRating = (questions: ReviewQuestion[], answers: ReviewAnswers) => {
  const ratings = questions
    .filter(question => question.kind === 'rating')
    .map(question => answers[question.key]?.rating)
    .filter((value): value is number => Boolean(value))

  return ratings.length
    ? Math.round((ratings.reduce((sum, value) => sum + value, 0) / ratings.length) * 100) / 100
    : null
}

/** One question per line. "Prompt | help" adds a hint; a line starting with "* " asks for a written answer. */
export const parseQuestions = (text: string): ReviewQuestion[] => {
  const used = new Set<string>()

  return text
    .split(/\r?\n/)
    .map(line => line.trim())
    .filter(Boolean)
    .map(line => {
      const written = line.startsWith('* ')
      const [prompt = '', help = ''] = (written ? line.slice(2) : line).split('|').map(part => part.trim())

      const base =
        prompt
          .toLowerCase()
          .replace(/[^a-z0-9]+/g, '_')
          .replace(/^_+|_+$/g, '')
          .slice(0, 40) || 'question'

      let key = base

      for (let n = 2; used.has(key); n += 1) key = `${base}_${n}`
      used.add(key)

      return {
        key,
        prompt: prompt.slice(0, 300),
        ...(help ? { help: help.slice(0, 300) } : {}),
        kind: written ? ('text' as const) : ('rating' as const)
      }
    })
    .filter(question => question.prompt)
}

export const questionsText = (questions: ReviewQuestion[]) =>
  questions
    .map(
      question =>
        (question.kind === 'text' ? '* ' : '') + question.prompt + (question.help ? ' | ' + question.help : '')
    )
    .join('\n')

// ---------------------------------------------------------------------------
// Payroll
// ---------------------------------------------------------------------------

export type PayrollLeave = { code: string; name: string; paid: boolean; hours: number }
export type PayrollDeduction = { code: string; name: string; amount: number }
export type PayrollLine = {
  employee_number: string | null
  employee_name: string
  pay_type: string | null
  rate: number | string | null
  overtime_eligible: boolean
  regular_hours: number | string
  overtime_hours: number | string
  holiday_hours: number | string
  leave: PayrollLeave[]
  deductions: PayrollDeduction[]
}

export const PERIODS_PER_YEAR: Record<string, number> = { weekly: 52, biweekly: 26, semimonthly: 24, monthly: 12 }

const cents = (value: number) => Math.round(value * 100) / 100

/**
 * A before-tax estimate to check the run against, not a pay stub. Hourly: hours times rate, overtime at 1.5. Salary: one
 * period's share, less unpaid time off at the salary's hourly equivalent (2,080 hours a year).
 */
export const estimatedGross = (line: PayrollLine, frequency: string) => {
  const rate = Number(line.rate || 0)

  if (!rate) return 0

  if (line.pay_type === 'salary') {
    const unpaid = line.leave.filter(item => !item.paid).reduce((sum, item) => sum + Number(item.hours), 0)

    return cents(Math.max(0, rate / (PERIODS_PER_YEAR[frequency] || 26) - (rate / 2080) * unpaid))
  }

  const paid = line.leave.filter(item => item.paid).reduce((sum, item) => sum + Number(item.hours), 0)

  return cents(
    rate * (Number(line.regular_hours) + Number(line.holiday_hours) + paid) +
      rate * (line.overtime_eligible ? 1.5 : 1) * Number(line.overtime_hours)
  )
}

export const PAYROLL_HEADER = [
  'Period start',
  'Period end',
  'Pay date',
  'Employee number',
  'Employee name',
  'Type',
  'Code',
  'Description',
  'Hours',
  'Rate',
  'Amount'
]

/** One row per employee and earning or deduction, the shape most payroll imports take. */
export const payrollRows = (run: { period_start: string; period_end: string; pay_on: string }, lines: PayrollLine[]) =>
  lines.flatMap(line => {
    const base = [run.period_start, run.period_end, run.pay_on, line.employee_number || '', line.employee_name]
    const hourly = line.pay_type === 'hourly' ? Number(line.rate) : null

    const earning = (code: string, label: string, count: number, rate: number | null) =>
      count > 0
        ? [
            [
              ...base,
              'Earning',
              code,
              label,
              hours(count),
              rate === null ? '' : rate.toFixed(2),
              rate === null ? '' : cents(rate * count).toFixed(2)
            ]
          ]
        : []

    return [
      ...earning(
        line.pay_type === 'salary' ? 'SAL' : 'REG',
        line.pay_type === 'salary' ? 'Salary' : 'Regular',
        Number(line.regular_hours),
        hourly
      ),
      ...earning(
        'OT',
        'Overtime',
        Number(line.overtime_hours),
        hourly === null ? null : hourly * (line.overtime_eligible ? 1.5 : 1)
      ),
      ...earning('HOL', 'Holiday', Number(line.holiday_hours), hourly),
      ...line.leave.flatMap(item => earning(item.code, item.name, Number(item.hours), item.paid ? hourly : 0)),
      ...line.deductions.map(item => [
        ...base,
        'Deduction',
        item.code,
        item.name,
        '',
        '',
        Number(item.amount).toFixed(2)
      ])
    ]
  })

/** The pay period holding a day, from the first period's start. */
export const payPeriod = (frequency: string, firstStart: string, day: string) => {
  const [year, month, date] = day.split('-').map(Number) as [number, number, number]
  const iso = (y: number, m: number, d: number) => new Date(Date.UTC(y, m - 1, d)).toISOString().slice(0, 10)

  if (frequency === 'monthly') return { start: iso(year, month, 1), end: iso(year, month + 1, 0) }
  if (frequency === 'semimonthly')
    return date <= 15
      ? { start: iso(year, month, 1), end: iso(year, month, 15) }
      : { start: iso(year, month, 16), end: iso(year, month + 1, 0) }
  const length = frequency === 'weekly' ? 7 : 14
  const start = addDays(firstStart, Math.floor(daysBetween(firstStart, day) / length) * length)

  return { start, end: addDays(start, length - 1) }
}

// ---------------------------------------------------------------------------
// Workforce figures
// ---------------------------------------------------------------------------

export type WorkforcePerson = { hire_date: string | null; termination_date: string | null; employment_status: string }

const employedOn = (person: WorkforcePerson, day: string) =>
  (person.hire_date || '0000') <= day &&
  (person.employment_status === 'terminated'
    ? Boolean(person.termination_date) && person.termination_date! > day
    : true)

/** Twelve months of headcount at month end with hires and leavers, and turnover: leavers over average headcount. */
export const workforceTrend = (people: WorkforcePerson[], today: string) => {
  const [year, month] = today.split('-').map(Number) as [number, number]

  const months = Array.from({ length: 12 }, (_, index) => {
    const start = new Date(Date.UTC(year, month - 12 + index, 1)).toISOString().slice(0, 10)
    const last = new Date(Date.UTC(year, month - 11 + index, 0)).toISOString().slice(0, 10)
    const end = last > today ? today : last

    return {
      month: start.slice(0, 7),
      headcount: people.filter(person => employedOn(person, end)).length,
      hired: people.filter(person => person.hire_date && person.hire_date >= start && person.hire_date <= end).length,
      left: people.filter(
        person =>
          person.employment_status === 'terminated' &&
          person.termination_date &&
          person.termination_date >= start &&
          person.termination_date <= end
      ).length
    }
  })

  const average = months.reduce((sum, item) => sum + item.headcount, 0) / 12
  const left = months.reduce((sum, item) => sum + item.left, 0)

  return {
    months,
    turnover: average ? Math.round((left / average) * 1000) / 10 : 0,
    left,
    hired: months.reduce((sum, item) => sum + item.hired, 0)
  }
}

/** Common US holidays for a year, on the day they are observed when they fall on a weekend. */
export const usHolidays = (year: number) => {
  const day = (month: number, date: number) => new Date(Date.UTC(year, month - 1, date)).toISOString().slice(0, 10)

  const observed = (value: string) =>
    weekday(value) === 6 ? addDays(value, -1) : weekday(value) === 0 ? addDays(value, 1) : value

  const nth = (month: number, dow: number, n: number) =>
    addDays(day(month, 1), ((dow - weekday(day(month, 1)) + 7) % 7) + (n - 1) * 7)

  const lastMonday = addDays(day(5, 31), -((weekday(day(5, 31)) + 6) % 7))

  return [
    { name: "New Year's Day", day: observed(day(1, 1)) },
    { name: 'Memorial Day', day: lastMonday },
    { name: 'Independence Day', day: observed(day(7, 4)) },
    { name: 'Labor Day', day: nth(9, 1, 1) },
    { name: 'Thanksgiving Day', day: nth(11, 4, 4) },
    { name: 'Christmas Day', day: observed(day(12, 25)) }
  ]
}
