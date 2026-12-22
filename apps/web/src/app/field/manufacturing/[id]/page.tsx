import type { Metadata } from 'next'
import { notFound } from 'next/navigation'

import { FieldAction, FieldEmpty, FieldListRow, FieldSection } from '@/components/field/ops/FieldBits'
import { ModuleHeader, ModuleResult, oneParam } from '@/components/field/modules/ModuleBits'
import { FieldResumeStop } from '@/components/field/modules/ModuleForms'
import { fieldPage } from '@/lib/forgeField'
import { statusTone } from '@/lib/forgeFieldModuleRules'
import { fieldLine } from '@/lib/forgeFieldModules'
import { LINE_STATUS_LABELS, STARTUP_RESULT_LABELS, STOP_CATEGORY_LABELS, todayIn } from '@/lib/forgeManufacturingRules'
import type { LineStatus, StopCategory } from '@/lib/forgeManufacturingRules'
import { companyTimeZone, lineMachines, listStartupChecks, listStops } from '@/lib/forgeManufacturingServer'

export const metadata: Metadata = { title: 'Production line' }

const RESULT_TONE = { pass: 'good', conditional: 'warning', hold: 'bad' } as const

/** Field slice F8a: one production line: whether it may run, today's startup checks, open safety stops, and the checks. */
const FieldLinePage = async ({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> }) => {
  const session = await fieldPage()
  const { organizationId, userId } = session
  const found = await fieldLine(session, (await params).id)

  if (!found) notFound()
  const { line, here } = found
  const query = await searchParams
  const today = todayIn(await companyTimeZone(organizationId))

  const [checks, stops, machines] = await Promise.all([
    listStartupChecks({ organizationId, lineIds: [line.id], limit: 20 }),
    listStops({ organizationId, lineIds: [line.id], notReviewed: true }),
    lineMachines(organizationId, [line.id])
  ])

  const held = line.status === 'safety_hold'
  const open = stops.filter(stop => stop.status === 'open')
  const todays = checks.filter(check => check.check_date === today)
  const check = checks.find(item => item.id === oneParam(query.check) && item.checked_by_user_id === userId)
  const stop = stops.find(item => item.id === oneParam(query.stop) && item.stopped_by_user_id === userId)
  const down = machines.filter(item => item.asset?.status === 'out_of_service')

  return (
    <div className='flex flex-col gap-6'>
      <ModuleHeader
        back={{ href: '/field/manufacturing', label: 'Production lines' }}
        title={line.name}
        detail={line.line_number}
        status={line.status}
        statusLabel={held ? 'SAFETY HOLD — DO NOT RUN' : LINE_STATUS_LABELS[line.status as LineStatus] || line.status}
        tone={statusTone(line.status)}
        reason={held ? line.hold_reason : null}
      />
      {check ? (
        <ModuleResult tone={RESULT_TONE[check.result]} title={`Startup check: ${STARTUP_RESULT_LABELS[check.result].toLowerCase()}`} result={check.result}>
          {check.result === 'hold'
            ? 'Do not run the line. Fix the failed items, then do a new startup check.'
            : held
              ? 'The line is still on safety hold. A manager must release the safety stop.'
              : check.result === 'conditional'
                ? 'The line can start. Fix the problems during the shift.'
                : 'The line can start.'}
        </ModuleResult>
      ) : null}
      {stop ? (
        <ModuleResult tone={held ? 'bad' : 'warning'} title='Safety stop reported' result={line.status}>
          {held ? 'The line is on safety hold until a manager releases it.' : 'Resume the line below once it is safe.'}
        </ModuleResult>
      ) : null}
      {here.report ? (
        <div className='flex flex-col gap-3'>
          {here.operate ? (
            <FieldAction
              href={`/field/manufacturing/${line.id}/startup`}
              label='Startup check'
              description={todays.length ? todays.map(item => `Shift ${item.shift}: ${STARTUP_RESULT_LABELS[item.result].toLowerCase()}`).join(', ') : 'Not done today'}
              primary
              data-field-check='startup'
            />
          ) : null}
          <FieldAction href={`/field/manufacturing/${line.id}/stop`} label='Report a safety stop' description='Stop the line first, then say why.' data-field-check='stop' />
          {here.operate && !held ? <FieldAction href={`/field/manufacturing/${line.id}/changeover`} label='Changeover' description='Product change, with lockout and guards.' data-field-check='changeover' /> : null}
        </div>
      ) : null}
      <FieldSection title='Open safety stops' testId='field-line-stops'>
        {open.length ? (
          <ul className='flex flex-col gap-2'>
            {open.map(item => (
              <li key={item.id} className={'bg-backgroundPaper flex flex-col gap-3 rounded-lg border p-3 ' + (item.holds_line ? 'border-red-600' : 'border-amber-500')} data-field-stop={item.stop_number}>
                <div>
                  <p className='text-textPrimary font-bold'>{STOP_CATEGORY_LABELS[item.category as StopCategory] || item.category}</p>
                  <p className='text-textSecondary text-sm'>{[item.stop_number, item.station, item.description].filter(Boolean).join(' · ')}</p>
                </div>
                {(item.holds_line ? here.manage : here.operate) ? (
                  <FieldResumeStop stopId={item.id} holds={item.holds_line} />
                ) : (
                  <p className='text-sm font-semibold'>{item.holds_line ? 'A manager must release this stop.' : 'An operator must resume the line.'}</p>
                )}
              </li>
            ))}
          </ul>
        ) : (
          <FieldEmpty>No open safety stops.</FieldEmpty>
        )}
      </FieldSection>
      {down.length ? (
        <FieldSection title='Machines out of service' testId='field-line-machines'>
          <ul className='flex flex-col gap-2'>
            {down.map(item => (
              <li key={item.asset_id}>
                <FieldListRow title={item.asset!.name} detail={[item.asset!.asset_number, item.station, 'DO NOT USE'].filter(Boolean).join(' · ')} />
              </li>
            ))}
          </ul>
        </FieldSection>
      ) : null}
    </div>
  )
}

export default FieldLinePage
