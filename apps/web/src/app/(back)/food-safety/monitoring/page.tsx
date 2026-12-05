import type { Metadata } from 'next'

import { recordReading, reviewLogs, voidLog } from '@/app/(back)/food-safety/actions'
import FoodForm from '@/components/food-safety/FoodForm'
import { Empty, FoodHeader, Pill, RecordLink, Section, Table, Td, fmtDate, fmtTime } from '@/components/food-safety/ui'
import { covers, foodPage, listLogs, lotsForMonitoring, monitoringBoard, todayIso } from '@/lib/forgeFoodSafety'
import { describeLimits, frequencyLabel } from '@/lib/forgeFoodSafetyRules'

export const metadata: Metadata = { title: 'Food safety monitoring' }

const DUE_LABEL: Record<string, string> = {
  never: 'Never recorded',
  ok: 'On schedule',
  due_soon: 'Due now',
  overdue: 'Overdue'
}

const reading = (row: any) =>
  row.numeric_value !== null && row.numeric_value !== undefined
    ? `${Number(row.numeric_value)}${row.forge_food_controls?.unit ? ' ' + row.forge_food_controls.unit : ''}`
    : row.passed
      ? 'Pass'
      : 'Fail'

/**
 * Slice 16: CCP and preventive control monitoring. Readings are checked against the critical limits by the
 * database; a reading outside them opens a deviation. Monitoring records are reviewed by someone else within the
 * records review window.
 */
