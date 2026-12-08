'use client'

import { useState, useTransition } from 'react'

import { useRouter } from 'next/navigation'
import { Button } from '@repo/ui/components/ui/button'
import { toast } from '@repo/ui/utils/toast'

import type { RoomChoice } from '@/app/(back)/supplies/purchasingData'
import {
  approveCount,
  cancelCount,
  recordCount,
  reopenCount,
  startCount,
  submitCount
} from '@/app/(back)/supplies/purchasingActions'
import {
  COUNT_TYPE_LABELS,
  COUNT_TYPES,
  countAllows,
  countProgress,
  formatQuantity,
  numberOrNull
} from '@/lib/forgeSupplyRules'

import { field } from './ItemForm'
import { ActionDialog, label } from './SupplyDialog'

/** Port slice 28c: start a count, count the sheet, submit it, and approve or send it back. */

export const StartCountForm = ({
  rooms,
  categories,
  blindDefault
}: {
  rooms: RoomChoice[]
  categories: { id: string; name: string }[]
  blindDefault: boolean
}) => {
  const router = useRouter()
  const [pending, startTransition] = useTransition()

  const [values, setValues] = useState({
    supply_location_id: rooms.length === 1 ? rooms[0].id : '',
    category_id: '',
    count_type: 'cycle',
    blind: blindDefault,
    note: ''
  })

  return (
    <form
      className='grid max-w-3xl gap-3 sm:grid-cols-2'
      data-start-count
      onSubmit={event => {
        event.preventDefault()
        if (!values.supply_location_id) return void toast('error', 'Choose the supply room to count.')
        startTransition(async () => {
          const result = await startCount(values)

          if (result.error) return void toast('error', result.error)
          toast('success', result.message || 'Started.')
          router.push('/supplies/counts/' + result.id)
          router.refresh()
        })
      }}
    >
      <label className={label}>
        Supply room
        <select
          value={values.supply_location_id}
          onChange={event => setValues(current => ({ ...current, supply_location_id: event.target.value }))}
          className={field}
          data-field='supply_location_id'
        >
          <option value=''>Choose…</option>
          {rooms.map(room => (
            <option key={room.id} value={room.id}>
              {room.name}
              {room.location_name ? ` · ${room.location_name}` : ''}
            </option>
          ))}
        </select>
      </label>
      <label className={label}>
        Only this category
        <select
          value={values.category_id}
          onChange={event => setValues(current => ({ ...current, category_id: event.target.value }))}
          className={field}
          data-field='category_id'
        >
          <option value=''>Everything in the room</option>
          {categories.map(category => (
            <option key={category.id} value={category.id}>
              {category.name}
            </option>
          ))}
        </select>
      </label>
      <label className={label}>
        Kind
        <select
          value={values.count_type}
          onChange={event => setValues(current => ({ ...current, count_type: event.target.value }))}
          className={field}
          data-field='count_type'
        >
          {COUNT_TYPES.map(type => (
            <option key={type} value={type}>
              {COUNT_TYPE_LABELS[type]}
            </option>
          ))}
        </select>
      </label>
      <label className='flex items-center gap-2 self-end pb-2 text-sm'>
        <input
          type='checkbox'
          checked={values.blind}
          onChange={event => setValues(current => ({ ...current, blind: event.target.checked }))}
          data-field='blind'
        />
        Blind count (counters don&apos;t see what is expected)
      </label>
      <label className={label + ' sm:col-span-2'}>
        Note
        <input
          value={values.note}
          onChange={event => setValues(current => ({ ...current, note: event.target.value }))}
          className={field}
          maxLength={1000}
          data-field='note'
        />
      </label>
      <Button type='submit' disabled={pending} className='self-start' data-start-count-button>
        {pending ? 'Starting…' : 'Start count'}
      </Button>
    </form>
  )
}

export type SheetLine = {
  id: string
  label: string
  lot: string | null
  unit_of_measure: string

  /** Null on a blind count while it is being counted: the browser never gets it. */
  expected: number | null
  counted: number | null
  note: string | null
}

