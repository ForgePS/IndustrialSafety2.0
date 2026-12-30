'use client'

import { type FormEvent, type ReactNode, useState, useTransition } from 'react'

import { useRouter } from 'next/navigation'
import { Button, type ButtonProps } from '@repo/ui/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger
} from '@repo/ui/components/ui/dialog'
import { toast } from '@repo/ui/utils/toast'

/**
 * Slice 49: every Human Resources form. A page describes the fields and passes a server action; the button opens the
 * form in a dialog, sends plain text values and shows what the action answered. The dialog stays open on an error, so
 * nothing typed is lost.
 */

export type Choice = { key: string; label: string }

export type Field = {
  name: string
  label: string
  type?: 'text' | 'textarea' | 'select' | 'date' | 'number' | 'check' | 'email' | 'tel' | 'heading' | 'datetime'
  options?: readonly Choice[]
  placeholder?: string
  help?: string
  required?: boolean
  value?: string | number | boolean | null
  half?: boolean
  step?: string
  rows?: number

  /** Shown only while another field holds one of these values ("1" for a ticked box). */
  when?: { field: string; is: string[] }
}

export type HrAction = (values: Record<string, string>) => Promise<{ error?: string; message?: string; href?: string }>

const box =
  'border-input bg-card text-textPrimary focus-visible:outline-primary w-full rounded-md border px-3 py-2 text-sm'

const start = (fields: Field[]) =>
  Object.fromEntries(
    fields
      .filter(field => field.type !== 'heading')
      .map(field => [field.name, field.type === 'check' ? (field.value ? '1' : '') : String(field.value ?? '')])
  ) as Record<string, string>

export const FieldInput = ({
  field,
  value,
  onChange,
  idPrefix = 'hr'
}: {
  field: Field
  value: string
  onChange: (value: string) => void
  idPrefix?: string
}) => {
  const id = `${idPrefix}-${field.name}`
  const helpId = field.help ? id + '-help' : undefined
  const shared = { id, name: field.name, required: field.required, 'aria-describedby': helpId }

  if (field.type === 'heading')
    return <p className='text-textPrimary mt-2 border-b pb-1 text-sm font-semibold sm:col-span-2'>{field.label}</p>

  if (field.type === 'check')
    return (
      <label htmlFor={id} className={'flex items-start gap-2.5 text-sm ' + (field.half ? '' : 'sm:col-span-2')}>
        <input
          {...shared}
          type='checkbox'
          checked={value === '1'}
          onChange={event => onChange(event.target.checked ? '1' : '')}
          className='accent-primary mt-0.5 h-4 w-4'
        />
        <span>
          <span className='font-medium'>{field.label}</span>
          {field.help ? (
            <span id={helpId} className='text-textSecondary block text-xs'>
              {field.help}
            </span>
          ) : null}
        </span>
      </label>
    )

  return (
    <div className={'flex min-w-0 flex-col gap-1 ' + (field.half ? '' : 'sm:col-span-2')}>
      <label htmlFor={id} className='text-sm font-medium'>
        {field.label}
        {field.required ? <span className='text-destructive'> *</span> : null}
      </label>
      {field.type === 'textarea' ? (
        <textarea
          {...shared}
          value={value}
          rows={field.rows || 4}
          placeholder={field.placeholder}
          onChange={event => onChange(event.target.value)}
          className={box}
        />
      ) : field.type === 'select' ? (
        <select
          {...shared}
          value={value}
          onChange={event => onChange(event.target.value)}
          className={box + ' h-[38px]'}
        >
          <option value=''>{field.placeholder || 'Choose…'}</option>
          {field.options?.map(option => (
            <option key={option.key} value={option.key}>
              {option.label}
            </option>
          ))}
        </select>
      ) : (
        <input
          {...shared}
          type={field.type === 'datetime' ? 'datetime-local' : field.type || 'text'}
          step={field.type === 'number' ? field.step || 'any' : undefined}
          value={value}
          placeholder={field.placeholder}
          onChange={event => onChange(event.target.value)}
          className={box + ' h-[38px]'}
        />
      )}
      {field.help ? (
        <p id={helpId} className='text-textSecondary text-xs'>
          {field.help}
        </p>
      ) : null}
    </div>
  )
}

