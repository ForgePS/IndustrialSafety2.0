import type { Metadata } from 'next'
import { TbDownload } from 'react-icons/tb'
import { Button } from '@repo/ui/components/ui/button'

import { HrHeader, HrTabs, Meter, Panel, Row, Rows, Stat, StatRow } from '@/components/hr/HrBits'
import { appPath } from '@/lib/appPath'
import { hrPage, isCurrent } from '@/lib/forgeHr'
import { HR_REPORTS } from '@/lib/forgeHrReports'
import { daysBetween, employmentTypeLabel, workforceTrend } from '@/lib/forgeHrRules'

export const metadata: Metadata = { title: 'HR Reports' }

const month = (key: string) =>
  new Date(key + '-15T12:00:00Z').toLocaleDateString('en-US', { month: 'short', timeZone: 'UTC' })

/** Slice 49: headcount, hires, leavers and turnover for 12 months, how the workforce breaks down, and the downloads. */
const ReportsPage = async () => {
  const session = await hrPage('view')
  const { today } = session

  const all = session.people.filter(
    person => session.can('view', person) && (!person.archived_at || person.employment_status === 'terminated')
  )

  const people = all.filter(isCurrent)
  const { months, turnover, left, hired } = workforceTrend(all, today)
  const top = Math.max(1, ...months.map(item => item.headcount))
  const most = Math.max(1, ...months.map(item => Math.max(item.hired, item.left)))

  const years = people
    .filter(person => person.hire_date && person.hire_date <= today)
    .map(person => daysBetween(person.hire_date!, today) / 365.25)

  const group = (label: (person: (typeof people)[number]) => string) => {
    const counts = new Map<string, number>()

    people.forEach(person => counts.set(label(person), (counts.get(label(person)) || 0) + 1))

    return [...counts].sort((a, b) => b[1] - a[1])
  }

  const Breakdown = ({ rows }: { rows: [string, number][] }) => (
    <ul className='flex flex-col gap-3 text-sm'>
      {rows.slice(0, 10).map(([label, count]) => (
        <li key={label}>
          <span className='mb-1 flex justify-between gap-3'>
            {label}
            <strong>{count}</strong>
          </span>
          <Meter percent={(count / Math.max(1, people.length)) * 100} label={label} />
        </li>
      ))}
    </ul>
  )

  const bands = [
    ['Under 1 year', years.filter(value => value < 1).length],
    ['1 to 3 years', years.filter(value => value >= 1 && value < 3).length],
    ['3 to 5 years', years.filter(value => value >= 3 && value < 5).length],
    ['5 to 10 years', years.filter(value => value >= 5 && value < 10).length],
    ['10 years or more', years.filter(value => value >= 10).length]
  ] as [string, number][]

  return (
    <div className='flex flex-col gap-6'>
      <HrHeader
        eyebrow={session.organizationName}
        title='HR reports'
        description='The last 12 months at a glance, and spreadsheets to download.'
      />
      <HrTabs rights={session.rights} active='reports' />
      <StatRow>
        <Stat label='Employees' value={people.length} tone='violet' />
        <Stat
          label='Turnover'
          value={`${turnover}%`}
          detail={`${left} left in 12 months`}
          tone={turnover > 30 ? 'amber' : 'slate'}
        />
        <Stat label='Hired' value={hired} detail='in 12 months' tone='green' />
        <Stat
          label='Average time with us'
          value={
            years.length ? `${(years.reduce((sum, value) => sum + value, 0) / years.length).toFixed(1)} years` : 'None'
          }
        />
      </StatRow>
      <div className='grid items-start gap-6 xl:grid-cols-2'>
        <Panel title='Headcount' description='At the end of each month.'>
          <div
            className='flex h-48 items-end gap-2'
            role='img'
            aria-label={months.map(item => `${month(item.month)} ${item.headcount}`).join(', ')}
          >
            {months.map(item => (
              <div
                key={item.month}
                className='flex h-full flex-1 flex-col items-center justify-end gap-1 text-xs'
                title={`${month(item.month)}: ${item.headcount}`}
              >
                <span className='font-medium'>{item.headcount}</span>
                <span
                  className='bg-primary w-full max-w-10 rounded-t'
                  style={{ height: `${(item.headcount / top) * 75}%` }}
                />
                <span className='text-textSecondary'>{month(item.month)}</span>
              </div>
            ))}
          </div>
        </Panel>
        <Panel title='Hired and left' description='Hires in green, people who left in amber.'>
          <div
            className='flex h-48 items-end gap-2'
            role='img'
            aria-label={months.map(item => `${month(item.month)} ${item.hired} hired, ${item.left} left`).join('; ')}
          >
            {months.map(item => (
              <div
                key={item.month}
                className='flex h-full flex-1 flex-col items-center justify-end gap-1 text-xs'
                title={`${month(item.month)}: ${item.hired} hired, ${item.left} left`}
              >
                <span className='flex h-[75%] w-full items-end justify-center gap-0.5'>
                  <span
                    className='w-1/3 max-w-3 rounded-t bg-emerald-500'
                    style={{ height: `${(item.hired / most) * 100}%` }}
                  />
                  <span
                    className='w-1/3 max-w-3 rounded-t bg-amber-500'
                    style={{ height: `${(item.left / most) * 100}%` }}
                  />
                </span>
                <span className='text-textSecondary border-t pt-1'>{month(item.month)}</span>
              </div>
            ))}
          </div>
        </Panel>
        <Panel title='By department'>
          <Breakdown rows={group(person => person.department || 'No department')} />
        </Panel>
        <div className='flex flex-col gap-6'>
          <Panel title='By years with the company'>
            <Breakdown rows={bands} />
          </Panel>
          <Panel title='By employment type'>
            <Breakdown rows={group(person => employmentTypeLabel(person.employment_type) || 'Not entered')} />
          </Panel>
        </div>
      </div>
      <Panel
        title='Downloads'
        description='Spreadsheet (CSV) files. Each holds only the people you can see, and every download is recorded in the audit log.'
        flush
      >
        <Rows>
          {HR_REPORTS.filter(report => session.rights[report.right]).map(report => (
            <Row
              key={report.key}
              end={
                <Button asChild size='sm' variant='outline'>
                  <a href={appPath('/hr/reports/export/' + report.key)}>
                    <TbDownload />
                    Download<span className='sr-only'> {report.name}</span>
                  </a>
                </Button>
              }
            >
              <p className='font-medium'>{report.name}</p>
              <p className='text-textSecondary'>{report.description}</p>
            </Row>
          ))}
        </Rows>
      </Panel>
    </div>
  )
}

export default ReportsPage
