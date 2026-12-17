'use client'

import { useMemo, useState } from 'react'

import { Button } from '@repo/ui/components/ui/button'

import type { LabelField, LabelLayout } from '@/lib/forgeLabelRender'
import { builtInValues, labelValues, renderLabel } from '@/lib/forgeLabelRender'

import { field } from './PrintingBits'

/**
 * Port slice 32a: print a template from the browser. The label prints at its real size, one a page: choose the label
 * printer and its label stock in the print dialog, at 100% scale. Printing through printers and the Forge bridge comes
 * in 32b.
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

const LabelPrintSheet = ({ layout, widthIn, heightIn, dpi, fields }: { layout: LabelLayout; widthIn: number; heightIn: number; dpi: number; fields: LabelField[] }) => {
  const [entered, setEntered] = useState<Record<string, string>>({})
  const [copies, setCopies] = useState(1)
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
          if (!missing.length && printed.printable) printLabels(printed.svg, count, widthIn, heightIn)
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
        <label className='flex w-32 flex-col gap-1 text-sm font-medium'>
          Copies
          <input className={field} type='number' min={1} max={100} name='copies' value={copies} onChange={event => setCopies(Number(event.target.value))} />
        </label>
        {missing.length ? <p className='text-sm text-amber-700 dark:text-amber-300'>Fill in {missing.join(', ')}.</p> : null}
        <div>
          <Button type='submit' disabled={missing.length > 0 || !printed.printable} data-print-now>
            Print {count === 1 ? 'label' : count + ' labels'}
          </Button>
        </div>
        <p className='text-textSecondary text-xs'>
          In the print dialog, choose the label printer and {widthIn} × {heightIn} in labels, with margins off and scale at 100%.
        </p>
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
