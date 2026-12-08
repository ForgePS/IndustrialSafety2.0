'use client'

import { useState, useTransition } from 'react'

import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { Button } from '@repo/ui/components/ui/button'
import { toast } from '@repo/ui/utils/toast'

import { actOnRecall, closeRecall, saveRecall, scanRecall } from '@/app/(back)/supplies/purchasingActions'
import type { RecallAction } from '@/lib/forgeSupplyRules'
import {
  formatQuantity,
  RECALL_ACTION_LABELS,
  RECALL_ACTIONS,
  RECALL_MATCH_LABELS,
  recallActionAllowed
} from '@/lib/forgeSupplyRules'

import { field } from './ItemForm'
import { RecallMatchBadge } from './SupplyBadges'
import { useRun } from './SupplyActionButtons'
import { ActionDialog, label } from './SupplyDialog'

/** Port slice 28c: a recall notice, what it affects, and dealing with each affected lot, unit, stock row or person. */

export type RecallFormValues = {
  title: string
  manufacturer: string
  reference: string
  notice_date: string
  item_id: string
  model: string
  lot_numbers: string
  serial_numbers: string
  description: string
  action_required: string
}

export const RecallForm = ({
  recallId,
  initial,
  items
}: {
  recallId?: string
  initial: RecallFormValues
  items: { id: string; name: string; item_number: string }[]
}) => {
  const router = useRouter()
  const [pending, startTransition] = useTransition()
  const [values, setValues] = useState(initial)
  const set = (key: keyof RecallFormValues, value: string) => setValues(current => ({ ...current, [key]: value }))

  const input = (key: keyof RecallFormValues, text: string, type = 'text') => (
    <label className={label}>
      {text}
      <input
        type={type}
        value={values[key]}
        onChange={event => set(key, event.target.value)}
        className={field}
        maxLength={200}
        data-field={key}
      />
    </label>
  )

  return (
    <form
      className='flex max-w-3xl flex-col gap-4'
      data-recall-form={recallId ? 'edit' : 'new'}
      onSubmit={event => {
        event.preventDefault()
        if (!values.title.trim()) return void toast('error', "Enter the recall's title.")
        if (!values.item_id) return void toast('error', 'Choose the recalled item.')
        startTransition(async () => {
          const result = await saveRecall(recallId || null, values)

          if (result.error) return void toast('error', result.error)
          toast('success', result.message || 'Saved.')
          router.push('/supplies/recalls/' + (result.id || recallId))
          router.refresh()
        })
      }}
    >
      {input('title', 'Title')}
      <div className='grid gap-3 sm:grid-cols-2'>
        <label className={label}>
          Recalled item
          <select
            value={values.item_id}
            onChange={event => set('item_id', event.target.value)}
            className={field}
            data-field='item_id'
          >
            <option value=''>Choose…</option>
            {items.map(item => (
              <option key={item.id} value={item.id}>
                {item.name} ({item.item_number})
              </option>
            ))}
          </select>
        </label>
        {input('manufacturer', 'Manufacturer')}
        {input('model', 'Model')}
        {input('reference', 'Notice or reference number')}
        {input('notice_date', 'Notice date', 'date')}
      </div>
      <div className='grid gap-3 sm:grid-cols-2'>
        <label className={label}>
          Lot numbers
          <textarea
            value={values.lot_numbers}
            onChange={event => set('lot_numbers', event.target.value)}
            className={field}
            rows={3}
            data-field='lot_numbers'
          />
          <span className='text-textSecondary text-xs font-normal'>One per line or separated by commas.</span>
        </label>
        <label className={label}>
          Serial or asset numbers
          <textarea
            value={values.serial_numbers}
            onChange={event => set('serial_numbers', event.target.value)}
            className={field}
            rows={3}
            data-field='serial_numbers'
          />
          <span className='text-textSecondary text-xs font-normal'>
            Leave both empty when every one of the item is recalled.
          </span>
        </label>
      </div>
      <label className={label}>
        What the notice says
        <textarea
          value={values.description}
          onChange={event => set('description', event.target.value)}
          className={field}
          rows={3}
          maxLength={4000}
          data-field='description'
        />
      </label>
      <label className={label}>
        What to do
        <textarea
          value={values.action_required}
          onChange={event => set('action_required', event.target.value)}
          className={field}
          rows={2}
          maxLength={2000}
          data-field='action_required'
        />
      </label>
      <Button type='submit' disabled={pending} className='self-start' data-save-recall>
        {pending ? 'Saving…' : recallId ? 'Save recall' : 'Save and find what is affected'}
      </Button>
    </form>
  )
}

export type MatchRow = {
  id: string
  match_kind: string
  label: string
  where: string
  person: string | null
  person_href: string | null
  quantity: number | null
  status: string
  note: string | null
  held: boolean
  can_act: boolean
}