const MonitoringPage = async () => {
  const { organizationId, userId, rights, timeZone } = await foodPage()

  const [board, recent, unreviewed] = await Promise.all([
    monitoringBoard(organizationId, rights),
    listLogs(organizationId, rights, { limit: 100 }),
    rights.verify ? listLogs(organizationId, rights, { unreviewedOnly: true, limit: 300 }) : Promise.resolve([])
  ])

  const recordable = board.filter((row: any) => covers(rights.record, row.plan?.location_id))
  const lots = rights.record ? await lotsForMonitoring(organizationId, rights.record.locations) : []
  const today = todayIso()

  const reviewable = unreviewed.filter(
    (row: any) => row.recorded_by !== userId && covers(rights.verify, row.location_id)
  )

  return (
    <div className='flex flex-col gap-6'>
      <FoodHeader
        title='Monitoring'
        description='Record CCP and preventive control readings, see what is due, and review the records.'
        current='monitoring'
        rights={rights}
      />

      {recordable.length ? (
        <Section title='Record a reading' name='record' id='record'>
          <FoodForm
            name='reading'
            action={recordReading}
            submitLabel='Record reading'
            resetOnSuccess
            columns={3}
            fields={[
              {
                name: 'controlId',
                label: 'Control',
                type: 'select',
                required: true,
                emptyLabel: 'Pick a control',
                wide: true,
                options: recordable.map((row: any) => ({
                  key: row.id,
                  label: `${row.plan?.locations?.name} · ${row.code} ${row.name} (${describeLimits(row)})`
                }))
              },
              {
                name: 'numericValue',
                label: 'Measured value',
                type: 'number',
                step: 'any',
                help: 'For measured controls.'
              },
              {
                name: 'passed',
                label: 'Pass / fail',
                type: 'select',
                options: [
                  { key: 'pass', label: 'Pass' },
                  { key: 'fail', label: 'Fail' }
                ],
                emptyLabel: '—',
                help: 'For pass/fail checks.'
              },
              {
                name: 'lotId',
                label: 'Lot',
                type: 'select',
                options: lots.map((lot: any) => ({ key: lot.id, label: lot.lot_number })),
                emptyLabel: 'No lot',
                help: 'A lot named on a failed reading goes on hold.'
              },
              { name: 'recordedAt', label: 'Taken at (if not now)', type: 'datetime' },
              { name: 'notes', label: 'Notes', type: 'textarea' }
            ]}
          />
        </Section>
      ) : null}

      <Section title='Controls' name='board'>
        {board.length ? (
          <Table head={['Control', 'Plan', 'Location', 'Limits', 'Frequency', 'Last reading', 'Status']} name='board'>
            {board.map((row: any) => (
              <tr key={row.id} className='border-b last:border-0' data-control={row.code}>
                <Td>
                  <strong>{row.code}</strong> {row.name}
                </Td>
                <Td>
                  <RecordLink href={'/food-safety/plans/' + row.plan_id}>
                    {row.plan?.plan_number} v{row.plan?.version}
                  </RecordLink>
                </Td>
                <Td>{row.plan?.locations?.name}</Td>
                <Td>{describeLimits(row)}</Td>
                <Td>{frequencyLabel(row.frequency_minutes)}</Td>
                <Td>
                  {row.last ? (
                    <>
                      {fmtTime(row.last.recorded_at, timeZone)}
                      {!row.last.within_limits ? (
                        <span className='text-error ml-1 font-semibold'>(outside limit)</span>
                      ) : null}
                    </>
                  ) : (
                    '—'
                  )}
                </Td>
                <Td>
                  <Pill status={row.due} label={DUE_LABEL[row.due]} />
                </Td>
              </tr>
            ))}
          </Table>
        ) : (
          <Empty>No approved plan with active controls in your locations.</Empty>
        )}
      </Section>

      {rights.verify ? (
        <Section title='Records review' name='review'>
          <p id='review' className='text-textSecondary text-sm'>
            21 CFR 117.165 requires monitoring and corrective action records to be reviewed within 7 working days. You
            can&apos;t review your own records.
          </p>
          {reviewable.length ? (
            <FoodForm
              name='review'
              action={reviewLogs}
              submitLabel='Mark reviewed'
              columns={1}
              initial={{ logIds: [] }}
              fields={[
                {
                  name: 'logIds',
                  label: `${reviewable.length} record${reviewable.length === 1 ? '' : 's'} to review`,
                  type: 'checkboxes',
                  options: reviewable.map((row: any) => ({
                    key: row.id,
                    label: `${row.reviewDueOn < today ? 'PAST DUE · ' : ''}${fmtTime(row.recorded_at, timeZone)} · ${row.forge_food_controls?.code} · ${reading(row)}${row.within_limits ? '' : ' (outside limit)'} · ${row.recorder || 'Unknown'} · review by ${fmtDate(row.reviewDueOn)}`
                  }))
                }
              ]}
            />
          ) : (
            <Empty>Nothing waiting for your review.</Empty>
          )}
        </Section>
      ) : null}

      <Section title='Recent records' name='recent'>
        {recent.length ? (
          <Table
            head={['Taken', 'Control', 'Reading', 'Result', 'Lot', 'By', 'Reviewed', ...(rights.manage ? [''] : [])]}
            name='logs'
          >
            {recent.map((row: any) => (
              <tr
                key={row.id}
                className={'border-b last:border-0 ' + (row.voided_at ? 'line-through opacity-60' : '')}
                data-log={row.forge_food_controls?.code}
              >
                <Td>{fmtTime(row.recorded_at, timeZone)}</Td>
                <Td>{row.forge_food_controls?.code}</Td>
                <Td>{reading(row)}</Td>
                <Td>
                  <Pill
                    status={row.within_limits ? 'ok' : 'overdue'}
                    label={row.within_limits ? 'Within limits' : 'Outside limit'}
                  />
                </Td>
                <Td>{row.forge_food_lots?.lot_number || '—'}</Td>
                <Td>{row.recorder}</Td>
                <Td>
                  {row.reviewed_at
                    ? `${fmtDate(row.reviewed_at)} · ${row.reviewer}`
                    : row.voided_at
                      ? `Voided: ${row.void_reason}`
                      : '—'}
                </Td>
                {rights.manage ? (
                  <Td>
                    {!row.voided_at && row.within_limits && covers(rights.manage, row.location_id) ? (
                      <details>
                        <summary className='text-textSecondary cursor-pointer text-xs'>Void</summary>
                        <FoodForm
                          name={'void-' + row.id}
                          action={voidLog.bind(null, row.id)}
                          submitLabel='Void record'
                          destructive
                          columns={1}
                          fields={[{ name: 'reason', label: 'Reason', required: true }]}
                        />
                      </details>
                    ) : null}
                  </Td>
                ) : null}
              </tr>
            ))}
          </Table>
        ) : (
          <Empty>No monitoring records yet.</Empty>
        )}
      </Section>
    </div>
  )
}

export default MonitoringPage
