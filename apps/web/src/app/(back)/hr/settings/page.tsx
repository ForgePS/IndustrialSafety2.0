import type { Metadata } from 'next'

import { Facts, HrHeader, HrTabs, Notice, Panel, SubTabs } from '@/components/hr/HrBits'
import { type Field, HrFormButton } from '@/components/hr/HrForm'
import { workdayFields } from '@/components/hr/hrFields'
import { settingsTabs } from '@/components/hr/timeOffTabs'
import { everyone, hrPage } from '@/lib/forgeHr'
import { hours, PAY_FREQUENCIES, WEEKDAYS } from '@/lib/forgeHrRules'
import { formatDate } from '@/lib/forgeSupplyRules'

import { saveSettings } from '../actions/records'

export const metadata: Metadata = { title: 'HR Settings' }

/** Slice 49: the company's workweek, pay periods and attendance points. */
const SettingsPage = async () => {
  const session = await hrPage('manage', 'timeOff', 'performance')
  const { settings } = session
  const can = everyone(session.rights.manage)

  const number = (name: string, label: string, value: number | null, help?: string): Field => ({
    name,
    label,
    type: 'number',
    half: true,
    value,
    help
  })

  const step = (value: number | null) => (value === null ? 'Not used' : `${hours(value)} points`)

  return (
    <div className='flex flex-col gap-6'>
      <HrHeader eyebrow={session.organizationName} title='HR settings'>
        {can ? (
          <HrFormButton
            label='Edit settings'
            variant='default'
            title='HR settings'
            fields={[
              { name: 'h1', label: 'Usual workweek', type: 'heading' },
              ...workdayFields(settings.workdays),
              number(
                'hours_per_day',
                'Hours a day',
                settings.hours_per_day,
                'Set different schedules on a person’s HR file.'
              ),
              { name: 'h2', label: 'Pay periods', type: 'heading' },
              {
                name: 'pay_frequency',
                label: 'Pay schedule',
                type: 'select',
                required: true,
                half: true,
                options: [...PAY_FREQUENCIES],
                value: settings.pay_frequency
              },
              {
                name: 'pay_period_start',
                label: 'A pay period starts on',
                type: 'date',
                required: true,
                half: true,
                value: settings.pay_period_start,
                help: 'Any past start date. The rest are counted from it.'
              },
              { name: 'h3', label: 'Attendance points', type: 'heading' },
              number('points_late', 'Late', settings.points_late),
              number('points_left_early', 'Left early', settings.points_left_early),
              number('points_absent', 'Absent', settings.points_absent),
              number('points_no_show', 'No call, no show', settings.points_no_show),
              number('attendance_months', 'Months each point counts', settings.attendance_months),
              { name: 'h4', label: 'Points that reach each step (blank to skip a step)', type: 'heading' },
              number('step_coaching', 'Documented coaching', settings.step_coaching),
              number('step_verbal', 'Verbal warning', settings.step_verbal),
              number('step_written', 'Written warning', settings.step_written),
              number('step_final', 'Final written warning', settings.step_final),
              number('step_termination', 'Termination review', settings.step_termination)
            ]}
            action={saveSettings}
          />
        ) : null}
      </HrHeader>
      <HrTabs rights={session.rights} active='settings' />
      <SubTabs label='Settings' tabs={settingsTabs} active='general' />
      <div className='grid items-start gap-6 xl:grid-cols-2'>
        <Panel title='Workweek and pay periods'>
          <Facts
            items={[
              ['Workdays', settings.workdays.map(day => WEEKDAYS[day]).join(', ')],
              ['Hours a day', hours(settings.hours_per_day)],
              ['Pay schedule', PAY_FREQUENCIES.find(item => item.key === settings.pay_frequency)?.label],
              ['A pay period starts on', formatDate(settings.pay_period_start)]
            ]}
          />
        </Panel>
        <Panel title='Attendance points' description={`Each point counts for ${settings.attendance_months} months.`}>
          <Facts
            items={[
              ['Late', hours(settings.points_late)],
              ['Left early', hours(settings.points_left_early)],
              ['Absent', hours(settings.points_absent)],
              ['No call, no show', hours(settings.points_no_show)],
              ['Documented coaching', step(settings.step_coaching)],
              ['Verbal warning', step(settings.step_verbal)],
              ['Written warning', step(settings.step_written)],
              ['Final written warning', step(settings.step_final)],
              ['Termination review', step(settings.step_termination)]
            ]}
          />
        </Panel>
      </div>
      <Notice tone='blue'>
        These are starting points. Check them against your handbook, any union contract and state law before you use
        them.
      </Notice>
    </div>
  )
}

export default SettingsPage