/** What a recall found: choose rows and quarantine, remove or clear them. */
export const RecallMatches = ({ recallId, rows, open }: { recallId: string; rows: MatchRow[]; open: boolean }) => {
  const [chosen, setChosen] = useState<string[]>([])
  const [action, setAction] = useState<RecallAction>('quarantine')
  const [note, setNote] = useState('')

  const { pending, run } = useRun(() => {
    setChosen([])
    setNote('')
  })

  const picked = rows.filter(row => chosen.includes(row.id))
  const blocked = picked.filter(row => !recallActionAllowed(row, action))

  return (
    <div className='flex flex-col gap-3' data-recall-matches>
      <div className='overflow-x-auto'>
        <table className='w-full text-sm'>
          <thead className='text-textSecondary border-b text-left text-xs uppercase'>
            <tr>
              {open ? <th className='px-3 py-2' /> : null}
              <th className='px-3 py-2'>Found</th>
              <th className='px-3 py-2'>Where</th>
              <th className='px-3 py-2'>Quantity</th>
              <th className='px-3 py-2'>Status</th>
            </tr>
          </thead>
          <tbody>
            {rows.map(row => (
              <tr key={row.id} className='border-b align-top last:border-0' data-match-row={row.label}>
                {open ? (
                  <td className='px-3 py-2'>
                    {row.can_act ? (
                      <input
                        type='checkbox'
                        checked={chosen.includes(row.id)}
                        onChange={event =>
                          setChosen(current =>
                            event.target.checked ? [...current, row.id] : current.filter(id => id !== row.id)
                          )
                        }
                        aria-label={'Choose ' + row.label}
                      />
                    ) : null}
                  </td>
                ) : null}
                <td className='px-3 py-2'>
                  <span className='text-textSecondary block text-xs'>{RECALL_MATCH_LABELS[row.match_kind]}</span>
                  {row.label}
                </td>
                <td className='px-3 py-2'>
                  {row.where}
                  {row.person ? (
                    <span className='block'>
                      {row.held ? 'With ' : 'Was with '}
                      {row.person_href ? (
                        <Link href={row.person_href} className='text-primary hover:underline'>
                          {row.person}
                        </Link>
                      ) : (
                        row.person
                      )}
                    </span>
                  ) : null}
                </td>
                <td className='px-3 py-2'>{row.quantity === null ? '' : formatQuantity(row.quantity)}</td>
                <td className='px-3 py-2'>
                  <RecallMatchBadge status={row.status} />
                  {row.held && row.status === 'open' ? (
                    <span className='text-textSecondary block text-xs'>Record the return, then quarantine it.</span>
                  ) : null}
                  {row.note ? <span className='text-textSecondary block text-xs'>{row.note}</span> : null}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {open && rows.some(row => row.can_act) ? (
        <div className='flex flex-wrap items-end gap-2 rounded-md border p-3'>
          <label className={label}>
            Action
            <select
              value={action}
              onChange={event => setAction(event.target.value as RecallAction)}
              className={field}
              data-field='recall_action'
            >
              {RECALL_ACTIONS.map(key => (
                <option key={key} value={key}>
                  {RECALL_ACTION_LABELS[key]}
                </option>
              ))}
            </select>
          </label>
          <label className={label + ' min-w-64 flex-1'}>
            Note {action === 'clear' ? '(why it is not affected)' : '(optional)'}
            <input
              value={note}
              onChange={event => setNote(event.target.value)}
              className={field}
              maxLength={1000}
              data-field='recall_note'
            />
          </label>
          <Button
            type='button'
            disabled={pending || !picked.length || blocked.length > 0 || (action === 'clear' && !note.trim())}
            onClick={() => run(() => actOnRecall(recallId, chosen, action, note))}
            data-recall-apply
          >
            {pending ? 'Working…' : `Apply to ${picked.length}`}
          </Button>
          {blocked.length ? (
            <p className='text-destructive w-full text-xs' data-recall-blocked>
              {blocked[0].held || blocked[0].match_kind === 'assignment'
                ? 'Something chosen is still with a person: record its return first, or mark it not affected.'
                : 'Stock without lots is removed, not quarantined.'}
            </p>
          ) : null}
        </div>
      ) : null}
    </div>
  )
}

export const RecallButtons = ({ recallId, openMatches }: { recallId: string; openMatches: number }) => {
  const [note, setNote] = useState('')
  const { pending, run } = useRun()

  return (
    <>
      <Button
        type='button'
        size='sm'
        variant='outline'
        disabled={pending}
        onClick={() => run(() => scanRecall(recallId))}
        data-action='scan-recall'
      >
        Look again
      </Button>
      <ActionDialog
        trigger='Close recall'
        title='Close the recall'
        description={
          openMatches
            ? `${openMatches} affected records are still to deal with.`
            : 'Everything it found has been dealt with.'
        }
        saveLabel='Close recall'
        name='close-recall'
        disabled={openMatches > 0}
        action={() => closeRecall(recallId, note)}
      >
        <label className={label}>
          Note
          <textarea
            value={note}
            onChange={event => setNote(event.target.value)}
            className={field}
            rows={2}
            maxLength={1000}
            data-field='note'
          />
        </label>
      </ActionDialog>
    </>
  )
}
