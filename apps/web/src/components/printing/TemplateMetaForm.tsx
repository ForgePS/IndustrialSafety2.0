'use client'

import { useState, useTransition } from 'react'

import { useRouter } from 'next/navigation'
import { Button } from '@repo/ui/components/ui/button'
import { toast } from '@repo/ui/utils/toast'

import { createLabelTemplate, updateLabelTemplate } from '@/app/(back)/printing/actions'
import { codeFromName, TEMPLATE_CATEGORIES } from '@/lib/forgeLabelRules'

import { field } from './PrintingBits'

/** Port slice 32a: a template's name, code, category and description; new templates also pick their layout. */

type Values = { name: string; code: string; category: string; description: string; enabled: boolean; layout: 'ELEMENTS' | 'FIELDS' }

const TemplateMetaForm = ({ templateId, initial }: { templateId?: string; initial: Values }) => {
  const router = useRouter()
  const [pending, startTransition] = useTransition()
  const [values, setValues] = useState<Values>(initial)
  const [codeTouched, setCodeTouched] = useState(Boolean(templateId))
  const set = (change: Partial<Values>) => setValues(current => ({ ...current, ...change }))
  const categories = TEMPLATE_CATEGORIES.includes(values.category as any) ? TEMPLATE_CATEGORIES : [...TEMPLATE_CATEGORIES, values.category]

  return (
    <form
      className='flex max-w-2xl flex-col gap-4'
      data-label-template-form={templateId ? 'edit' : 'new'}
      onSubmit={event => {
        event.preventDefault()
        startTransition(async () => {
          const result = templateId ? await updateLabelTemplate(templateId, values) : await createLabelTemplate(values)

          if (result.error) return void toast('error', result.error)
          toast('success', result.message || 'Saved.')
          router.push('/printing/templates/' + (templateId || result.id) + (templateId ? '' : '/design'))
          router.refresh()
        })
      }}
    >
      <label className='flex flex-col gap-1 text-sm font-medium'>
        Name
        <input
          className={field}
          name='name'
          required
          maxLength={300}
          value={values.name}
          onChange={event => set({ name: event.target.value, ...(codeTouched ? {} : { code: codeFromName(event.target.value) }) })}
        />
      </label>
      <label className='flex flex-col gap-1 text-sm font-medium'>
        Code
        <input
          className={field + ' font-mono'}
          name='code'
          required
          maxLength={120}
          pattern='[A-Za-z0-9._\-]+'
          disabled={Boolean(templateId)}
          value={values.code}
          onChange={event => {
            setCodeTouched(true)
            set({ code: event.target.value })
          }}
        />
        <span className='text-textSecondary text-xs font-normal'>
          {templateId ? "A template's code doesn't change." : 'Letters, numbers, dots, dashes and underscores. Modules find templates by code.'}
        </span>
      </label>
      <label className='flex flex-col gap-1 text-sm font-medium'>
        Category
        <select className={field} name='category' value={values.category} onChange={event => set({ category: event.target.value })}>
          {categories.map(category => (
            <option key={category} value={category}>
              {category}
            </option>
          ))}
        </select>
      </label>
      <label className='flex flex-col gap-1 text-sm font-medium'>
        Description
        <textarea className={field} name='description' rows={2} maxLength={2000} value={values.description} onChange={event => set({ description: event.target.value })} />
      </label>
      {templateId ? (
        <label className='flex items-center gap-2 text-sm'>
          <input type='checkbox' name='enabled' checked={values.enabled} onChange={event => set({ enabled: event.target.checked })} />
          On (people can print with it)
        </label>
      ) : (
        <fieldset className='flex flex-col gap-2 text-sm'>
          <legend className='mb-1 font-medium'>Layout</legend>
          <label className='flex items-start gap-2'>
            <input type='radio' name='layout' value='ELEMENTS' checked={values.layout === 'ELEMENTS'} onChange={() => set({ layout: 'ELEMENTS' })} />
            <span>
              Elements <span className='text-textSecondary'>— place text, QR codes, barcodes, boxes and lines. Starts as a 4 × 2 in asset label.</span>
            </span>
          </label>
          <label className='flex items-start gap-2'>
            <input type='radio' name='layout' value='FIELDS' checked={values.layout === 'FIELDS'} onChange={() => set({ layout: 'FIELDS' })} />
            <span>
              Standard <span className='text-textSecondary'>— a title, details, a QR code and footer, centred and sized to fit. Starts at 4 × 4 in.</span>
            </span>
          </label>
        </fieldset>
      )}
      <div>
        <Button type='submit' disabled={pending} data-save-label-template>
          {pending ? 'Saving…' : templateId ? 'Save' : 'Create and design'}
        </Button>
      </div>
    </form>
  )
}

export default TemplateMetaForm
