import type { Absence, HrSettings, Job, LeaveType, Pay, Plan, ProfileRow } from '@/lib/forgeHr'
import {
  ABSENCE_REASONS,
  ABSENCE_SCHEDULES,
  ATTENDANCE_KINDS,
  EMPLOYMENT_TYPES,
  LEAVE_COLORS,
  PAY_REASONS,
  PAY_TYPES,
  PLAN_KINDS,
  PROFILE_FORMS,
  SEPARATION_TYPES,
  WEEKDAYS
} from '@/lib/forgeHrRules'

import type { Choice, Field } from './HrForm'

/** Slice 49: the fields of HR forms used in more than one place. */

const person = (people?: Choice[]): Field[] =>
  people ? [{ name: 'personnel_id', label: 'Employee', type: 'select', options: people, required: true }] : []

export const enterLeaveFields = (types: LeaveType[], people?: Choice[], override = false): Field[] => [
  ...person(people),
  {
    name: 'leave_type_id',
    label: 'Kind of time off',
    type: 'select',
    required: true,
    options: types.map(type => ({ key: type.id, label: type.name }))
  },
  { name: 'start_on', label: 'First day', type: 'date', half: true, required: true },
  { name: 'end_on', label: 'Last day', type: 'date', half: true, help: 'Leave blank for one day.' },
  { name: 'partial_hours', label: 'Hours, for part of one day', type: 'number', half: true, step: '0.25' },
  { name: 'note', label: 'Note', type: 'textarea', rows: 2, help: "Don't enter medical details." },
  ...(override
    ? [{ name: 'override', label: 'Allow it even if the balance goes below zero', type: 'check' } as Field]
    : [])
]

export const attendanceFields = (today: string, people?: Choice[]): Field[] => [
  ...person(people),
  { name: 'kind', label: 'What happened', type: 'select', options: [...ATTENDANCE_KINDS], required: true, half: true },
  { name: 'event_on', label: 'Date', type: 'date', required: true, value: today, half: true },
  {
    name: 'minutes',
    label: 'Minutes',
    type: 'number',
    half: true,
    when: { field: 'kind', is: ['late', 'left_early'] }
  },
  { name: 'excused', label: 'Excused', type: 'check', help: 'Kept on record with no points.' },
  {
    name: 'protected_leave',
    label: 'Covered by protected leave',
    type: 'check',
    help: 'FMLA, sick leave law, military, jury duty or an accommodation. No points.'
  },
  { name: 'note', label: 'Note', type: 'textarea', rows: 2, help: "Don't enter medical details." }
]

export const absenceFields = (today: string, people?: Choice[], absence?: Absence): Field[] => [
  ...person(people),
  {
    name: 'reason',
    label: 'Reason',
    type: 'select',
    options: [...ABSENCE_REASONS],
    required: true,
    half: true,
    value: absence?.reason
  },
  {
    name: 'schedule',
    label: 'How it is taken',
    type: 'select',
    options: [...ABSENCE_SCHEDULES],
    required: true,
    half: true,
    value: absence?.schedule || 'continuous'
  },
  {
    name: 'start_on',
    label: 'First day out',
    type: 'date',
    required: true,
    half: true,
    value: absence?.start_on || today
  },
  { name: 'expected_return_on', label: 'Expected back', type: 'date', half: true, value: absence?.expected_return_on },
  {
    name: 'is_protected',
    label: 'Job-protected leave',
    type: 'check',
    value: absence?.is_protected,
    help: 'No attendance points while they are out all at once.'
  },
  {
    name: 'hours_allowed',
    label: 'Hours allowed',
    type: 'number',
    half: true,
    value: absence?.hours_allowed,
    help: 'FMLA is up to 12 workweeks, 480 hours for a 40-hour week.'
  },
  {
    name: 'certification_due_on',
    label: 'Certification due',
    type: 'date',
    half: true,
    value: absence?.certification_due_on
  },
  {
    name: 'certification_received_on',
    label: 'Certification received',
    type: 'date',
    half: true,
    value: absence?.certification_received_on
  },
  {
    name: 'notes',
    label: 'Notes',
    type: 'textarea',
    rows: 3,
    value: absence?.notes,
    help: 'Leave out the diagnosis. Put medical papers under Files as Medical, which only HR record managers open.'
  }
]

export const offboardFields = (today: string, checklists: Choice[], people?: Choice[]): Field[] => [
  ...person(people),
  { name: 'anchor_on', label: 'Last day', type: 'date', required: true, half: true, value: today },
  {
    name: 'separation_type',
    label: 'Why they are leaving',
    type: 'select',
    options: [...SEPARATION_TYPES],
    required: true,
    half: true
  },
  { name: 'separation_reason', label: 'Details', type: 'textarea', rows: 3 },
  {
    name: 'rehire_eligible',
    label: 'Would you hire them again?',
    type: 'select',
    half: true,
    required: true,
    options: [
      { key: 'yes', label: 'Yes' },
      { key: 'no', label: 'No' }
    ]
  },
  {
    name: 'checklist_id',
    label: 'Checklist',
    type: 'select',
    options: checklists,
    required: true,
    half: true,
    value: checklists[0]?.key
  }
]

