import { formatDate, formatLb, PERSONNEL_LIFT_MAX_PERCENT, personnelDayProblems, personnelNumbers } from '@/lib/forgeCraneRules'

type Plan = Record<string, any>

const lb = (value: unknown) => (value === null || value === undefined || value === '' ? '—' : formatLb(Number(value)))

/**
 * Port slice 20 follow-up: a personnel lift's 1926.1431 details (why a crane, the platform, its proof test, the 50%
 * limit) and the day's record (pre-lift meeting, trial lift). Used on the lift plan page and its print.
 */
const PersonnelLiftSummary = ({ plan, user }: { plan: Plan; user: (id: string | null | undefined) => string }) => {
  const numbers = personnelNumbers(plan)
  const day = personnelDayProblems(plan)

  const rows: [string, React.ReactNode][] = [
    ['Why a crane and platform', <span key='why' className='whitespace-pre-wrap'>{plan.personnel_justification || '—'}</span>],
    ['Platform', plan.platform_description || '—'],
    ['Rated capacity', lb(plan.platform_rated_capacity_lb)],
    ['Empty platform', lb(plan.platform_weight_lb)],
    ['People', `${plan.platform_occupants ?? '—'} of at most ${plan.platform_max_occupants ?? '—'}, ${lb(plan.occupant_weight_lb)}`],
    ['Tools and materials', lb(plan.platform_gear_weight_lb)],
    ['Loaded platform', lb(numbers.load)],
    [
      'Proof test',
      plan.proof_test_on
        ? `${formatDate(plan.proof_test_on)}, ${lb(plan.proof_test_load_lb)}${numbers.proofNeeded !== null ? ` (needs at least ${formatLb(numbers.proofNeeded)})` : ''}`
        : 'Not recorded'
    ],
    ['Capacity limit', `At most ${PERSONNEL_LIFT_MAX_PERCENT}% of the crane's capacity at the radius`],
    [
      'Pre-lift meeting',
      plan.prelift_meeting_on ? (
        <span key='meeting' data-personnel-meeting={plan.prelift_meeting_on}>
          {formatDate(plan.prelift_meeting_on)}
          {plan.prelift_meeting_by ? `, by ${user(plan.prelift_meeting_by)}` : ''}: <span className='whitespace-pre-wrap'>{plan.prelift_meeting_notes}</span>
        </span>
      ) : (
        'Not yet'
      )
    ],
    [
      'Trial lift',
      plan.trial_lift_on ? (
        <span key='trial' data-personnel-trial={plan.trial_lift_on}>
          {formatDate(plan.trial_lift_on)}
          {plan.trial_lift_by ? `, by ${user(plan.trial_lift_by)}` : ''}
          {plan.trial_lift_notes ? `: ${plan.trial_lift_notes}` : ''}
        </span>
      ) : (
        'Not yet'
      )
    ]
  ]

  return (
    <div className='flex flex-col gap-2 text-sm' data-personnel-summary>
      <dl className='grid gap-x-4 gap-y-1 sm:grid-cols-[12rem_1fr]'>
        {rows.map(([label, value]) => (
          <div key={label} className='contents'>
            <dt className='text-textSecondary'>{label}</dt>
            <dd>{value}</dd>
          </div>
        ))}
      </dl>
      {['approved', 'completed'].includes(plan.status) && day.length ? (
        <ul className='text-warning list-disc pl-5' data-personnel-day-problems>
          {day.map(problem => (
            <li key={problem}>{problem}</li>
          ))}
        </ul>
      ) : null}
    </div>
  )
}

export default PersonnelLiftSummary