/** The count sheet: what was counted on each line (expected hidden on a blind count), saved as you go, then submitted. */
export const CountSheet = ({
  countId,
  lines,
  blind,
  editable,
  needsApproval
}: {
  countId: string
  lines: SheetLine[]
  blind: boolean
  editable: boolean
  needsApproval: boolean
}) => {
  const router = useRouter()
  const [pending, startTransition] = useTransition()

  const [values, setValues] = useState(() =>
    Object.fromEntries(
      lines.map(line => [
        line.id,
        { counted: line.counted === null ? '' : formatQuantity(line.counted), note: line.note || '' }
      ])
    )
  )

  const progress = countProgress(
    lines.map(line => ({ expected: line.expected ?? 0, counted: numberOrNull(values[line.id].counted) }))
  )

  const changed = lines.filter(
    line =>
      (numberOrNull(values[line.id].counted) ?? null) !== line.counted ||
      (values[line.id].note || '') !== (line.note || '')
  )

  const save = (then?: () => Promise<{ error?: string; message?: string }>) =>
    startTransition(async () => {
      if (changed.length) {
        const saved = await recordCount(
          countId,
          changed.map(line => ({ line_id: line.id, counted: values[line.id].counted, note: values[line.id].note }))
        )

        if (saved.error) return void toast('error', saved.error)
        if (!then) toast('success', saved.message || 'Saved.')
      }

      if (then) {
        const result = await then()

        if (result.error) return void toast('error', result.error)
        toast('success', result.message || 'Done.')
      }

      router.refresh()
    })

  return (
    <div className='flex flex-col gap-3' data-count-sheet>
      <p className='text-textSecondary text-sm' data-count-progress>
        {progress.counted} of {progress.total} counted
        {blind ? '' : ` · ${progress.differences} ${progress.differences === 1 ? 'difference' : 'differences'}`}
      </p>
      <div className='overflow-x-auto'>
        <table className='w-full text-sm'>
          <thead className='text-textSecondary border-b text-left text-xs uppercase'>
            <tr>
              <th className='px-3 py-2'>Item</th>
              {blind ? null : <th className='px-3 py-2'>Expected</th>}
              <th className='w-32 px-3 py-2'>Counted</th>
              {blind ? null : <th className='px-3 py-2'>Difference</th>}
              <th className='px-3 py-2'>Note</th>
            </tr>
          </thead>
          <tbody>
            {lines.map(line => {
              const counted = numberOrNull(values[line.id].counted)
              const difference = counted === null || line.expected === null ? null : counted - line.expected

              return (
                <tr
                  key={line.id}
                  className='border-b last:border-0'
                  data-count-line={line.label + (line.lot ? ' ' + line.lot : '')}
                >
                  <td className='px-3 py-2'>
                    {line.label}
                    {line.lot ? <span className='text-textSecondary block text-xs'>{line.lot}</span> : null}
                  </td>
                  {blind ? null : (
                    <td className='px-3 py-2'>
                      {line.expected === null ? '' : formatQuantity(line.expected)} {line.unit_of_measure}
                    </td>
                  )}
                  <td className='px-3 py-2'>
                    {editable ? (
                      <input
                        type='number'
                        min={0}
                        step='any'
                        value={values[line.id].counted}
                        onChange={event =>
                          setValues(current => ({
                            ...current,
                            [line.id]: { ...current[line.id], counted: event.target.value }
                          }))
                        }
                        className={field}
                        data-field='counted'
                      />
                    ) : (
                      formatQuantity(line.counted)
                    )}
                  </td>
                  {blind ? null : (
                    <td
                      className={'px-3 py-2 ' + (difference ? 'font-medium text-amber-700 dark:text-amber-300' : '')}
                      data-difference
                    >
                      {difference === null
                        ? ''
                        : difference > 0
                          ? '+' + formatQuantity(difference)
                          : formatQuantity(difference)}
                    </td>
                  )}
                  <td className='px-3 py-2'>
                    {editable ? (
                      <input
                        value={values[line.id].note}
                        onChange={event =>
                          setValues(current => ({
                            ...current,
                            [line.id]: { ...current[line.id], note: event.target.value }
                          }))
                        }
                        className={field}
                        maxLength={300}
                        data-field='note'
                      />
                    ) : (
                      line.note
                    )}
                  </td>
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>
      {editable ? (
        <div className='flex flex-wrap gap-2'>
          <Button
            type='button'
            variant='outline'
            disabled={pending || !changed.length}
            onClick={() => save()}
            data-save-count
          >
            Save counts
          </Button>
          <Button
            type='button'
            disabled={pending || progress.counted < progress.total}
            onClick={() => {
              const question = needsApproval
                ? 'Submit the count? Differences wait for approval before stock changes.'
                : 'Submit the count? Differences are posted to stock now.'

              if (window.confirm(question)) save(() => submitCount(countId))
            }}
            data-submit-count
          >
            Submit count
          </Button>
        </div>
      ) : null}
    </div>
  )
}

export const CountReviewButtons = ({
  countId,
  status,
  canApprove,
  canCancel
}: {
  countId: string
  status: string
  canApprove: boolean
  canCancel: boolean
}) => {
  const [note, setNote] = useState('')

  const noteField = (text: string) => (
    <label className={label}>
      {text}
      <textarea
        value={note}
        onChange={event => setNote(event.target.value)}
        className={field}
        rows={2}
        maxLength={1000}
        data-field='note'
      />
    </label>
  )

  return (
    <>
      {canApprove && countAllows(status, 'approve') ? (
        <>
          <ActionDialog
            trigger='Approve and post'
            title='Approve the count'
            description='Each difference is posted to stock as an adjustment.'
            saveLabel='Approve'
            name='approve-count'
            variant='default'
            action={() => approveCount(countId, note)}
          >
            {noteField('Note (optional)')}
          </ActionDialog>
          <ActionDialog
            trigger='Send back'
            title='Send back for a recount'
            saveLabel='Send back'
            name='reopen-count'
            action={() => reopenCount(countId, note)}
          >
            {noteField('What needs recounting')}
          </ActionDialog>
        </>
      ) : null}
      {canCancel && countAllows(status, 'cancel') ? (
        <ActionDialog
          trigger='Cancel count'
          title='Cancel the count'
          description='Nothing is adjusted.'
          saveLabel='Cancel count'
          name='cancel-count'
          variant='destructive'
          action={() => cancelCount(countId, note)}
        >
          {noteField('Why (optional)')}
        </ActionDialog>
      ) : null}
    </>
  )
}