export const onboardFields = (checklists: Choice[], people?: Choice[], first?: string | null): Field[] => [
  ...person(people),
  { name: 'anchor_on', label: 'First day', type: 'date', required: true, half: true, value: first },
  {
    name: 'checklist_id',
    label: 'Checklist',
    type: 'select',
    options: checklists,
    required: true,
    half: true,
    value: checklists[0]?.key
  }
]

export const payFields = (today: string, people?: Choice[], current?: Pay | null): Field[] => [
  ...person(people),
  {
    name: 'pay_type',
    label: 'Pay',
    type: 'select',
    options: [...PAY_TYPES],
    required: true,
    half: true,
    value: current?.pay_type || 'hourly'
  },
  {
    name: 'rate',
    label: 'Amount',
    type: 'number',
    step: '0.01',
    required: true,
    half: true,
    value: current?.rate,
    help: 'Per hour, or per year for salary.'
  },
  { name: 'effective_on', label: 'Starts on', type: 'date', required: true, half: true, value: today },
  { name: 'reason', label: 'Reason', type: 'select', options: [...PAY_REASONS], required: true, half: true },
  {
    name: 'overtime_eligible',
    label: 'Paid overtime',
    type: 'check',
    value: current ? current.overtime_eligible : true
  },
  { name: 'note', label: 'Note', type: 'textarea', rows: 2 }
]

export const planFields = (plan?: Plan): Field[] => [
  { name: 'name', label: 'Plan name', required: true, half: true, value: plan?.name },
  {
    name: 'kind',
    label: 'Kind',
    type: 'select',
    options: [...PLAN_KINDS],
    required: true,
    half: true,
    value: plan?.kind
  },
  { name: 'provider', label: 'Provider', half: true, value: plan?.provider },
  {
    name: 'waiting_days',
    label: 'Days before new hires can join',
    type: 'number',
    half: true,
    value: plan?.waiting_days ?? 0
  },
  {
    name: 'employee_cost',
    label: 'Employee pays each paycheck',
    type: 'number',
    step: '0.01',
    half: true,
    value: plan?.employee_cost ?? 0
  },
  {
    name: 'employer_cost',
    label: 'Company pays each paycheck',
    type: 'number',
    step: '0.01',
    half: true,
    value: plan?.employer_cost ?? 0
  },
  {
    name: 'payroll_code',
    label: 'Payroll code',
    half: true,
    value: plan?.payroll_code,
    help: 'The deduction code in your payroll system.'
  },
  { name: 'notes', label: 'Notes', type: 'textarea', rows: 2, value: plan?.notes }
]

export const jobFields = (
  choices: { locations: Choice[]; departments: Choice[]; positions: Choice[] },
  supervisors: Choice[],
  job?: Job
): Field[] => [
  { name: 'title', label: 'Job title', required: true, value: job?.title },
  {
    name: 'location_id',
    label: 'Location',
    type: 'select',
    options: choices.locations,
    half: true,
    value: job?.location_id || (choices.locations.length === 1 ? choices.locations[0]!.key : '')
  },
  {
    name: 'department_id',
    label: 'Department',
    type: 'select',
    options: choices.departments,
    half: true,
    value: job?.department_id
  },
  {
    name: 'position_id',
    label: 'Position',
    type: 'select',
    options: choices.positions,
    half: true,
    value: job?.position_id
  },
  {
    name: 'hiring_manager_id',
    label: 'Reports to',
    type: 'select',
    options: supervisors,
    half: true,
    value: job?.hiring_manager_id
  },
  {
    name: 'employment_type',
    label: 'Employment type',
    type: 'select',
    options: [...EMPLOYMENT_TYPES],
    half: true,
    required: true,
    value: job?.employment_type || 'full_time'
  },
  {
    name: 'openings',
    label: 'Openings',
    type: 'number',
    step: '1',
    half: true,
    required: true,
    value: job?.openings || 1
  },
  {
    name: 'pay_type',
    label: 'Pay',
    type: 'select',
    options: [...PAY_TYPES],
    required: true,
    value: job?.pay_type || 'hourly'
  },
  { name: 'pay_min', label: 'Pay from', type: 'number', step: '0.01', half: true, value: job?.pay_min },
  { name: 'pay_max', label: 'Pay to', type: 'number', step: '0.01', half: true, value: job?.pay_max },
  { name: 'target_start_on', label: 'Needed by', type: 'date', half: true, value: job?.target_start_on },
  { name: 'description', label: 'Description', type: 'textarea', rows: 5, value: job?.description }
]

