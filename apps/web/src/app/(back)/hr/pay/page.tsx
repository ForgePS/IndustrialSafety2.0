import type { Metadata } from 'next'

import { Empty, HrHeader, HrTabs, Panel, Pill, Row, Rows, Stat, StatRow, TableBox, Who } from '@/components/hr/HrBits'
import { HrActionButton, HrFormButton } from '@/components/hr/HrForm'
import { payFields, planFields } from '@/components/hr/hrFields'
import { currentPay, everyone, hrPage, listEnrollments, listPay, listPlans, personOptions } from '@/lib/forgeHr'
import { addDays, money, payReasonLabel, payText, planKindLabel } from '@/lib/forgeHrRules'
import { formatDate } from '@/lib/forgeSupplyRules'

import { addPay, archivePlan, savePlan } from '../actions/pay'

export const metadata: Metadata = { title: 'Pay & Benefits' }

/** Slice 49: what everyone earns now, recent changes, and the benefit plans. */
const PayPage = async () => {
  const session = await hrPage('payView')
  const { organizationId, today } = session

  const [pay, plans, enrollments] = await Promise.all([
    listPay(organizationId),
    listPlans(organizationId),
    listEnrollments(organizationId)
  ])

  const people = session.reachable('payView')
  const rows = people.map(person => ({ person, now: currentPay(pay, person.id, today) }))
  const missing = rows.filter(row => !row.now)
  const hourly = rows.filter(row => row.now?.pay_type === 'hourly')
  const salary = rows.filter(row => row.now?.pay_type === 'salary')

  const average = (list: typeof rows) =>
    list.length ? list.reduce((sum, row) => sum + Number(row.now!.rate), 0) / list.length : 0

  const ids = new Set(people.map(person => person.id))

  const changes = pay
    .filter(row => ids.has(row.personnel_id) && !row.voided_at && row.effective_on >= addDays(today, -90))
    .slice(0, 12)

  const manage = Boolean(session.rights.payManage)
  const all = everyone(session.rights.payManage)
  const open = plans.filter(plan => !plan.archived_at)

  return (
    <div className='flex flex-col gap-6'>
      <HrHeader
        eyebrow={session.organizationName}
        title='Pay & benefits'
        description='Only people with pay access see this. No one can change their own pay.'
      >
        {manage ? (
          <HrFormButton
            label='Change someone’s pay'
            variant='default'
            title='Change pay'
            fields={payFields(
              today,
              personOptions(session.reachable('payManage').filter(person => person.id !== session.me?.id))
            )}
            action={addPay}
          />
        ) : null}
      </HrHeader>
      <HrTabs rights={session.rights} active='pay' />
      <StatRow>
        <Stat
          label='Hourly'
          value={hourly.length}
          detail={hourly.length ? `${money(average(hourly))} an hour on average` : undefined}
          tone='violet'
        />
        <Stat
          label='Salaried'
          value={salary.length}
          detail={salary.length ? `${money(average(salary), false)} a year on average` : undefined}
          tone='blue'
        />
        <Stat label='No pay on file' value={missing.length} tone={missing.length ? 'amber' : 'green'} />
        <Stat
          label='Enrolled in a benefit'
          value={
            new Set(
              enrollments
                .filter(item => ids.has(item.personnel_id) && !item.end_on && item.coverage !== 'waived')
                .map(item => item.personnel_id)
            ).size
          }
        />
      </StatRow>
      <div className='grid items-start gap-6 xl:grid-cols-[3fr_2fr]'>
        <Panel title='Current pay' flush>
          <div className='max-h-[640px] overflow-y-auto'>
            <TableBox>
              <thead>
                <tr>
                  <th>Employee</th>
                  <th>Pay</th>
                  <th>Since</th>
                </tr>
              </thead>
              <tbody>
                {[...missing, ...rows.filter(row => row.now)].map(({ person, now }) => (
                  <tr key={person.id}>
                    <td>
                      <Who name={person.name} href={`/hr/people/${person.id}?tab=pay`} detail={person.job} />
                    </td>
                    <td className='whitespace-nowrap font-medium'>
                      {now ? payText(now.pay_type, now.rate) : <Pill tone='amber'>Not entered</Pill>}
                    </td>
                    <td className='text-textSecondary whitespace-nowrap'>{formatDate(now?.effective_on)}</td>
                  </tr>
                ))}
              </tbody>
            </TableBox>
          </div>
        </Panel>
        <div className='flex flex-col gap-6'>
          <Panel title='Changes in the last 90 days' flush>
            {changes.length ? (
              <Rows>
                {changes.map(row => (
                  <Row key={row.id} end={<span className='font-medium'>{payText(row.pay_type, row.rate)}</span>}>
                    <Who
                      name={session.name(row.personnel_id)}
                      href={`/hr/people/${row.personnel_id}?tab=pay`}
                      detail={`${payReasonLabel(row.reason)} · ${formatDate(row.effective_on)}`}
                    />
                  </Row>
                ))}
              </Rows>
            ) : (
              <Empty title='No changes' />
            )}
          </Panel>
          <Panel
            title='Benefit plans'
            description='Costs are per paycheck.'
            flush
            action={
              all ? (
                <HrFormButton
                  label='Add plan'
                  size='sm'
                  title='Add a benefit plan'
                  fields={planFields()}
                  action={savePlan}
                />
              ) : null
            }
          >
            {open.length ? (
              <Rows>
                {open.map(plan => {
                  const enrolled = enrollments.filter(
                    item =>
                      item.plan_id === plan.id &&
                      !item.end_on &&
                      item.coverage !== 'waived' &&
                      ids.has(item.personnel_id)
                  ).length

                  return (
                    <Row
                      key={plan.id}
                      end={
                        all ? (
                          <>
                            <HrFormButton
                              label='Edit'
                              size='sm'
                              variant='ghostPrimary'
                              title='Edit plan'
                              fields={planFields(plan)}
                              action={savePlan}
                              base={{ id: plan.id }}
                            />
                            {enrolled ? null : (
                              <HrActionButton
                                label='Archive'
                                size='sm'
                                variant='ghost'
                                action={archivePlan}
                                values={{ id: plan.id }}
                                ask={`Archive ${plan.name}?`}
                              />
                            )}
                          </>
                        ) : null
                      }
                    >
                      <p className='font-medium'>{plan.name}</p>
                      <p className='text-textSecondary text-xs'>
                        {[
                          planKindLabel(plan.kind),
                          plan.provider,
                          `${enrolled} enrolled`,
                          `employee ${money(plan.employee_cost)}`,
                          `company ${money(plan.employer_cost)}`
                        ]
                          .filter(Boolean)
                          .join(' · ')}
                      </p>
                    </Row>
                  )
                })}
              </Rows>
            ) : (
              <Empty title='No plans yet'>
                Add medical, dental, retirement and other plans, then enroll people from their HR file.
              </Empty>
            )}
          </Panel>
        </div>
      </div>
    </div>
  )
}

export default PayPage
