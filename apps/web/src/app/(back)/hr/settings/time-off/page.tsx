import type { Metadata } from 'next'

import { Empty, HrHeader, HrTabs, Panel, Pill, Row, Rows, SubTabs } from '@/components/hr/HrBits'
import { HrActionButton, HrFormButton } from '@/components/hr/HrForm'
import { leaveTypeFields } from '@/components/hr/hrFields'
import { settingsTabs } from '@/components/hr/timeOffTabs'
import { everyone, hrPage, listHolidays, listLeaveTypes, structureChoices } from '@/lib/forgeHr'
import { hours } from '@/lib/forgeHrRules'
import { formatDate } from '@/lib/forgeSupplyRules'

import { addUsHolidays, archiveLeaveType, removeHoliday, saveHoliday, saveLeaveType } from '../../actions/timeOff'

export const metadata: Metadata = { title: 'Time Off Settings' }

/** Slice 49: kinds of time off, how each is earned, and company holidays. */
const TimeOffSettingsPage = async () => {
  const session = await hrPage('manage', 'timeOff', 'performance')
  const { organizationId, today } = session
  const year = Number(today.slice(0, 4))

  const [types, holidays, choices] = await Promise.all([
    listLeaveTypes(organizationId),
    listHolidays(organizationId, `${year}-01-01`, `${year + 1}-12-31`),
    structureChoices(organizationId)
  ])

  const can = everyone(session.rights.timeOff)

  return (
    <div className='flex flex-col gap-6'>
      <HrHeader eyebrow={session.organizationName} title='HR settings' />
      <HrTabs rights={session.rights} active='settings' />
      <SubTabs label='Settings' tabs={settingsTabs} active='time-off' />
      <Panel
        title='Kinds of time off'
        flush
        action={
          can ? (
            <HrFormButton
              label='Add a kind'
              size='sm'
              variant='default'
              title='Add a kind of time off'
              fields={leaveTypeFields(today)}
              action={saveLeaveType}
            />
          ) : null
        }
      >
        <Rows>
          {types.map(type => (
            <Row
              key={type.id}
              end={
                <>
                  {type.is_protected ? <Pill tone='green'>Protected</Pill> : null}
                  <Pill tone={type.color}>{type.is_paid ? 'Paid' : 'Unpaid'}</Pill>
                  {can ? (
                    <>
                      <HrFormButton
                        label='Edit'
                        size='sm'
                        variant='ghostPrimary'
                        title={`Edit ${type.name}`}
                        fields={leaveTypeFields(today, type)}
                        action={saveLeaveType}
                        base={{ id: type.id }}
                      />
                      <HrActionButton
                        label='Archive'
                        size='sm'
                        variant='ghost'
                        action={archiveLeaveType}
                        values={{ id: type.id }}
                        ask={`Stop offering ${type.name}? History is kept.`}
                      />
                    </>
                  ) : null}
                </>
              }
            >
              <p className='font-medium'>{type.name}</p>
              <p className='text-textSecondary'>
                {type.accrual === 'none'
                  ? type.tracks_balance
                    ? 'Balance entered by HR'
                    : 'No balance'
                  : `${type.accrual === 'yearly' ? 'Each January' : 'Each month'}: ${type.tiers.map(tier => `${hours(tier.hours_per_year)} h a year${tier.min_years ? ` after ${tier.min_years} years` : ''}`).join(', ')}`}
                {type.accrual !== 'none' && type.accrual_start_on > today
                  ? `, starting ${formatDate(type.accrual_start_on)}`
                  : ''}
                {type.carryover_max !== null && type.accrual !== 'none'
                  ? ` · ${hours(type.carryover_max)} h carries over`
                  : ''}
                {type.notice_days ? ` · ${type.notice_days} days’ notice` : ''}
              </p>
            </Row>
          ))}
        </Rows>
      </Panel>
      <Panel
        title='Holidays'
        description='Time off never uses hours for a holiday, and payroll adds the paid hours for full-time employees.'
        flush
        action={
          can ? (
            <>
              <HrActionButton
                label={`Add ${year} US holidays`}
                size='sm'
                action={addUsHolidays}
                values={{ year: String(year) }}
              />
              <HrActionButton
                label={`Add ${year + 1} US holidays`}
                size='sm'
                action={addUsHolidays}
                values={{ year: String(year + 1) }}
              />
              <HrFormButton
                label='Add a holiday'
                size='sm'
                variant='default'
                title='Add a holiday'
                fields={[
                  { name: 'name', label: 'Name', required: true },
                  { name: 'holiday_on', label: 'Date', type: 'date', required: true, half: true },
                  { name: 'hours', label: 'Paid hours', type: 'number', half: true, value: 8 },
                  {
                    name: 'location_id',
                    label: 'Location',
                    type: 'select',
                    placeholder: 'All locations',
                    options: choices.locations
                  }
                ]}
                action={saveHoliday}
              />
            </>
          ) : null
        }
      >
        {holidays.length ? (
          <Rows>
            {holidays.map(holiday => (
              <Row
                key={holiday.id}
                end={
                  can ? (
                    <HrActionButton
                      label='Remove'
                      size='sm'
                      variant='ghost'
                      action={removeHoliday}
                      values={{ id: holiday.id }}
                      ask={`Remove ${holiday.name}?`}
                    />
                  ) : null
                }
              >
                <span className='font-medium'>{holiday.name}</span>
                <span className='text-textSecondary block text-xs'>
                  {formatDate(holiday.holiday_on)} · {hours(holiday.hours)} paid hours
                  {holiday.location_id
                    ? ` · ${choices.locations.find(location => location.key === holiday.location_id)?.label}`
                    : ''}
                </span>
              </Row>
            ))}
          </Rows>
        ) : (
          <Empty title='No holidays yet' />
        )}
      </Panel>
    </div>
  )
}

export default TimeOffSettingsPage