export const leaveTypeFields = (today: string, type?: LeaveType): Field[] => [
  { name: 'name', label: 'Name', required: true, half: true, value: type?.name },
  {
    name: 'color',
    label: 'Color',
    type: 'select',
    half: true,
    options: LEAVE_COLORS.map(color => ({ key: color, label: color[0]!.toUpperCase() + color.slice(1) })),
    value: type?.color || 'violet'
  },
  { name: 'is_paid', label: 'Paid', type: 'check', half: true, value: type ? type.is_paid : true },
  {
    name: 'is_protected',
    label: 'Protected by law',
    type: 'check',
    half: true,
    value: type?.is_protected,
    help: 'Never earns attendance points.'
  },
  { name: 'heading1', label: 'Balance', type: 'heading' },
  {
    name: 'accrual',
    label: 'How it is earned',
    type: 'select',
    required: true,
    value: type?.accrual || 'none',
    options: [
      { key: 'none', label: 'Not earned automatically' },
      { key: 'yearly', label: 'All at once each January' },
      { key: 'monthly', label: 'A little each month' }
    ]
  },
  {
    name: 'tracks_balance',
    label: 'Keep a balance',
    type: 'check',
    value: type?.tracks_balance,
    when: { field: 'accrual', is: ['none', ''] }
  },
  {
    name: 'tiers',
    label: 'Hours per year, by years of service',
    type: 'textarea',
    rows: 3,
    value: type?.tiers.map(tier => `${tier.min_years}: ${tier.hours_per_year}`).join('\n'),
    help: 'One per line. "0: 40" and "2: 80" means 40 hours to start and 80 after two years.',
    when: { field: 'accrual', is: ['yearly', 'monthly'] }
  },
  {
    name: 'accrual_start_on',
    label: 'Starts earning on',
    type: 'date',
    half: true,
    value: type?.accrual_start_on || today,
    when: { field: 'accrual', is: ['yearly', 'monthly'] }
  },
  {
    name: 'waiting_days',
    label: 'Days before new hires earn it',
    type: 'number',
    step: '1',
    half: true,
    value: type?.waiting_days ?? 0,
    when: { field: 'accrual', is: ['yearly', 'monthly'] }
  },
  {
    name: 'max_balance',
    label: 'Most hours that can be held',
    type: 'number',
    half: true,
    value: type?.max_balance,
    help: 'Blank for no limit.',
    when: { field: 'accrual', is: ['yearly', 'monthly'] }
  },
  {
    name: 'carryover_max',
    label: 'Most hours that carry into a new year',
    type: 'number',
    half: true,
    value: type?.carryover_max,
    help: 'Blank for no limit. Some states don’t allow one.',
    when: { field: 'accrual', is: ['yearly', 'monthly'] }
  },
  ...EMPLOYMENT_TYPES.filter(item => item.key !== 'contractor').map(
    (item): Field => ({
      name: 'type_' + item.key,
      label: item.label + ' employees earn it',
      type: 'check',
      half: true,
      value: type ? type.employment_types.includes(item.key) : item.key === 'full_time',
      when: { field: 'accrual', is: ['yearly', 'monthly'] }
    })
  ),
  { name: 'heading2', label: 'Asking for it', type: 'heading' },
  {
    name: 'notice_days',
    label: "Days' notice needed",
    type: 'number',
    step: '1',
    half: true,
    value: type?.notice_days ?? 0
  },
  {
    name: 'payroll_code',
    label: 'Payroll code',
    half: true,
    value: type?.payroll_code,
    help: 'The earning code in your payroll system.'
  },
  { name: 'allow_negative', label: 'Employees can go below zero', type: 'check', value: type?.allow_negative }
]

export const workdayFields = (days: number[]): Field[] =>
  WEEKDAYS.map((label, index) => ({
    name: 'day_' + index,
    label,
    type: 'check',
    half: true,
    value: days.includes(index)
  }))

export const profileFields = (profile: ProfileRow | null): Field[] => [
  ...PROFILE_FORMS.map(
    (form): Field => ({ name: form.key, label: form.label, type: 'date', half: true, value: profile?.[form.key] })
  ),
  {
    name: 'i9_reverify_on',
    label: 'I-9 recheck due',
    type: 'date',
    half: true,
    value: profile?.i9_reverify_on,
    help: 'Only when a work authorization expires.'
  }
]

export const scheduleFields = (profile: ProfileRow | null, settings: HrSettings): Field[] => [
  {
    name: 'custom',
    label: 'Schedule',
    type: 'select',
    required: true,
    value: profile?.workdays ? 'yes' : 'no',
    options: [
      { key: 'no', label: 'Same as the company' },
      { key: 'yes', label: 'Different days or hours' }
    ]
  },
  ...workdayFields(profile?.workdays || settings.workdays).map(field => ({
    ...field,
    when: { field: 'custom', is: ['yes'] }
  })),
  {
    name: 'hours_per_day',
    label: 'Hours a day',
    type: 'number',
    half: true,
    value: profile?.hours_per_day || settings.hours_per_day,
    when: { field: 'custom', is: ['yes'] }
  }
]
