import 'server-only'

import {
  balancesFrom,
  currentPay,
  type HrSession,
  isCurrent,
  listAttendance,
  listEnrollments,
  listFiles,
  listJourneys,
  listLeave,
  listLeaveTypes,
  listLedger,
  listPay,
  listPlans,
  listProfiles,
  type StaffRight
} from '@/lib/forgeHr'
import {
  attendanceLabel,
  coverageLabel,
  employmentTypeLabel,
  fileCategoryLabel,
  hours,
  payReasonLabel,
  PROFILE_FORMS,
  RESTRICTED_CATEGORIES,
  separationLabel,
  tenure
} from '@/lib/forgeHrRules'

/** Slice 49: HR downloads. Each needs its own right and holds only the people that right reaches. */

type Table = { header: string[]; rows: unknown[][] }

export type HrReport = {
  key: string
  name: string
  description: string
  right: StaffRight
  build: (session: HrSession) => Promise<Table>
}

const base = ['Employee number', 'Employee', 'Job', 'Department', 'Location']

const lead = (session: HrSession, id: string) => {
  const person = session.person(id)

  return [person?.employee_number, person?.name, person?.job, person?.department, person?.location]
}

export const HR_REPORTS: HrReport[] = [
  {
    key: 'roster',
    name: 'Employee roster',
    description: 'Current employees with job, supervisor, hire date and years with the company.',
    right: 'view',
    build: async session => ({
      header: [...base, 'Supervisor', 'Employment type', 'Status', 'Hired', 'With us', 'Email', 'Phone'],
      rows: session
        .reachable('view')
        .map(person => [
          ...lead(session, person.id),
          session.name(person.supervisor_id),
          employmentTypeLabel(person.employment_type),
          person.employment_status === 'leave' ? 'On leave' : 'Active',
          person.hire_date,
          tenure(person.hire_date, session.today),
          person.email,
          person.phone
        ])
    })
  },
  {
    key: 'balances',
    name: 'Time off balances',
    description: 'Hours left, booked, used and waiting for each kind of time off.',
    right: 'timeOff',
    build: async session => {
      const [types, ledger, requests] = await Promise.all([
        listLeaveTypes(session.organizationId),
        listLedger(session.organizationId),
        listLeave(session.organizationId, { status: ['pending'] })
      ])

      return {
        header: [...base, 'Kind', 'Left', 'Booked', 'Used this year', 'Waiting'],
        rows: session.reachable('timeOff').flatMap(person =>
          balancesFrom(
            types,
            ledger.filter(entry => entry.personnel_id === person.id),
            requests.filter(request => request.personnel_id === person.id),
            session.today
          ).map(balance => [
            ...lead(session, person.id),
            balance.type.name,
            hours(balance.available),
            hours(balance.booked),
            hours(balance.used),
            hours(balance.waiting)
          ])
        )
      }
    }
  },
  {
    key: 'time-off',
    name: 'Time off taken',
    description: 'Approved time off in the last 12 months and what is booked ahead.',
    right: 'timeOff',
    build: async session => {
      const from = `${Number(session.today.slice(0, 4)) - 1}${session.today.slice(4) === '-02-29' ? '-02-28' : session.today.slice(4)}`
      const requests = await listLeave(session.organizationId, { status: ['approved'], from })

      return {
        header: [...base, 'Kind', 'First day', 'Last day', 'Hours'],
        rows: requests
          .filter(request => session.can('timeOff', session.person(request.personnel_id)))
          .map(request => [
            ...lead(session, request.personnel_id),
            request.type?.name,
            request.start_on,
            request.end_on,
            hours(request.total_hours)
          ])
      }
    }
  },
  {
    key: 'attendance',
    name: 'Attendance points',
    description: 'Every entry still counting, with its points and the date it drops off.',
    right: 'timeOff',
    build: async session => ({
      header: [...base, 'Date', 'What happened', 'Minutes', 'Excused or protected', 'Points', 'Counts until', 'Note'],
      rows: (await listAttendance(session.organizationId, { countingOn: session.today }))
        .filter(row => session.can('timeOff', session.person(row.personnel_id)))
        .map(row => [
          ...lead(session, row.personnel_id),
          row.event_on,
          attendanceLabel(row.kind),
          row.minutes,
          row.protected_leave ? 'Protected' : row.excused ? 'Excused' : '',
          hours(row.points),
          row.counts_until,
          row.note
        ])
    })
  },
  {
    key: 'forms',
    name: 'New hire forms',
    description: 'Dates each current employee completed the I-9, W-4 and other hiring forms.',
    right: 'manage',
    build: async session => {
      const profiles = new Map(
        (await listProfiles(session.organizationId)).map(profile => [profile.personnel_id, profile])
      )

      return {
        header: [...base, 'Hired', ...PROFILE_FORMS.map(form => form.label), 'I-9 recheck'],
        rows: session.reachable('manage').map(person => {
          const profile = profiles.get(person.id)

          return [
            ...lead(session, person.id),
            person.hire_date,
            ...PROFILE_FORMS.map(form => profile?.[form.key]),
            profile?.i9_reverify_on
          ]
        })
      }
    }
  },
  {
    key: 'expiring',
    name: 'Licenses and files that expire',
    description: 'Employee files with an expiration date, soonest first.',
    right: 'view',
    build: async session => ({
      header: [...base, 'File', 'Kind', 'Expires'],
      rows: (await listFiles(session.organizationId, { expiringBy: '9999-12-31' }))
        .filter(file => {
          const person = session.person(file.personnel_id)

          return (
            person &&
            isCurrent(person) &&
            session.can('view', person) &&
            (session.can('manage', person) || !RESTRICTED_CATEGORIES.includes(file.category))
          )
        })
        .sort((a, b) => a.expires_on!.localeCompare(b.expires_on!))
        .map(file => [
          ...lead(session, file.personnel_id!),
          file.name,
          fileCategoryLabel(file.category),
          file.expires_on
        ])
    })
  },
  {
    key: 'separations',
    name: 'People who left',
    description: 'Separations with the last day, reason and whether you would hire them again.',
    right: 'manage',
    build: async session => {
      const journeys = (await listJourneys(session.organizationId)).filter(
        journey => journey.kind === 'offboarding' && journey.status !== 'canceled'
      )

      return {
        header: [...base, 'Hired', 'Last day', 'Reason', 'Would hire again'],
        rows: session.people
          .filter(person => person.employment_status === 'terminated' && session.can('manage', person))
          .map(person => {
            const journey = journeys.find(item => item.personnel_id === person.id)

            return [
              ...lead(session, person.id),
              person.hire_date,
              person.termination_date,
              separationLabel(journey?.separation_type),
              journey?.rehire_eligible === undefined || journey.rehire_eligible === null
                ? ''
                : journey.rehire_eligible
                  ? 'Yes'
                  : 'No'
            ]
          })
      }
    }
  },
  {
    key: 'pay',
    name: 'Current pay',
    description: 'Each current employee’s pay, when it started and why it last changed.',
    right: 'payView',
    build: async session => {
      const pay = await listPay(session.organizationId)

      return {
        header: [...base, 'Pay type', 'Rate', 'Since', 'Last change', 'Paid overtime'],
        rows: session.reachable('payView').map(person => {
          const now = currentPay(pay, person.id, session.today)

          return [
            ...lead(session, person.id),
            now?.pay_type,
            now?.rate,
            now?.effective_on,
            payReasonLabel(now?.reason),
            now ? (now.overtime_eligible ? 'Yes' : 'No') : ''
          ]
        })
      }
    }
  },
  {
    key: 'benefits',
    name: 'Benefit enrollments',
    description: 'Who is enrolled in what, with employee and company costs per paycheck.',
    right: 'payView',
    build: async session => {
      const [plans, enrollments] = await Promise.all([
        listPlans(session.organizationId),
        listEnrollments(session.organizationId)
      ])

      return {
        header: [...base, 'Plan', 'Coverage', 'Employee pays', 'Company pays', 'From', 'To'],
        rows: enrollments
          .filter(item => session.can('payView', session.person(item.personnel_id)))
          .map(item => [
            ...lead(session, item.personnel_id),
            plans.find(plan => plan.id === item.plan_id)?.name,
            coverageLabel(item.coverage),
            item.employee_cost,
            item.employer_cost,
            item.start_on,
            item.end_on
          ])
      }
    }
  }
]
