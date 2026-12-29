import type { Metadata } from 'next'
import Link from 'next/link'

import { Empty, HrHeader, HrTabs, Notice, Panel, Pill, Row, Rows } from '@/components/hr/HrBits'
import { HrFormButton } from '@/components/hr/HrForm'
import { everyone, hrPage, listPayrollRuns } from '@/lib/forgeHr'
import { addDays, payPeriod } from '@/lib/forgeHrRules'
import { formatDate } from '@/lib/forgeSupplyRules'

import { startPayroll } from '../actions/pay'

export const metadata: Metadata = { title: 'Payroll' }

/** Slice 49: payroll runs. Forge gathers hours, time off, pay and deductions; the payroll provider pays people. */
const PayrollPage = async () => {
  const session = await hrPage('payView')
  const company = everyone(session.rights.payView)
  const runs = company ? await listPayrollRuns(session.organizationId) : []
  const { pay_frequency: frequency, pay_period_start: first } = session.settings
  const last = runs.find(run => run.status !== 'voided')
  const now = payPeriod(frequency, first, session.today)

  const next = last
    ? payPeriod(frequency, first, addDays(last.period_end, 1))
    : payPeriod(frequency, first, addDays(now.start, -1))

  return (
    <div className='flex flex-col gap-6'>
      <HrHeader
        eyebrow={session.organizationName}
        title='Payroll'
        description='Check hours, time off, holidays and deductions for a pay period, then download a file for your payroll provider. Forge doesn’t figure taxes or pay anyone.'
      >
        {everyone(session.rights.payManage) ? (
          <HrFormButton
            label='Start a payroll run'
            variant='default'
            title='Start a payroll run'
            fields={[
              { name: 'period_start', label: 'From', type: 'date', required: true, half: true, value: next.start },
              { name: 'period_end', label: 'To', type: 'date', required: true, half: true, value: next.end },
              {
                name: 'pay_on',
                label: 'Pay date',
                type: 'date',
                required: true,
                half: true,
                value: addDays(next.end, 5)
              }
            ]}
            action={startPayroll}
            submit='Start run'
          />
        ) : null}
      </HrHeader>
      <HrTabs rights={session.rights} active='payroll' />
      {company ? (
        <Panel title='Runs' flush>
          {runs.length ? (
            <Rows>
              {runs.map(run => (
                <Row
                  key={run.id}
                  end={
                    <Pill tone={run.status === 'locked' ? 'green' : run.status === 'draft' ? 'amber' : 'slate'}>
                      {run.status === 'locked' ? 'Locked' : run.status === 'draft' ? 'Draft' : 'Voided'}
                    </Pill>
                  }
                >
                  <Link href={'/hr/payroll/' + run.id} className='hover:text-primary font-medium hover:underline'>
                    {formatDate(run.period_start)} to {formatDate(run.period_end)}
                  </Link>
                  <p className='text-textSecondary text-xs'>{`${run.run_number} · pays ${formatDate(run.pay_on)}${run.void_reason ? ` · ${run.void_reason}` : ''}`}</p>
                </Row>
              ))}
            </Rows>
          ) : (
            <Empty title='No payroll runs yet'>Start with the last finished pay period.</Empty>
          )}
        </Panel>
      ) : (
        <Notice tone='blue'>Payroll covers the whole company, so it needs company-wide pay access.</Notice>
      )}
    </div>
  )
}

export default PayrollPage
