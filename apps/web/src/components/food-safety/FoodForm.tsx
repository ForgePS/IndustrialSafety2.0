'use client'

import { useState, useTransition } from 'react'

import { useRouter } from 'next/navigation'
import { Button } from '@repo/ui/components/ui/button'
import { toast } from '@repo/ui/utils/toast'

/**
 * Slice 16: one form for every Food Safety record. The fields are described by the page; the server action does
 * every check and returns `{ error }` or `{ message, redirect }`. Nothing is kept in the browser.
 */

export type FieldOption = { key: string; label: string }

export type Field = {
  name: string
  label: string
  type?: 'text' | 'textarea' | 'number' | 'date' | 'datetime' | 'select' | 'checkbox' | 'checkboxes'
  options?: readonly FieldOption[]
  required?: boolean
  help?: string
  placeholder?: string
  step?: string
  maxLength?: number
  wide?: boolean
  emptyLabel?: string
}

type Result = { error?: string; message?: string; id?: string; redirect?: string }

const field = 'bg-background w-full rounded-md border px-3 py-2 text-sm'

const FoodForm = ({
  action,
  fields,
  initial = {},
  values = {},
  submitLabel = 'Save',
  name,
  confirm,
  resetOnSuccess = false,
  destructive = false,
  columns = 2
}: {
  action: (input: Record<string, unknown>) => Promise<Result>
  fields: Field[]
  initial?: Record<string, unknown>
  values?: Record<string, unknown>
  submitLabel?: string
  name?: string
  confirm?: string
  resetOnSuccess?: boolean
  destructive?: boolean
  columns?: 1 | 2 | 3
}) => {
  const router = useRouter()
  const [pending, startTransition] = useTransition()
  const [state, setState] = useState<Record<string, unknown>>(initial)
  const [error, setError] = useState<string | null>(null)
  const set = (key: string, value: unknown) => setState(current => ({ ...current, [key]: value }))
  const grid = columns === 1 ? '' : columns === 3 ? 'md:grid-cols-3' : 'md:grid-cols-2'

  const control = (item: Field) => {
    const value = state[item.name]
    const common = { name: item.name, id: (name || 'f') + '-' + item.name, required: item.required, className: field }

    switch (item.type) {
      case 'textarea':
        return (
          <textarea
            {...common}
            rows={3}
            maxLength={item.maxLength || 5000}
            placeholder={item.placeholder}
            value={String(value ?? '')}
            onChange={event => set(item.name, event.target.value)}
          />
        )
      case 'select':
        return (
          <select {...common} value={String(value ?? '')} onChange={event => set(item.name, event.target.value)}>
            {!item.required || item.emptyLabel ? <option value=''>{item.emptyLabel || 'None'}</option> : null}
            {(item.options || []).map(option => (
              <option key={option.key} value={option.key}>
                {option.label}
              </option>
            ))}
          </select>
        )
      case 'checkbox':
        return null

      case 'checkboxes': {
        const list = Array.isArray(value) ? (value as string[]) : []

        return (
          <div className='grid max-h-64 gap-1 overflow-y-auto md:grid-cols-2' data-checkboxes={item.name}>
            {(item.options || []).map(option => (
              <label key={option.key} className='flex items-center gap-2 text-sm font-normal'>
                <input
                  type='checkbox'
                  name={item.name}
                  value={option.key}
                  checked={list.includes(option.key)}
                  onChange={event =>
                    set(
                      item.name,
                      event.target.checked ? [...list, option.key] : list.filter(key => key !== option.key)
                    )
                  }
                />
                {option.label}
              </label>
            ))}
            {!(item.options || []).length ? (
              <span className='text-textSecondary text-sm'>Nothing to pick yet.</span>
            ) : null}
          </div>
        )
      }

      default:
        return (
          <input
            {...common}
            type={item.type === 'datetime' ? 'datetime-local' : item.type || 'text'}
            step={item.step}
            maxLength={item.maxLength}
            placeholder={item.placeholder}
            value={String(value ?? '')}
            onChange={event => set(item.name, event.target.value)}
          />
        )
    }
  }

  return (
    <form
      className='flex flex-col gap-4'
      data-food-form={name}
      onSubmit={event => {
        event.preventDefault()
        if (confirm && !window.confirm(confirm)) return
        startTransition(async () => {
          const input: Record<string, unknown> = { ...state, ...values }

          // A datetime-local value is the person's local time: send it as an instant.
          for (const item of fields) {
            if (item.type === 'datetime' && typeof input[item.name] === 'string' && input[item.name])
              input[item.name] = new Date(input[item.name] as string).toISOString()
          }

          const result = await action(input)

          if (result?.error) {
            setError(result.error)
            toast('error', result.error)

            return
          }

          setError(null)
          toast('success', result?.message || 'Saved.')
          if (resetOnSuccess) setState(initial)
          if (result?.redirect) router.push(result.redirect)
          else router.refresh()
        })
      }}
    >
      <fieldset disabled={pending} className={'grid gap-4 ' + grid}>
        {fields.map(item =>
          item.type === 'checkbox' ? (
            <label
              key={item.name}
              className={'flex items-center gap-2 text-sm font-medium ' + (item.wide ? 'md:col-span-full' : '')}
            >
              <input
                type='checkbox'
                name={item.name}
                checked={Boolean(state[item.name])}
                onChange={event => set(item.name, event.target.checked)}
              />
              {item.label}
              {item.help ? <span className='text-textSecondary text-xs font-normal'>{item.help}</span> : null}
            </label>
          ) : (
            <label
              key={item.name}
              htmlFor={(name || 'f') + '-' + item.name}
              className={
                'flex flex-col gap-1 text-sm font-medium ' +
                (item.wide || item.type === 'textarea' || item.type === 'checkboxes' ? 'md:col-span-full' : '')
              }
            >
              {item.label}
              {control(item)}
              {item.help ? <span className='text-textSecondary text-xs font-normal'>{item.help}</span> : null}
            </label>
          )
        )}
      </fieldset>
      {error ? (
        <p className='text-error text-sm' role='alert' data-form-error>
          {error}
        </p>
      ) : null}
      <div>
        <Button type='submit' disabled={pending} variant={destructive ? 'destructive' : 'default'}>
          {pending ? 'Saving...' : submitLabel}
        </Button>
      </div>
    </form>
  )
}

export default FoodForm
