'use client'

import { useEffect, useMemo, useState, useTransition } from 'react'

import Link from 'next/link'
import { Button } from '@repo/ui/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@repo/ui/components/ui/dialog'
import { toast } from '@repo/ui/utils/toast'

import type { DialogOptions } from '@/app/(back)/printing/record-label-actions'
import { printDialogOptions, printRecordLabels } from '@/app/(back)/printing/record-label-actions'
import { builtInValues, labelValues, renderLabel } from '@/lib/forgeLabelRender'
import type { PrintItem } from '@/lib/forgeRecordLabels'
import { BUILTIN_STOCK, choosableKeys, fieldName, includedValues, PRINT_MODULES, recordLayout } from '@/lib/forgeRecordLabels'

import { printLabelSvgs } from './printLabelSvgs'
import { field } from './PrintingBits'

/**
 * Port slice 32c: the Print label button and dialog a module puts on its records (1.0's ForgePrintButton and
 * ForgePrintDialog). Choose a printer (or this computer's print dialog), the label (the standard label at a stock
 * size, or a published template), copies, which of the record's details go on it, and the QR and text size. Several
 * records print as a batch, from any label on, optionally stopping at the first failure.
 */

const BROWSER = 'browser'
const STANDARD = 'standard'
const LAST = { printer: 'forge.print.lastPrinterId', stock: 'forge.print.lastStockId', copies: 'forge.print.lastCopies' }

const remembered = (key: string) => {
  try {
    return window.localStorage.getItem(key)
  } catch {
    return null
  }
}

const remember = (key: string, value: string) => {
  try {
    window.localStorage.setItem(key, value)
  } catch {
    // Private windows may refuse; the dialog still works.
  }
}

const pad = (n: number) => String(n).padStart(2, '0')

const nowBuiltIns = () => {
  const now = new Date()

  return builtInValues(`${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`, `${pad(now.getHours())}:${pad(now.getMinutes())}`)
}

type Props = {
  module: string
  recordType: string
  items: PrintItem[]
  label?: string

  /** Details ticked when the dialog opens; the rest start unticked (as in 1.0). */
  defaultIncluded?: string[]

  /** A note under the content choices, e.g. why there's no QR code. */
  note?: string | null
  variant?: 'outline' | 'default'
}

