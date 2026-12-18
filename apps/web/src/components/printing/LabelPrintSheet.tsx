'use client'

import { useMemo, useState, useTransition } from 'react'

import { useRouter } from 'next/navigation'
import { Button } from '@repo/ui/components/ui/button'
import { toast } from '@repo/ui/utils/toast'

import { printToPrinter } from '@/app/(back)/printing/printer-actions'

import type { LabelField, LabelLayout } from '@/lib/forgeLabelRender'
import { builtInValues, labelValues, renderLabel } from '@/lib/forgeLabelRender'

import { field } from './PrintingBits'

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

/** Prints the labels from a hidden frame holding only them, one a page at the label's size. */
const printLabels = (svg: string, count: number, widthIn: number, heightIn: number) => {
  const frame = document.createElement('iframe')

  frame.setAttribute('aria-hidden', 'true')
  frame.style.cssText = 'position:fixed;right:0;bottom:0;width:0;height:0;border:0;visibility:hidden'
  document.body.appendChild(frame)
  const doc = frame.contentDocument!

  doc.open()
  doc.write(
    '<!doctype html><html><head><title>Labels</title><style>' +
      `@page{size:${widthIn}in ${heightIn}in;margin:0}html,body{margin:0;padding:0;background:#fff}` +
      `.label{width:${widthIn}in;height:${heightIn}in;overflow:hidden;break-after:page}.label:last-child{break-after:auto}` +
      `.label svg{display:block;width:${widthIn}in;height:${heightIn}in}` +
      '</style></head><body>' +
      Array.from({ length: count }, () => '<div class="label">' + svg + '</div>').join('') +
      '</body></html>'
  )
  doc.close()
  const win = frame.contentWindow!

  win.addEventListener('afterprint', () => setTimeout(() => frame.remove(), 0))
  setTimeout(() => {
    win.focus()
    win.print()

    // Browsers without afterprint in frames still clean up.
    setTimeout(() => frame.remove(), 60_000)
  }, 50)
}

export type PrinterChoice = { id: string; name: string; note: string | null; isDefault: boolean }

const BROWSER = 'browser'

const LabelPrintSheet = ({
  layout,
  widthIn,
  heightIn,
  dpi,
  fields,
  templateId,
  version,
  printers = []
}: {
  layout: LabelLayout
  widthIn: number
  heightIn: number
  dpi: number
  fields: LabelField[]
  templateId?: string
  version?: string | null
  printers?: PrinterChoice[]
}) => {
  const router = useRouter()
  const [pending, startTransition] = useTransition()
  const [entered, setEntered] = useState<Record<string, string>>({})
  const [copies, setCopies] = useState(1)
  const [target, setTarget] = useState((printers.find(printer => printer.isDefault) || printers[0])?.id || BROWSER)
  const chosen = printers.find(printer => printer.id === target)
  const now = useMemo(today, [])
  const { values, missing } = useMemo(() => labelValues(fields, entered, builtInValues(now.date, now.time)), [fields, entered, now])
  const shown = useMemo(() => renderLabel(layout, { widthIn, heightIn, dpi }, values, { frame: true }), [layout, widthIn, heightIn, dpi, values])
  const printed = useMemo(() => renderLabel(layout, { widthIn, heightIn, dpi }, values), [layout, widthIn, heightIn, dpi, values])
  const count = Math.max(1, Math.min(100, Math.floor(copies) || 1))

  return (
    <div className='grid gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,auto)]' data-label-print>
      <form
        className='flex max-w-xl flex-col gap-3 print:hidden'
        onSubmit={event => {
          event.preventDefault()
          if (missing.length || !printed.printable) return
          if (!chosen || !templateId) return printLabels(printed.svg, count, widthIn, heightIn)
          startTransition(async () => {
            const result = await printToPrinter({ templateId, printerId: chosen.id, values: entered, copies: count, version: version || undefined })

            if (result.error) return void toast('error', result.error)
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
        {printers.length ? (
          <label className='flex flex-col gap-1 text-sm font-medium'>
            Printer
            <select className={field} value={target} onChange={event => setTarget(event.target.value)} data-print-target>
              {printers.map(printer => (
                <option key={printer.id} value={printer.id}>
                  {printer.name}
                  {printer.isDefault ? ' (default)' : ''}
                </option>
              ))}
              <option value={BROWSER}>This computer’s print dialog</option>
            </select>
            {chosen?.note ? <span className='text-xs font-normal text-amber-700 dark:text-amber-300'>{chosen.note}</span> : null}
          </label>
        ) : null}
        <label className='flex w-32 flex-col gap-1 text-sm font-medium'>
          Copies
          <input className={field} type='number' min={1} max={100} name='copies' value={copies} onChange={event => setCopies(Number(event.target.value))} />
        </label>
        {missing.length ? <p className='text-sm text-amber-700 dark:text-amber-300'>Fill in {missing.join(', ')}.</p> : null}
        <div>
          <Button type='submit' disabled={pending || missing.length > 0 || !printed.printable} data-print-now>
            {chosen ? 'Send ' + (count === 1 ? 'label' : count + ' labels') + ' to printer' : 'Print ' + (count === 1 ? 'label' : count + ' labels')}
          </Button>
        </div>
        {chosen ? null : (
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
