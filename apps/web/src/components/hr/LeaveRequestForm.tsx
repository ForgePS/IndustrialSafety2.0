'use client'

import { useEffect, useState } from 'react'

import { Button } from '@repo/ui/components/ui/button'

import { previewLeave, requestLeave } from '@/app/(back)/hr/actions/timeOff'
import { hours } from '@/lib/forgeHrRules'

import { FieldInput, useHrAction } from './HrForm'

type Kind = { id: string; name: string; available: number | null; notice: number; paid: boolean }

/** Slice 49: an employee asks for time off, seeing the hours it takes and what is left before sending. */
const LeaveRequestForm = ({ kinds, today }: { kinds: Kind[]; today: string }) => {
  const [kind, setKind] = useState(kinds[0]?.id || '')
  const [from, setFrom] = useState('')
  const [to, setTo] = useState('')
  const [part, setPart] = useState('')
  const [note, setNote] = useState('')
  const [preview, setPreview] = useState<{ hours: number; available: number | null } | null>(null)
  const { pending, send } = useHrAction()
  const end = to || from
  const oneDay = Boolean(from) && from === end

  useEffect(() => {
    let current = true

    setPreview(null)
    if (kind && from && end >= from) void previewLeave(kind, from, end).then(result => current && setPreview(result))

    return () => {
      current = false
    }
  }, [kind, from, end])

  const taking = preview ? (oneDay && Number(part) ? Number(part) : preview.hours) : 0
  const left = preview?.available !== null && preview ? preview.available! - taking : null
  const chosen = kinds.find(item => item.id === kind)

  return (
    <form
      className='flex flex-col gap-5'
      data-leave-form
      onSubmit={event => {
        event.preventDefault()
        send(
          requestLeave,
          { leave_type_id: kind, start_on: from, end_on: end, partial_hours: oneDay ? part : '', note },
          () => {
            setFrom('')
            setTo('')
            setPart('')
            setNote('')
          }
        )
      }}
    >
      <fieldset>
        <legend className='mb-2 text-sm font-medium'>Kind of time off</legend>
        <div className='grid gap-2 sm:grid-cols-2'>
          {kinds.map(item => (
            <label
              key={item.id}
              className={
                'has-[:focus-visible]:outline-primary flex cursor-pointer items-center justify-between gap-3 rounded-lg border px-4 py-3 text-sm has-[:focus-visible]:outline ' +
                (kind === item.id ? 'border-primary bg-primary/10' : 'hover:bg-muted/50')
              }
            >
              <span className='flex items-center gap-2.5'>
                <input
                  type='radio'
                  name='kind'
                  value={item.id}
                  checked={kind === item.id}
                  onChange={() => setKind(item.id)}
                  className='accent-primary h-4 w-4'
                />
                <span>
                  <span className='block font-medium'>{item.name}</span>
                  <span className='text-textSecondary text-xs'>{item.paid ? 'Paid' : 'Unpaid'}</span>
                </span>
              </span>
              {item.available !== null ? (
                <span className='text-textSecondary text-xs'>{hours(item.available)} h left</span>
              ) : null}
            </label>
          ))}
        </div>
      </fieldset>
      <div className='grid gap-4 sm:grid-cols-2'>
        <FieldInput
          field={{ name: 'from', label: 'First day', type: 'date', half: true, required: true }}
          value={from}
          onChange={setFrom}
          idPrefix='leave'
        />
        <FieldInput
          field={{ name: 'to', label: 'Last day', type: 'date', half: true, help: 'Leave blank for one day.' }}
          value={to}
          onChange={setTo}
          idPrefix='leave'
        />
        {oneDay ? (
          <FieldInput
            field={{
              name: 'part',
              label: 'Only part of the day? Hours',
              type: 'number',
              half: true,
              step: '0.25',
              help: 'Leave blank for the whole day.'
            }}
            value={part}
            onChange={setPart}
            idPrefix='leave'
          />
        ) : null}
        <FieldInput
          field={{
            name: 'note',
            label: 'Note for your supervisor',
            type: 'textarea',
            rows: 2,
            help: "You don't need to give medical details."
          }}
          value={note}
          onChange={setNote}
          idPrefix='leave'
        />
      </div>
      {preview ? (
        <div
          className={
            'rounded-lg px-4 py-3 text-sm ' +
            (left !== null && left < 0
              ? 'bg-red-100 text-red-800 dark:bg-red-900/40 dark:text-red-200'
              : 'bg-primary/10')
          }
          aria-live='polite'
          data-leave-preview
        >
          {preview.hours <= 0 ? (
            'Those days are already days off or holidays.'
          ) : (
            <>
              This takes <strong>{hours(taking)} hours</strong>.{' '}
              {left !== null
                ? left < 0
                  ? `You will have ${hours(preview.available)} by then, so it is ${hours(-left)} too many.`
                  : `You will have ${hours(left)} hours left.`
                : ''}
            </>
          )}
        </div>
      ) : chosen?.notice ? (
        <p className='text-textSecondary text-sm'>
          {chosen.name} needs {chosen.notice} days&apos; notice.
        </p>
      ) : null}
      <div>
        <Button type='submit' disabled={pending || !kind || !from || (from < today && Boolean(from))}>
          {pending ? 'Sending…' : 'Send request'}
        </Button>
        {from && from < today ? (
          <p className='text-destructive mt-2 text-sm'>That date has passed. Ask HR to enter it.</p>
        ) : null}
      </div>
    </form>
  )
}

export default LeaveRequestForm
