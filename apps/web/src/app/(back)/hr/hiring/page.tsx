import type { Metadata } from 'next'
import { TbPlus } from 'react-icons/tb'

import {
  Empty,
  HrHeader,
  HrTabs,
  Panel,
  Pill,
  Row,
  Rows,
  Stat,
  StatRow,
  Subject,
  type Tone,
  Who
} from '@/components/hr/HrBits'
import { HrFormButton } from '@/components/hr/HrForm'
import { jobFields } from '@/components/hr/hrFields'
import {
  canHire,
  hrPage,
  isCurrent,
  type Job,
  listApplicants,
  listInterviews,
  listJobs,
  personOptions,
  structureChoices
} from '@/lib/forgeHr'
import { daysBetween, employmentTypeLabel, jobStatusLabel, money, sourceLabel } from '@/lib/forgeHrRules'
import { formatDate } from '@/lib/forgeSupplyRules'

import { saveJob } from '../actions/hiring'

export const metadata: Metadata = { title: 'Hiring' }

const TONES: Record<string, Tone> = {
  draft: 'slate',
  open: 'green',
  on_hold: 'amber',
  filled: 'violet',
  closed: 'slate'
}

/** Slice 49: job openings with their applicants, and the interviews coming up. */
const HiringPage = async () => {
  const session = await hrPage('hiring')
  const { organizationId, today, timeZone } = session

  const [allJobs, applicants, interviews, choices] = await Promise.all([
    listJobs(organizationId),
    listApplicants(organizationId),
    listInterviews(organizationId),
    structureChoices(organizationId)
  ])

  const jobs = allJobs.filter(job => canHire(session, job))
  const mine = applicants.filter(applicant => jobs.some(job => job.id === applicant.job_id))
  const active = mine.filter(applicant => ['applied', 'screen', 'interview', 'offer'].includes(applicant.stage))

  const upcoming = interviews.filter(
    item => item.status === 'scheduled' && mine.some(applicant => applicant.id === item.applicant_id)
  )

  const hired = mine.filter(
    applicant => applicant.stage === 'hired' && daysBetween(applicant.stage_at.slice(0, 10), today) <= 365
  )

  const days = hired.map(applicant => {
    const job = jobs.find(item => item.id === applicant.job_id)!

    return Math.max(0, daysBetween(job.opened_on, applicant.stage_at.slice(0, 10)))
  })

  const sources = [...new Set(hired.map(applicant => applicant.source))]
    .map(source => ({ source, count: hired.filter(applicant => applicant.source === source).length }))
    .sort((a, b) => b.count - a.count)

  const supervisors = personOptions(session.people.filter(isCurrent))

  const locations = session.rights.hiring!.locations
    ? choices.locations.filter(location => session.rights.hiring!.locations!.includes(location.key))
    : choices.locations

  const list = (rows: Job[]) => (
    <Rows>
      {rows.map(job => {
        const here = mine.filter(applicant => applicant.job_id === job.id)

        const live = here.filter(applicant =>
          ['applied', 'screen', 'interview', 'offer'].includes(applicant.stage)
        ).length

        return (
          <Row
            key={job.id}
            end={
              <>
                <span className='text-textSecondary text-xs'>
                  {live} active · {here.filter(applicant => applicant.stage === 'hired').length} of {job.openings} hired
                </span>
                <Pill tone={TONES[job.status]}>{jobStatusLabel(job.status)}</Pill>
              </>
            }
          >
            <Subject
              name={job.title}
              href={'/hr/hiring/' + job.id}
              detail={[
                job.department?.name,
                job.location?.name,
                employmentTypeLabel(job.employment_type),
                job.pay_min &&
                  `${money(job.pay_min, job.pay_type === 'hourly')}${job.pay_max ? `–${money(job.pay_max, job.pay_type === 'hourly')}` : ''}`,
                `open ${daysBetween(job.opened_on, job.closed_on || today)} days`
              ]
                .filter(Boolean)
                .join(' · ')}
            />
          </Row>
        )
      })}
    </Rows>
  )

  const open = jobs.filter(job => ['draft', 'open', 'on_hold'].includes(job.status))
  const closed = jobs.filter(job => ['filled', 'closed'].includes(job.status)).slice(0, 25)

  return (
    <div className='flex flex-col gap-6'>
      <HrHeader
        eyebrow={session.organizationName}
        title='Hiring'
        description='Open a job, move people through interviews, and hire them straight into Personnel with onboarding started.'
      >
        <HrFormButton
          label={
            <>
              <TbPlus /> Open a job
            </>
          }
          variant='default'
          title='Open a job'
          fields={jobFields({ ...choices, locations }, supervisors)}
          action={saveJob}
          submit='Open job'
        />
      </HrHeader>
      <HrTabs rights={session.rights} active='hiring' />
      <StatRow>
        <Stat label='Open jobs' value={jobs.filter(job => job.status === 'open').length} tone='violet' />
        <Stat
          label='Active applicants'
          value={active.length}
          detail={`${active.filter(applicant => applicant.stage === 'offer').length} with an offer`}
        />
        <Stat label='Interviews scheduled' value={upcoming.length} />
        <Stat
          label='Hired in 12 months'
          value={hired.length}
          detail={
            days.length
              ? `${Math.round(days.reduce((sum, value) => sum + value, 0) / days.length)} days on average from opening`
              : undefined
          }
          tone='green'
        />
      </StatRow>
      <div className='grid items-start gap-6 xl:grid-cols-[2fr_1fr]'>
        <Panel title='Jobs' flush>
          {open.length ? list(open) : <Empty title='No open jobs'>Open a job to start adding applicants.</Empty>}
        </Panel>
        <div className='flex flex-col gap-6'>
          <Panel title='Interviews' flush>
            {upcoming.length ? (
              <Rows>
                {upcoming.slice(0, 8).map(item => {
                  const applicant = mine.find(row => row.id === item.applicant_id)!

                  return (
                    <Row key={item.id}>
                      <Who
                        name={`${applicant.first_name} ${applicant.last_name}`}
                        href={'/hr/hiring/applicants/' + applicant.id}
                        detail={[
                          new Date(item.scheduled_at).toLocaleString('en-US', {
                            timeZone,
                            month: 'short',
                            day: 'numeric',
                            hour: 'numeric',
                            minute: '2-digit'
                          }),
                          session.name(item.interviewer_id)
                        ]
                          .filter(Boolean)
                          .join(' · ')}
                      />
                    </Row>
                  )
                })}
              </Rows>
            ) : (
              <Empty title='None scheduled' />
            )}
          </Panel>
          {sources.length ? (
            <Panel title='Where hires came from' flush>
              <Rows>
                {sources.map(item => (
                  <Row key={item.source} end={<strong>{item.count}</strong>}>
                    {sourceLabel(item.source)}
                  </Row>
                ))}
              </Rows>
            </Panel>
          ) : null}
        </div>
      </div>
      {closed.length ? (
        <Panel
          title='Filled and closed'
          description={`Most recent: ${formatDate(closed[0]!.closed_on || closed[0]!.opened_on)}`}
          flush
        >
          {list(closed)}
        </Panel>
      ) : null}
    </div>
  )
}

export default HiringPage
