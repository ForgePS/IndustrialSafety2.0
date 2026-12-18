'use client'

import { useState, useTransition } from 'react'

import { useRouter } from 'next/navigation'
import { Button } from '@repo/ui/components/ui/button'
import { toast } from '@repo/ui/utils/toast'

import { saveMediaProfile } from '@/app/(back)/printing/actions'
import { BLANK_MEDIA } from '@/lib/forgeLabelRules'

import { field } from './PrintingBits'

/** Port slice 32a: add or change a media profile (label stock). */

type Values = {
  name: string
  manufacturer: string
  printerModel: string
  partNumber: string
  widthIn: string
  heightIn: string
  printableWidthIn: string
  printableHeightIn: string
  orientation: string
  continuous: boolean
  dieCut: boolean
}


const MediaForm = ({ id, initial = BLANK_MEDIA, onDone }: { id?: string; initial?: Values; onDone?: () => void }) => {
  const router = useRouter()
  const [pending, startTransition] = useTransition()
  const [values, setValues] = useState<Values>(initial)
  const set = (change: Partial<Values>) => setValues(current => ({ ...current, ...change }))

  const input = (key: keyof Values, label: string, extra: React.InputHTMLAttributes<HTMLInputElement> = {}) => (
    <label className='flex flex-col gap-1 text-xs font-medium'>
      {label}
      <input className={field} name={key} value={values[key] as string} onChange={event => set({ [key]: event.target.value })} {...extra} />
    </label>
  )

  return (
    <form
      className='grid gap-3 rounded-md border p-3 sm:grid-cols-4'
      data-media-form={id || 'new'}
      onSubmit={event => {
        event.preventDefault()
        startTransition(async () => {
          const result = await saveMediaProfile(id || null, values)

          if (result.error) return void toast('error', result.error)
          toast('success', result.message || 'Saved.')
          if (!id) setValues(BLANK_MEDIA)
          onDone?.()
          router.refresh()
        })
      }}
    >
      <div className='sm:col-span-2'>{input('name', 'Name', { required: true, maxLength: 300 })}</div>
      {input('manufacturer', 'Manufacturer', { maxLength: 120 })}
      {input('printerModel', 'Printer model', { maxLength: 120 })}
      {input('partNumber', 'Part number', { maxLength: 120 })}
      {input('widthIn', 'Width (in)', { required: true, type: 'number', step: 0.001, min: 0.01, max: 24 })}
      {input('heightIn', 'Height (in)', { required: true, type: 'number', step: 0.001, min: 0.01, max: 24 })}
      <label className='flex flex-col gap-1 text-xs font-medium'>
        Orientation
        <select className={field} name='orientation' value={values.orientation} onChange={event => set({ orientation: event.target.value })}>
          <option value=''>—</option>
          <option value='landscape'>Landscape</option>
          <option value='portrait'>Portrait</option>
        </select>
      </label>
      {input('printableWidthIn', 'Printable width (in)', { type: 'number', step: 0.001, min: 0.01, max: 24 })}
      {input('printableHeightIn', 'Printable height (in)', { type: 'number', step: 0.001, min: 0.01, max: 24 })}
      <label className='flex items-center gap-2 text-sm'>
        <input type='checkbox' checked={values.continuous} onChange={event => set({ continuous: event.target.checked })} />
        Continuous
      </label>
      <label className='flex items-center gap-2 text-sm'>
        <input type='checkbox' checked={values.dieCut} onChange={event => set({ dieCut: event.target.checked })} />
        Die-cut
      </label>
      <div className='flex items-end gap-2 sm:col-span-4'>
        <Button type='submit' size='sm' disabled={pending} data-save-media>
          {pending ? 'Saving…' : id ? 'Save' : 'Add media profile'}
        </Button>
        {onDone ? (
          <Button type='button' size='sm' variant='outline' onClick={onDone}>
            Cancel
          </Button>
        ) : null}
      </div>
    </form>
  )
}

export default MediaForm