/** Runs an action with a toast, a redirect when it gives one, and a refresh. */
export const useHrAction = () => {
  const router = useRouter()
  const [pending, startTransition] = useTransition()

  const send = (action: HrAction, values: Record<string, string>, done?: () => void) =>
    startTransition(async () => {
      const result = await action(values).catch(
        () =>
          ({ error: 'That could not be sent. Check your connection and try again.' }) as Awaited<ReturnType<HrAction>>
      )

      if (result.error) return void toast('error', result.error)
      if (result.message) toast('success', result.message)
      done?.()
      if (result.href) router.push(result.href)
      router.refresh()
    })

  return { pending, send }
}

export const HrFormButton = ({
  label,
  title,
  description,
  fields,
  action,
  base = {},
  submit = 'Save',
  variant = 'outline',
  size = 'default',
  danger = false
}: {
  label: ReactNode
  title: string
  description?: string
  fields: Field[]
  action: HrAction

  /** Values sent along that the person doesn't type (record ids). */
  base?: Record<string, string>
  submit?: string
  variant?: ButtonProps['variant']
  size?: ButtonProps['size']
  danger?: boolean
}) => {
  const [open, setOpen] = useState(false)
  const [values, setValues] = useState(() => start(fields))
  const { pending, send } = useHrAction()
  const shown = fields.filter(field => !field.when || field.when.is.includes(values[field.when.field] || ''))

  const onSubmit = (event: FormEvent) => {
    event.preventDefault()
    const sent: Record<string, string> = { ...base }

    for (const field of shown) {
      if (field.type === 'heading') continue
      const value = values[field.name] || ''

      sent[field.name] = value

      // The browser knows its own time zone; the server doesn't.
      if (field.type === 'datetime' && value) sent[field.name + '_utc'] = new Date(value).toISOString()
    }

    send(action, sent, () => setOpen(false))
  }

  return (
    <Dialog
      open={open}
      onOpenChange={next => {
        if (next) setValues(start(fields))
        setOpen(next)
      }}
    >
      <DialogTrigger asChild>
        <Button type='button' variant={variant} size={size}>
          {label}
        </Button>
      </DialogTrigger>
      <DialogContent
        className='max-h-[92dvh] overflow-y-auto'
        {...(description ? {} : { 'aria-describedby': undefined })}
      >
        <DialogHeader>
          <DialogTitle className='pr-6 text-xl'>{title}</DialogTitle>
          {description ? (
            <DialogDescription className='text-textSecondary text-sm'>{description}</DialogDescription>
          ) : null}
        </DialogHeader>
        <form onSubmit={onSubmit} className='flex flex-col gap-5'>
          <div className='grid gap-4 sm:grid-cols-2'>
            {shown.map(field => (
              <FieldInput
                key={field.name}
                field={field}
                value={values[field.name] || ''}
                onChange={value => setValues(current => ({ ...current, [field.name]: value }))}
              />
            ))}
          </div>
          <div className='flex flex-wrap justify-end gap-2'>
            <Button type='button' variant='ghost' onClick={() => setOpen(false)}>
              Cancel
            </Button>
            <Button type='submit' variant={danger ? 'destructive' : 'default'} disabled={pending}>
              {pending ? 'Saving…' : submit}
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  )
}

/** One click, with a question first when it matters. */
export const HrActionButton = ({
  label,
  action,
  values = {},
  ask,
  variant = 'outline',
  size = 'default'
}: {
  label: ReactNode
  action: HrAction
  values?: Record<string, string>
  ask?: string
  variant?: ButtonProps['variant']
  size?: ButtonProps['size']
}) => {
  const { pending, send } = useHrAction()

  return (
    <Button
      type='button'
      variant={variant}
      size={size}
      disabled={pending}
      onClick={() => {
        if (!ask || window.confirm(ask)) send(action, values)
      }}
    >
      {pending ? 'Working…' : label}
    </Button>
  )
}

export const PrintButton = () => (
  <Button type='button' variant='outline' onClick={() => window.print()}>
    Print
  </Button>
)
