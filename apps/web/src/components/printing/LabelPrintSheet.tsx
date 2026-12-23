'use client'

import { useMemo, useRef, useState, useTransition } from 'react'

import { useRouter } from 'next/navigation'
import { Button } from '@repo/ui/components/ui/button'
import { toast } from '@repo/ui/utils/toast'

import { printToPrinter } from '@/app/(back)/printing/printer-actions'

import type { LabelField, LabelLayout } from '@/lib/forgeLabelRender'
import { builtInValues, labelValues, renderLabel } from '@/lib/forgeLabelRender'
import type { Destinations } from '@/lib/forgePrintRouting'

import { printLabelSvgs } from './printLabelSvgs'
import { field } from './PrintingBits'
import { firstTarget, useDestination } from './useDestination'
import { useDirectPrint } from './useDirectPrint'

/**
 * Port slice 32a: print a template from the browser. The label prints at its real size, one a page: choose the label
 * printer and its label stock in the print dialog, at 100% scale. Slice 32b: or send it to a published printer, which
 * prints it through its Forge Printer Bridge.
 */

const pad = (n: number) => String(n).padStart(2, '0')

const today = () => {
  const now = new Date()

  return { date: `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`, time: `${pad(now.getHours())}:${pad(now.getMinutes())}` }
}

const LabelPrintSheet = ({
  layout,
  widthIn,
  heightIn,
  dpi,
  fields,
  templateId,
  version,
  places = null
}: {
  layout: LabelLayout
  widthIn: number
  heightIn: number
  dpi: number
  fields: LabelField[]
  templateId?: string
  version?: string | null
  places?: Destinations | null
}) => {
  const router = useRouter()
  const [pending, startTransition] = useTransition()
  const [entered, setEntered] = useState<Record<string, string>>({})
  const [copies, setCopies] = useState(1)
  const offered = places && (places.printers.length || places.hasRules) ? places : null
  const to = useDestination(offered, {}, offered ? firstTarget(offered, null) : undefined)
  const jobId = useRef<string | null>(null)

  const direct = useDirectPrint(() => {
    if (jobId.current) router.push('/printing/jobs/' + jobId.current)
  })

  const toPrinter = Boolean(templateId) && to.toPrinter
  const now = useMemo(today, [])
  const { values, missing } = useMemo(() => labelValues(fields, entered, builtInValues(now.date, now.time)), [fields, entered, now])
  const shown = useMemo(() => renderLabel(layout, { widthIn, heightIn, dpi }, values, { frame: true }), [layout, widthIn, heightIn, dpi, values])
  const printed = useMemo(() => renderLabel(layout, { widthIn, heightIn, dpi }, values), [layout, widthIn, heightIn, dpi, values])
  const count = Math.max(1, Math.min(100, Math.floor(copies) || 1))

  return (
    <div className='grid gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,auto)]' data-label-print>
      <form
        className='flex max-w-xl flex-col gap-3 print:hidden'
        onSubmit={async event => {
          event.preventDefault()
          if (missing.length || !printed.printable || !to.ready) return
          if (!toPrinter) return printLabelSvgs(Array.from({ length: count }, () => printed.svg), widthIn, heightIn)
          if (to.route?.direct && !(await direct.connect(to.route.savedId))) return
          startTransition(async () => {
            const result = await printToPrinter({ templateId, ...to.fields, values: entered, copies: count, version: version || undefined })

            if (result.error) {
              to.recheck()

              return void toast('error', result.error)
            }

            if (result.direct) {
              jobId.current = result.id || null

              return void direct.print(result.direct)
            }

            toast('success', result.message || 'Sent.')
            if (result.warning) toast('warning', result.warning)
            if (result.id) router.push('/printing/jobs/' + result.id)
          })
        }}
      >
        {fields.map(item => (
          <label key={item.key} className='flex flex-col gap-1 text-sm font-medium'>
            <span>
              {item.label || item.key}
              {item.required ? <span className='text-destructive'> *</span> : null}
            </span>
            <input
              className={field}
              name={'v.' + item.key}
              data-print-field={item.key}
              placeholder={item.defaultValue || ''}
              value={entered[item.key] || ''}
              onChange={event => setEntered(current => ({ ...current, [item.key]: event.target.value }))}
            />
          </label>
        ))}
        {templateId ? to.picker : null}
        <label className='flex w-32 flex-col gap-1 text-sm font-medium'>
          Copies
          <input className={field} type='number' min={1} max={100} name='copies' value={copies} onChange={event => setCopies(Number(event.target.value))} />
        </label>
        {missing.length ? <p className='text-sm text-amber-700 dark:text-amber-300'>Fill in {missing.join(', ')}.</p> : null}
        {direct.panel}
        <div>
          <Button type='submit' disabled={pending || direct.busy || direct.paused || missing.length > 0 || !printed.printable || !to.ready} data-print-now>
            {toPrinter ? 'Send ' + (count === 1 ? 'label' : count + ' labels') + ' to printer' : 'Print ' + (count === 1 ? 'label' : count + ' labels')}
          </Button>
        </div>
        {toPrinter ? null : (
          <p className='text-textSecondary text-xs'>
            In the print dialog, choose the label printer and {widthIn} × {heightIn} in labels, with margins off and scale at 100%.
          </p>
        )}
      </form>
      <div className='flex flex-col gap-2 print:hidden'>
        <div className='inline-block rounded border bg-white shadow-sm [&>svg]:h-auto [&>svg]:w-full' style={{ width: 480, maxWidth: '100%' }} data-label-preview dangerouslySetInnerHTML={{ __html: shown.svg }} />
        {shown.warnings.map(warning => (
          <p key={warning} className='text-sm text-amber-700 dark:text-amber-300'>
            {warning}
          </p>
        ))}
      </div>
    </div>
  )
}

export default LabelPrintSheet
