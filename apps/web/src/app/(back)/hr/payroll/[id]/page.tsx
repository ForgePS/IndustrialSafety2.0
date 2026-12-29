import type { Metadata } from 'next'
import { notFound } from 'next/navigation'
import { TbDownload } from 'react-icons/tb'
import { Button } from '@repo/ui/components/ui/button'

import { HrHeader, HrTabs, Notice, Pill, Stat, StatRow } from '@/components/hr/HrBits'
import { HrActionButton, HrFormButton } from '@/components/hr/HrForm'
import { PayrollGrid } from '@/components/hr/HrGrids'
import { appPath } from '@/lib/appPath'
import { db, everyone, hrPage, one, type PayrollRun, userNames } from '@/lib/forgeHr'
import { hours } from '@/lib/forgeHrRules'
import { fetchAllRows } from '@/lib/forgeFetchAll'
import { formatDate } from '@/lib/forgeSupplyRules'

import { lockPayroll, refreshPayroll, voidPayroll } from '../../actions/pay'

export const metadata: Metadata = { title: 'Payroll Run' }

/** Slice 49: one payroll run: check and correct the hours, lock it, and download the file. */
const PayrollRunPage = async ({ params }: { params: Promise<{ id: string }> }) => {
  const session = await hrPage('payView')
  const { id } = await params

  const run = everyone(session.rights.payView)
    ? await one<PayrollRun>('forge_hr_payroll_runs', session.organizationId, id)
    : null

  if (!run) notFound()

  const lines = await fetchAllRows<any>(
    () =>
      db()
        .from('forge_hr_payroll_lines')
        .select('*')
        .eq('organization_id', session.organizationId)
        .eq('run_id', id)
        .order('employee_name')
        .order('id'),
    'Unable to load the payroll run'
  )

  const names = await userNames([run.locked_by])
  const manage = everyone(session.rights.payManage)
  const draft = run.status === 'draft'
  const sum = (field: string) => lines.reduce((total, line) => total + Number(line[field]), 0)

  return (
    <div className='flex flex-col gap-6'>
      <HrTabs rights={session.rights} active='payroll' />
      <HrHeader
        back={{ href: '/hr/payroll', label: 'Payroll' }}
        title={`${formatDate(run.period_start)} to ${formatDate(run.period_end)}`}
        description={
          <span className='flex flex-wrap items-center gap-2'>
            {run.run_number} · pays {formatDate(run.pay_on)}
            <Pill tone={run.status === 'locked' ? 'green' : draft ? 'amber' : 'slate'}>
              {run.status === 'locked' ? 'Locked' : draft ? 'Draft' : 'Voided'}
            </Pill>
          </span>
        }
      >
        {manage && run.status !== 'voided' ? (
          <HrFormButton
            label='Void'
            variant='ghostDestructive'
            title='Void this run'
            description='It stays on file as voided, and you can start the period again.'
            fields={[{ name: 'note', label: 'Reason', required: true }]}
            action={voidPayroll}
            base={{ id }}
            submit='Void run'
            danger
          />
        ) : null}
        {manage && draft ? (
          <>
            <HrActionButton
              label='Fill in again'
              action={refreshPayroll}
              values={{ id }}
              ask='Fill in every line again from schedules, time off and pay? Hours you typed on this run are replaced.'
            />
            <HrActionButton
              label='Lock run'
              variant='default'
              action={lockPayroll}
              values={{ id }}
              ask='Lock this run? Save any hours you typed first. Hours can’t be changed after.'
            />
          </>
        ) : null}
        {run.status === 'locked' ? (
          <Button asChild>
            <a href={appPath(`/hr/payroll/${id}/export`)}>
              <TbDownload />
              Download file
            </a>
          </Button>
        ) : null}
      </HrHeader>
      {draft ? (
        <Notice tone='blue'>
          Regular hours start from each person’s schedule, less time off and holidays. Type in overtime and any hours
          your time clock shows differently, save, then lock the run.
        </Notice>
      ) : run.status === 'locked' ? (
        <Notice tone='green'>
          Locked by {names.get(run.locked_by || '') || 'someone'} on {formatDate(run.locked_at)}. The file has one row
          per employee and earning or deduction, with your payroll codes.
        </Notice>
      ) : (
        <Notice tone='slate'>Voided: {run.void_reason}</Notice>
      )}
      <StatRow>
        <Stat
          label='People'
          value={lines.length}
          detail={`${lines.filter(line => line.flags.length).length} to check`}
        />
        <Stat label='Regular hours' value={hours(sum('regular_hours'))} />
        <Stat
          label='Overtime hours'
          value={hours(sum('overtime_hours'))}
          tone={sum('overtime_hours') ? 'amber' : 'slate'}
        />
        <Stat
          label='Time off hours'
          value={hours(
            lines.reduce(
              (total, line) => total + line.leave.reduce((part: number, item: any) => part + Number(item.hours), 0),
              0
            )
          )}
          detail={`${hours(sum('holiday_hours'))} holiday`}
        />
      </StatRow>
      <PayrollGrid
        key={run.status}
        runId={id}
        lines={lines}
        frequency={session.settings.pay_frequency}
        editable={manage && draft}
      />
    </div>
  )
}

export default PayrollRunPage