const PrintLabelButton = ({ module, recordType, items, label, defaultIncluded = [], note = null, variant = 'outline' }: Props) => {
  const [open, setOpen] = useState(false)
  const [options, setOptions] = useState<DialogOptions | null>(null)
  const [pending, startTransition] = useTransition()
  const [target, setTarget] = useState(BROWSER)
  const [labelId, setLabelId] = useState(STANDARD)
  const [stockId, setStockId] = useState<string>(BUILTIN_STOCK[0].id)
  const [copies, setCopies] = useState(1)
  const [startAt, setStartAt] = useState(1)
  const [stopOnFail, setStopOnFail] = useState(false)
  const [included, setIncluded] = useState<string[]>(defaultIncluded)
  const [qrPct, setQrPct] = useState(100)
  const [textPct, setTextPct] = useState(100)
  const [done, setDone] = useState<{ jobId?: string; batchId?: string; failed?: string[] } | null>(null)
  const batch = items.length > 1

  // Every detail any record has, in first-seen order.
  const keys = useMemo(() => [...new Set(items.flatMap(item => choosableKeys(item.values)))], [items])

  useEffect(() => {
    if (!open || options) return
    let live = true

    printDialogOptions().then(result => {
      if (!live) return
      setOptions(result)
      if (!result.ok) return
      const last = remembered(LAST.printer)
      const printer = result.printers.find(p => p.id === last) || result.printers.find(p => p.isDefault) || result.printers[0]

      if (printer) setTarget(printer.id)
      const stockLast = remembered(LAST.stock)
      const loaded = printer?.mediaProfileId ? 'media:' + printer.mediaProfileId : null
      const known = (id: string | null) => Boolean(id && (BUILTIN_STOCK.some(s => s.id === id) || result.stock.some(s => 'media:' + s.id === id)))

      setStockId(known(stockLast) ? (stockLast as string) : known(loaded) ? (loaded as string) : BUILTIN_STOCK[0].id)
      const copiesLast = Number(remembered(LAST.copies))

      if (copiesLast >= 1 && copiesLast <= 100) setCopies(copiesLast)
    })

    return () => {
      live = false
    }
  }, [open, options])

  const ready = options?.ok ? options : null
  const template = ready && labelId !== STANDARD ? ready.templates.find(t => t.id === labelId) || null : null

  const stock = useMemo(() => {
    const media = ready?.stock.find(s => 'media:' + s.id === stockId)

    if (media) return { widthIn: media.widthIn, heightIn: media.heightIn }
    const builtin = BUILTIN_STOCK.find(s => s.id === stockId) || BUILTIN_STOCK[0]

    return { widthIn: builtin.widthIn, heightIn: builtin.heightIn }
  }, [ready, stockId])

  const size = template ? { widthIn: template.widthIn, heightIn: template.heightIn, dpi: template.dpi } : { ...stock, dpi: 300 }
  const run = items.slice(Math.min(Math.max(1, startAt), items.length) - 1)

  const svgFor = (item: PrintItem, frame = false) => {
    const values = includedValues(item.values, included, item.title)

    if (template) {
      const { values: filled } = labelValues(template.fields, values, nowBuiltIns())

      return renderLabel(template.layout, size, filled, { frame })
    }

    return renderLabel(recordLayout(values, { module: PRINT_MODULES[module] || module, qrScale: qrPct / 100, textScale: textPct / 100 }), size, {}, { frame })
  }

  const preview = useMemo(
    () => (run[0] ? svgFor(run[0], true) : null),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [run[0], included, template, stock, qrPct, textPct]
  )

  const missing = useMemo(() => {
    if (!template) return []
    const names = new Set<string>()

    for (const item of run) for (const name of labelValues(template.fields, includedValues(item.values, included, item.title), {}).missing) names.add(name)

    return [...names]
  }, [template, run, included])

  const total = run.length * copies
  const toPrinter = target !== BROWSER

  const submit = () => {
    if (!run.length || missing.length || !preview?.printable) return
    remember(LAST.stock, stockId)
    remember(LAST.copies, String(copies))

    if (!toPrinter) {
      printLabelSvgs(
        run.flatMap(item => Array.from({ length: copies }, () => svgFor(item).svg)),
        size.widthIn,
        size.heightIn
      )

      return
    }

    remember(LAST.printer, target)
    startTransition(async () => {
      const result = await printRecordLabels({
        module,
        recordType,
        printerId: target,
        templateId: template?.id || null,
        widthIn: stock.widthIn,
        heightIn: stock.heightIn,
        copies,
        startAt,
        stopOnFail,
        included,
        qrScale: qrPct / 100,
        textScale: textPct / 100,
        items: items.map(item => ({ recordId: item.recordId, title: item.title, values: item.values }))
      })

      if (result.error) return void toast('error', result.error)
      toast('success', result.message || 'Sent.')
      if (result.warning) toast('warning', result.warning)
      setDone({ jobId: result.jobId, batchId: result.batchId, failed: result.failed })
    })
  }

  return (
    <>
      <Button type='button' size='sm' variant={variant} onClick={() => setOpen(true)} data-print-label-open={module}>
        {label || (batch ? `Print ${items.length} labels` : 'Print label')}
      </Button>
      <Dialog
        open={open}
        onOpenChange={value => {
          if (pending) return
          setOpen(value)
          if (!value) setDone(null)
        }}
      >
        <DialogContent className='max-h-[92vh] overflow-y-auto sm:max-w-3xl' data-print-label-dialog>
          <DialogHeader>
            <DialogTitle>{batch ? `Print ${items.length} labels` : 'Print label'}</DialogTitle>
            <DialogDescription>{batch ? 'One label for each record, in list order.' : items[0]?.title}</DialogDescription>
          </DialogHeader>
          {!options ? (
            <p className='text-textSecondary text-sm'>Loading printers…</p>
          ) : !options.ok ? (
            <p className='text-sm'>{options.error}</p>
          ) : done ? (
            <div className='flex flex-col gap-3' data-print-label-done>
              <p className='text-sm'>{done.batchId ? 'The labels are on their way to the printer.' : 'The label is on its way to the printer.'}</p>
              {done.failed?.length ? (
                <ul className='text-destructive list-disc pl-5 text-sm'>
                  {done.failed.slice(0, 10).map(line => (
                    <li key={line}>{line}</li>
                  ))}
                </ul>
              ) : null}
              <div className='flex gap-2'>
                <Button asChild size='sm'>
                  <Link href={done.batchId ? '/printing/batches/' + done.batchId : '/printing/jobs/' + done.jobId} data-print-label-follow>
                    {done.batchId ? 'Follow the batch' : 'Follow the job'}
                  </Link>
                </Button>
                <Button type='button' size='sm' variant='outline' onClick={() => setDone(null)}>
                  Print again
                </Button>
              </div>
            </div>
          ) : (
            <form
              className='grid gap-5 md:grid-cols-[minmax(0,1fr)_minmax(0,auto)]'
              onSubmit={event => {
                event.preventDefault()
                submit()
              }}
            >
              <div className='flex flex-col gap-4'>
                <label className='flex flex-col gap-1 text-sm font-medium'>
                  Printer
                  <select className={field} value={target} onChange={event => setTarget(event.target.value)} data-print-label-printer>
                    {ready!.printers.map(printer => (
                      <option key={printer.id} value={printer.id}>
                        {printer.name}
                        {printer.isDefault ? ' (default)' : ''}
                      </option>
                    ))}
                    <option value={BROWSER}>This computer’s print dialog</option>
                  </select>
                  {toPrinter && ready!.printers.find(p => p.id === target)?.note ? (
                    <span className='text-xs font-normal text-amber-700 dark:text-amber-300'>{ready!.printers.find(p => p.id === target)?.note}</span>
                  ) : null}
                </label>
                <div className='grid gap-3 sm:grid-cols-2'>
                  <label className='flex flex-col gap-1 text-sm font-medium'>
                    Label
                    <select className={field} value={labelId} onChange={event => setLabelId(event.target.value)} data-print-label-template>
                      <option value={STANDARD}>Standard label</option>
                      {ready!.templates.map(item => (
                        <option key={item.id} value={item.id}>
                          {item.name} ({item.widthIn} × {item.heightIn} in)
                        </option>
                      ))}
                    </select>
                  </label>
                  {template ? null : (
                    <label className='flex flex-col gap-1 text-sm font-medium'>
                      Label stock
                      <select className={field} value={stockId} onChange={event => setStockId(event.target.value)} data-print-label-stock>
                        {ready!.stock.map(item => (
                          <option key={item.id} value={'media:' + item.id}>
                            {item.name} ({item.widthIn} × {item.heightIn} in)
                          </option>
                        ))}
                        {BUILTIN_STOCK.map(item => (
                          <option key={item.id} value={item.id}>
                            {item.name}
                          </option>
                        ))}
                      </select>
                    </label>
                  )}
                </div>
                <div className='flex flex-wrap items-end gap-3'>
                  <label className='flex w-28 flex-col gap-1 text-sm font-medium'>
                    {batch ? 'Copies each' : 'Copies'}
                    <input
                      className={field}
                      type='number'
                      min={1}
                      max={100}
                      value={copies}
                      onChange={event => setCopies(Math.max(1, Math.min(100, Math.floor(Number(event.target.value)) || 1)))}
                      data-print-label-copies
                    />
                  </label>
                  {batch ? (
                    <>
                      <label className='flex w-28 flex-col gap-1 text-sm font-medium'>
                        Start at label
                        <input
                          className={field}
                          type='number'
                          min={1}
                          max={items.length}
                          value={startAt}
                          onChange={event => setStartAt(Math.max(1, Math.min(items.length, Math.floor(Number(event.target.value)) || 1)))}
                          data-print-label-start
                        />
                      </label>
                      {toPrinter ? (
                        <label className='flex items-center gap-2 pb-2 text-sm'>
                          <input type='checkbox' checked={stopOnFail} onChange={event => setStopOnFail(event.target.checked)} data-print-label-stop />
                          Stop at the first failed label
                        </label>
                      ) : null}
                    </>
                  ) : null}
                </div>
                <p className='text-textSecondary text-xs'>
                  {batch ? `${run.length} labels × ${copies} = ${total} printed.` : `${total} printed.`}
                </p>
                <fieldset className='flex flex-col gap-2'>
                  <legend className='mb-1 text-sm font-medium'>On the label</legend>
                  {keys.length ? (
                    <div className='flex flex-wrap gap-x-4 gap-y-1'>
                      {keys.map(key => (
                        <label key={key} className='flex items-center gap-2 text-sm'>
                          <input
                            type='checkbox'
                            checked={included.includes(key)}
                            onChange={event => setIncluded(current => (event.target.checked ? [...current, key] : current.filter(item => item !== key)))}
                            data-print-label-field={key}
                          />
                          {fieldName(key)}
                        </label>
                      ))}
                    </div>
                  ) : null}
                  <p className='text-textSecondary text-xs'>The title{items.some(item => item.values.qr) ? ' and QR code are' : ' is'} always on the label.</p>
                  {note ? <p className='text-xs text-amber-700 dark:text-amber-300'>{note}</p> : null}
                </fieldset>
                {template ? null : (
                  <div className='grid gap-3 sm:grid-cols-2'>
                    <label className='flex flex-col gap-1 text-sm'>
                      QR size ({qrPct}%)
                      <input type='range' min={50} max={150} step={5} value={qrPct} onChange={event => setQrPct(Number(event.target.value))} data-print-label-qr-size />
                    </label>
                    <label className='flex flex-col gap-1 text-sm'>
                      Text size ({textPct}%)
                      <input type='range' min={50} max={150} step={5} value={textPct} onChange={event => setTextPct(Number(event.target.value))} />
                    </label>
                  </div>
                )}
                {missing.length ? <p className='text-sm text-amber-700 dark:text-amber-300'>This template needs {missing.join(', ')}, which these records don’t have.</p> : null}
                <div>
                  <Button type='submit' disabled={pending || !run.length || missing.length > 0 || !preview?.printable} data-print-label-submit>
                    {toPrinter ? (batch ? `Send ${run.length} labels` : 'Send to printer') : batch ? `Print ${run.length} labels` : 'Print'}
                  </Button>
                </div>
                {toPrinter ? null : (
                  <p className='text-textSecondary text-xs'>
                    In the print dialog, choose the label printer and {size.widthIn} × {size.heightIn} in labels, with margins off and scale at 100%.
                  </p>
                )}
              </div>
              <div className='flex flex-col gap-2'>
                <p className='text-textSecondary text-xs'>{batch ? `Preview of label ${Math.min(startAt, items.length)}` : 'Preview'}</p>
                {preview ? (
                  <div
                    className='rounded border bg-white shadow-sm [&>svg]:h-auto [&>svg]:w-full'
                    style={{ width: 280, maxWidth: '100%' }}
                    data-print-label-preview
                    dangerouslySetInnerHTML={{ __html: preview.svg }}
                  />
                ) : null}
                {preview?.warnings.map(warning => (
                  <p key={warning} className='text-xs text-amber-700 dark:text-amber-300'>
                    {warning}
                  </p>
                ))}
              </div>
            </form>
          )}
        </DialogContent>
      </Dialog>
    </>
  )
}

export default PrintLabelButton
