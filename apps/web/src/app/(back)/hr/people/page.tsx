import type { Metadata } from 'next'
import Link from 'next/link'
import { Button } from '@repo/ui/components/ui/button'

import { HrHeader, HrTabs } from '@/components/hr/HrBits'
import { PeopleGrid } from '@/components/hr/HrGrids'
import { hrPage, listAttendance, listFiles, listJourneys, listLeave, listProfiles, pointsByPerson } from '@/lib/forgeHr'
import {
  addDays,
  attendanceStep,
  daysBetween,
  employmentTypeLabel,
  paperwork,
  RESTRICTED_CATEGORIES,
  tenure
} from '@/lib/forgeHrRules'
import { formatDate } from '@/lib/forgeSupplyRules'

export const metadata: Metadata = { title: 'HR People' }

/** Slice 49: everyone the viewer's HR access reaches, with what needs attention on each. */
const HrPeoplePage = async ({ searchParams }: { searchParams: Promise<{ q?: string }> }) => {
  const session = await hrPage('view')
  const { organizationId, today, rights } = session

  const [params, journeys, leave, files, profiles, attendance] = await Promise.all([
    searchParams,
    listJourneys(organizationId, { status: 'active' }),
    listLeave(organizationId, { status: ['approved'], from: today, to: today }),
    listFiles(organizationId, { expiringBy: addDays(today, 30) }),
    rights.manage ? listProfiles(organizationId) : [],
    rights.timeOff ? listAttendance(organizationId, { countingOn: today }) : []
  ])

  const points = pointsByPerson(attendance, today)
  const canCreate = session.access.effective.some(item => item.permissionKey === 'personnel.create' && item.allowed)

  const rows = session.reachable('view').map(person => {
    const journey = journeys.find(item => item.personnel_id === person.id)

    const step = session.can('timeOff', person)
      ? attendanceStep(points.get(person.id) || 0, session.settings).reached
      : null

    const late =
      session.can('manage', person) && person.hire_date && daysBetween(person.hire_date, today) <= 90
        ? paperwork(
            profiles.find(profile => profile.personnel_id === person.id) || null,
            person.hire_date,
            today
          ).filter(item => item.overdue)
        : []

    const expiring = files.filter(
      file =>
        file.personnel_id === person.id &&
        (session.can('manage', person) || !RESTRICTED_CATEGORIES.includes(file.category))
    )

    const out = leave.some(request => request.personnel_id === person.id)

    return {
      id: person.id,
      name: person.name,
      number: person.employee_number,
      job: person.job,
      department: person.department || '',
      location: person.location || '',
      supervisor: session.name(person.supervisor_id),
      type: employmentTypeLabel(person.employment_type),
      hired: person.hire_date ? formatDate(person.hire_date) : '',
      tenure: tenure(person.hire_date, today),
      status:
        person.employment_status === 'leave'
          ? { label: 'On leave', tone: 'amber' }
          : out
            ? { label: 'Out today', tone: 'blue' }
            : person.hire_date && person.hire_date > today
              ? { label: 'Starting soon', tone: 'violet' }
              : { label: 'Working', tone: 'green' },
      flags: [
        ...(late.length ? [{ label: 'Forms overdue', tone: 'red' }] : []),
        ...(expiring.length ? [{ label: 'File expiring', tone: 'amber' }] : []),
        ...(step ? [{ label: step.label, tone: 'amber' }] : []),
        ...(journey ? [{ label: journey.kind === 'onboarding' ? 'Onboarding' : 'Leaving', tone: 'violet' }] : [])
      ]
    }
  })

  return (
    <div className='flex flex-col gap-6'>
      <HrHeader
        eyebrow={session.organizationName}
        title='People'
        description='Each person’s HR file: time off, attendance, reviews, files and pay, next to their personnel record.'
      >
        {canCreate ? (
          <Button asChild>
            <Link href='/personnel/create'>Add employee</Link>
          </Button>
        ) : null}
      </HrHeader>
      <HrTabs rights={rights} active='people' />
      <PeopleGrid rows={rows} initial={params.q || ''} />
    </div>
  )
}

export default HrPeoplePage
