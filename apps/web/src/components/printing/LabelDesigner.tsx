'use client'

import { useMemo, useRef, useState, useTransition } from 'react'

import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { Button } from '@repo/ui/components/ui/button'
import { toast } from '@repo/ui/utils/toast'

import { publishLabelDraft, saveLabelDraft } from '@/app/(back)/printing/actions'
import type { LabelElement, LabelElementType, LabelField, LabelLayout } from '@/lib/forgeLabelRender'
import { layoutProblems, normalizeElement, placeholderKeys, renderLabel, sampleValues } from '@/lib/forgeLabelRender'
import { DPI_CHOICES } from '@/lib/forgeLabelRules'

import { field } from './PrintingBits'

/**
 * Port slice 32a: the label designer (1.0's template editor). Elements are placed in inches on the label; drag them on
 * the preview or type their position. The preview is the same SVG that prints.
 */

type Media = { id: string; name: string; width_in: number; height_in: number }

type Draft = { widthIn: number; heightIn: number; dpi: number; layout: LabelLayout; fields: LabelField[] }

const ELEMENT_NAMES: Record<LabelElementType, string> = {
  text: 'Text',
  dynamicText: 'Field text',
  qr: 'QR code',
  barcode: 'Barcode',
  rectangle: 'Box',
  line: 'Line'
}

const PREVIEW_PX = 560
const SNAP = 0.05

const snap = (inches: number) => Math.round(inches / SNAP) * SNAP

const round3 = (n: number) => Math.round(n * 1000) / 1000

const pct = (inches: number, of: number) => (inches / Math.max(of || 1, 0.01)) * 100 + '%'

const newId = (elements: LabelElement[], type: string) => {
  let n = elements.length + 1

  while (elements.some(element => element.id === type + '-' + n)) n += 1

  return type + '-' + n
}

const defaultsFor = (type: LabelElementType, draft: Draft, id: string): LabelElement => {
  const w = Math.min(2, draft.widthIn - 0.2)
  const base = { id, type, x: 0.1, y: 0.1 }

  if (type === 'qr') return normalizeElement({ ...base, width: 1, height: 1, content: '{{qr}}' }, 0)
  if (type === 'barcode') return normalizeElement({ ...base, width: w, height: 0.5, content: '{{asset}}' }, 0)
  if (type === 'rectangle') return normalizeElement({ ...base, width: w, height: 0.5, strokeWidthPt: 1 }, 0)
  if (type === 'line') return normalizeElement({ ...base, width: w, height: 0.02, strokeWidthPt: 1 }, 0)
  if (type === 'dynamicText') return normalizeElement({ ...base, width: w, height: 0.3, fieldKey: 'title', content: '{{title}}', fontSizePt: 12 }, 0)

  return normalizeElement({ ...base, width: w, height: 0.3, content: 'Text', fontSizePt: 12 }, 0)
}

const NumberInput = ({ label, value, onChange, step = 0.05, min = 0, name }: { label: string; value: number; onChange: (n: number) => void; step?: number; min?: number; name: string }) => (
  <label className='flex flex-col gap-1 text-xs font-medium'>
    {label}
    <input
      className={field}
      type='number'
      name={name}
      step={step}
      min={min}
      value={Number.isFinite(value) ? value : ''}
      onChange={event => onChange(Number(event.target.value))}
    />
  </label>
)

const LabelDesigner = ({ templateId, templateName, version, initial, media }: { templateId: string; templateName: string; version: number; initial: Draft; media: Media[] }) => {
  const router = useRouter()
  const [pending, startTransition] = useTransition()
  const [draft, setDraft] = useState<Draft>(initial)
  const [selected, setSelected] = useState<string | null>(initial.layout.elements?.[0]?.id ?? null)
  const [dirty, setDirty] = useState(false)
  const overlay = useRef<HTMLDivElement>(null)
  const drag = useRef<{ id: string; startX: number; startY: number; x: number; y: number } | null>(null)

  const update = (change: Partial<Draft>) => {
    setDraft(current => ({ ...current, ...change }))
    setDirty(true)
  }

  const setLayout = (change: Partial<LabelLayout>) => update({ layout: { ...draft.layout, ...change } })
  const elements = draft.layout.elements || []
  const setElements = (next: LabelElement[]) => setLayout({ elements: next })
  const setElement = (id: string, change: Partial<LabelElement>) => setElements(elements.map(element => (element.id === id ? { ...element, ...change } : element)))
  const current = elements.find(element => element.id === selected) || null

  const rendered = useMemo(
    () => renderLabel(draft.layout, { widthIn: draft.widthIn || 1, heightIn: draft.heightIn || 1, dpi: draft.dpi }, sampleValues(draft.fields), { frame: true }),
    [draft]
  )

  const problems = layoutProblems(draft.layout, draft.fields, draft)

  const usedKeys = placeholderKeys(
    JSON.stringify(draft.layout.kind === 'ELEMENTS' ? elements.map(element => element.content || '') : [draft.layout.brand, draft.layout.title, draft.layout.subtitle, draft.layout.lines, draft.layout.qrPayload, draft.layout.caption, draft.layout.footerLines, draft.layout.kind === 'HTML' ? draft.layout.html : ''])
  ).concat(elements.filter(element => element.type === 'dynamicText' && element.fieldKey).map(element => element.fieldKey as string))

  const missingFields = [...new Set(usedKeys)].filter(key => !key.includes('.current') && !draft.fields.some(item => item.key === key))

  const save = (then?: () => Promise<void>) =>
    startTransition(async () => {
      const result = await saveLabelDraft(templateId, { widthIn: draft.widthIn, heightIn: draft.heightIn, dpi: draft.dpi, layout: draft.layout, fields: draft.fields })

      if (result.error) return void toast('error', result.error)
      setDirty(false)
      if (then) return then()
      toast('success', result.message || 'Saved.')
      router.refresh()
    })

  const onPointerDown = (event: React.PointerEvent, element: LabelElement) => {
    event.preventDefault()
    setSelected(element.id)
    drag.current = { id: element.id, startX: event.clientX, startY: event.clientY, x: element.x, y: element.y }
    ;(event.target as HTMLElement).setPointerCapture(event.pointerId)
  }

  const onPointerMove = (event: React.PointerEvent) => {
    const active = drag.current

    if (!active) return

    // Pixels per inch as the preview is drawn now (it narrows with the window).
    const scale = (overlay.current?.clientWidth || PREVIEW_PX) / Math.max(draft.widthIn || 1, 0.1)
    const x = snap(Math.max(0, Math.min(draft.widthIn - SNAP, active.x + (event.clientX - active.startX) / scale)))
    const y = snap(Math.max(0, Math.min(draft.heightIn - SNAP, active.y + (event.clientY - active.startY) / scale)))

    setElement(active.id, { x: round3(x), y: round3(y) })
  }

  return (
    <div className='flex flex-col gap-6' data-label-designer>
      <div className='flex flex-wrap items-center justify-between gap-3'>
        <p className='text-textSecondary text-sm'>
          Draft version {version} of {templateName}. {dirty ? <span className='font-medium text-amber-700 dark:text-amber-300'>Unsaved changes.</span> : 'Saved.'}
        </p>
        <div className='flex flex-wrap gap-2'>
          <Button type='button' variant='outline' size='sm' asChild>
            <Link href={'/printing/templates/' + templateId}>Back to template</Link>
          </Button>
          <Button type='button' size='sm' disabled={pending || problems.length > 0} onClick={() => save()} data-save-draft>
            {pending ? 'Saving…' : 'Save draft'}
          </Button>
          <Button
            type='button'
            size='sm'
            variant='outline'
            disabled={pending || problems.length > 0}
            data-save-publish
            onClick={() => {
              if (!window.confirm('Save and publish this draft? New labels print with it, and the version published now is archived.')) return
              save(async () => {
                const result = await publishLabelDraft(templateId)

                if (result.error) return void toast('error', result.error)
                toast('success', result.message || 'Published.')
                router.push('/printing/templates/' + templateId)
                router.refresh()
              })
            }}
          >
            Save and publish
          </Button>
        </div>
      </div>

      <section className='flex flex-wrap items-end gap-3'>
        <label className='flex flex-col gap-1 text-xs font-medium'>
          Media
          <select
            className={field}
            value=''
            data-pick-media
            onChange={event => {
              const picked = media.find(item => item.id === event.target.value)

              if (picked) update({ widthIn: picked.width_in, heightIn: picked.height_in })
            }}
          >
            <option value=''>Size from a media profile…</option>
            {media.map(item => (
              <option key={item.id} value={item.id}>
                {item.name} ({item.width_in} × {item.height_in} in)
              </option>
            ))}
          </select>
        </label>
        <div className='w-24'>
          <NumberInput label='Width (in)' name='widthIn' value={draft.widthIn} step={0.125} min={0.25} onChange={widthIn => update({ widthIn })} />
        </div>
        <div className='w-24'>
          <NumberInput label='Height (in)' name='heightIn' value={draft.heightIn} step={0.125} min={0.25} onChange={heightIn => update({ heightIn })} />
        </div>
        <label className='flex flex-col gap-1 text-xs font-medium'>
          DPI
          <select className={field} name='dpi' value={draft.dpi} onChange={event => update({ dpi: Number(event.target.value) })}>
            {DPI_CHOICES.map(dpi => (
              <option key={dpi} value={dpi}>
                {dpi}
              </option>
            ))}
          </select>
        </label>
      </section>

      {problems.length || missingFields.length || rendered.warnings.length ? (
        <ul className='flex flex-col gap-1 rounded-md border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900 dark:bg-amber-900/30 dark:text-amber-100' data-designer-problems>
          {problems.map(problem => (
            <li key={problem}>{problem}</li>
          ))}
          {missingFields.map(key => (
            <li key={key}>
              The label uses {'{{' + key + '}}'}, which isn&apos;t one of the fields below, so it prints empty.{' '}
              <button type='button' className='underline' onClick={() => update({ fields: [...draft.fields, { key, type: 'string', label: key, required: false, defaultValue: null }] })}>
                Add the field
              </button>
            </li>
          ))}
          {rendered.warnings.map(warning => (
            <li key={warning}>{warning}</li>
          ))}
        </ul>
      ) : null}

      <div className='grid gap-6 xl:grid-cols-[minmax(0,auto)_minmax(320px,1fr)]'>
        <section className='flex flex-col gap-2'>
          <h2 className='text-lg font-semibold'>Preview</h2>
          <div className='relative bg-white shadow-sm' style={{ width: PREVIEW_PX, maxWidth: '100%' }}>
            <div className='[&>svg]:h-auto [&>svg]:w-full' data-label-preview dangerouslySetInnerHTML={{ __html: rendered.svg }} />
            {draft.layout.kind === 'ELEMENTS' ? (
              <div ref={overlay} className='absolute inset-0' onPointerMove={onPointerMove} onPointerUp={() => (drag.current = null)}>
                {elements.map(element => (
                  <div
                    key={element.id}
                    role='button'
                    tabIndex={0}
                    aria-label={ELEMENT_NAMES[element.type] + ' ' + element.id}
                    data-element-box={element.id}
                    onPointerDown={event => onPointerDown(event, element)}
                    onKeyDown={event => {
                      const step = event.shiftKey ? 0.25 : SNAP
                      const moves: Record<string, [number, number]> = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] }
                      const move = moves[event.key]

                      if (!move) return
                      event.preventDefault()
                      setSelected(element.id)
                      setElement(element.id, { x: round3(Math.max(0, element.x + move[0])), y: round3(Math.max(0, element.y + move[1])) })
                    }}
                    className={
                      'absolute cursor-move touch-none border ' +
                      (element.id === selected ? 'border-primary bg-primary/10 border-2' : 'border-dashed border-sky-400/60 hover:bg-sky-100/30')
                    }
                    style={{
                      left: pct(element.x, draft.widthIn),
                      top: pct(element.y, draft.heightIn),
                      width: pct(element.width, draft.widthIn),
                      height: `max(4px, ${pct(element.height, draft.heightIn)})`
                    }}
                  />
                ))}
              </div>
            ) : null}
          </div>
          <p className='text-textSecondary text-xs'>
            {draft.layout.kind === 'ELEMENTS' ? 'Drag elements to move them, or select one and use the arrow keys (Shift for bigger steps). ' : ''}
            The preview shows each field&apos;s default, or its name in brackets.
          </p>
        </section>

        <div className='flex flex-col gap-6'>
          {draft.layout.kind === 'ELEMENTS' ? (
            <section className='flex flex-col gap-3' data-element-editor>
              <h2 className='text-lg font-semibold'>Elements</h2>
              <div className='flex flex-wrap gap-1'>
                {(Object.keys(ELEMENT_NAMES) as LabelElementType[]).map(type => (
                  <Button
                    key={type}
                    type='button'
                    size='sm'
                    variant='outline'
                    data-add-element={type}
                    onClick={() => {
                      const element = defaultsFor(type, draft, newId(elements, type))

                      setElements([...elements, element])
                      setSelected(element.id)
                    }}
                  >
                    + {ELEMENT_NAMES[type]}
                  </Button>
                ))}
              </div>
              <ol className='flex flex-col gap-1 text-sm'>
                {elements.map((element, index) => (
                  <li key={element.id} className={'flex items-center justify-between gap-2 rounded border px-2 py-1 ' + (element.id === selected ? 'border-primary bg-primary/5' : '')}>
                    <button type='button' className='flex-1 truncate text-left' onClick={() => setSelected(element.id)} data-select-element={element.id}>
                      <span className='font-medium'>{ELEMENT_NAMES[element.type]}</span>{' '}
                      <span className='text-textSecondary'>{element.type === 'dynamicText' ? element.fieldKey : element.content || ''}</span>
                    </button>
                    <span className='flex gap-1'>
                      <button type='button' aria-label='Move back' className='px-1' disabled={index === 0} onClick={() => setElements(elements.map((item, i, all) => (i === index - 1 ? all[index] : i === index ? all[index - 1] : item)))}>
                        ↑
                      </button>
                      <button
                        type='button'
                        aria-label='Move forward'
                        className='px-1'
                        disabled={index === elements.length - 1}
                        onClick={() => setElements(elements.map((item, i, all) => (i === index + 1 ? all[index] : i === index ? all[index + 1] : item)))}
                      >
                        ↓
                      </button>
                      <button type='button' aria-label={'Remove ' + element.id} className='text-destructive px-1' data-remove-element={element.id} onClick={() => setElements(elements.filter(item => item.id !== element.id))}>
                        ✕
                      </button>
                    </span>
                  </li>
                ))}
              </ol>
              {current ? (
                <div className='flex flex-col gap-3 rounded-md border p-3' data-selected-element={current.id}>
                  <h3 className='font-medium'>
                    {ELEMENT_NAMES[current.type]} <span className='text-textSecondary font-mono text-xs'>{current.id}</span>
                  </h3>
                  <div className='grid grid-cols-4 gap-2'>
                    <NumberInput label='Left (in)' name='x' value={current.x} onChange={x => setElement(current.id, { x })} />
                    <NumberInput label='Top (in)' name='y' value={current.y} onChange={y => setElement(current.id, { y })} />
                    <NumberInput label='Width (in)' name='width' value={current.width} min={0.01} onChange={width => setElement(current.id, { width })} />
                    <NumberInput label='Height (in)' name='height' value={current.height} min={0.01} onChange={height => setElement(current.id, { height })} />
                  </div>
                  {current.type === 'dynamicText' ? (
                    <label className='flex flex-col gap-1 text-xs font-medium'>
                      Field
                      <select className={field} name='fieldKey' value={current.fieldKey || ''} onChange={event => setElement(current.id, { fieldKey: event.target.value, content: '{{' + event.target.value + '}}' })}>
                        <option value=''>Choose a field…</option>
                        {draft.fields.map(item => (
                          <option key={item.key} value={item.key}>
                            {item.label || item.key}
                          </option>
                        ))}
                      </select>
                    </label>
                  ) : null}
                  {current.type === 'text' || current.type === 'qr' || current.type === 'barcode' ? (
                    <label className='flex flex-col gap-1 text-xs font-medium'>
                      {current.type === 'text' ? 'Text' : current.type === 'qr' ? 'QR code holds' : 'Barcode holds'}
                      <textarea className={field} name='content' rows={current.type === 'text' ? 2 : 1} value={current.content || ''} onChange={event => setElement(current.id, { content: event.target.value })} />
                      <span className='text-textSecondary font-normal'>Use {'{{field}}'} for a field&apos;s value, or {'{{date.current}}'} for the day it prints.</span>
                    </label>
                  ) : null}
                  {current.type === 'text' || current.type === 'dynamicText' ? (
                    <div className='grid grid-cols-3 gap-2'>
                      <NumberInput label='Size (pt)' name='fontSizePt' value={current.fontSizePt ?? 12} step={1} min={4} onChange={fontSizePt => setElement(current.id, { fontSizePt })} />
                      <label className='flex flex-col gap-1 text-xs font-medium'>
                        Weight
                        <select className={field} value={current.fontWeight} onChange={event => setElement(current.id, { fontWeight: event.target.value as 'normal' | 'bold' })}>
                          <option value='normal'>Normal</option>
                          <option value='bold'>Bold</option>
                        </select>
                      </label>
                      <label className='flex flex-col gap-1 text-xs font-medium'>
                        Align
                        <select className={field} value={current.align} onChange={event => setElement(current.id, { align: event.target.value as LabelElement['align'] })}>
                          <option value='left'>Left</option>
                          <option value='center'>Centre</option>
                          <option value='right'>Right</option>
                        </select>
                      </label>
                    </div>
                  ) : null}
                  {current.type === 'barcode' ? (
                    <label className='flex items-center gap-2 text-sm'>
                      <input type='checkbox' checked={current.showHumanReadable} onChange={event => setElement(current.id, { showHumanReadable: event.target.checked })} />
                      Print the text under the barcode
                    </label>
                  ) : null}
                  {current.type === 'rectangle' || current.type === 'line' ? (
                    <div className='grid grid-cols-3 items-end gap-2'>
                      <NumberInput label='Stroke (pt)' name='strokeWidthPt' value={current.strokeWidthPt} step={0.5} min={0} onChange={strokeWidthPt => setElement(current.id, { strokeWidthPt })} />
                      {current.type === 'rectangle' ? (
                        <label className='col-span-2 flex items-center gap-2 text-sm'>
                          <input type='checkbox' checked={current.fill} onChange={event => setElement(current.id, { fill: event.target.checked })} />
                          Filled
                        </label>
                      ) : null}
                    </div>
                  ) : null}
                </div>
              ) : null}
            </section>
          ) : draft.layout.kind === 'FIELDS' ? (
            <section className='flex flex-col gap-3' data-standard-editor>
              <h2 className='text-lg font-semibold'>Standard layout</h2>
              {(
                [
                  ['brand', 'Brand line'],
                  ['title', 'Title'],
                  ['subtitle', 'Subtitle'],
                  ['qrPayload', 'QR code holds'],
                  ['caption', 'Caption under the QR code']
                ] as const
              ).map(([key, label]) => (
                <label key={key} className='flex flex-col gap-1 text-xs font-medium'>
                  {label}
                  <input className={field} name={key} value={(draft.layout[key] as string) || ''} onChange={event => setLayout({ [key]: event.target.value })} />
                </label>
              ))}
              {(
                [
                  ['lines', 'Detail lines (one a line, up to 4)'],
                  ['footerLines', 'Footer lines']
                ] as const
              ).map(([key, label]) => (
                <label key={key} className='flex flex-col gap-1 text-xs font-medium'>
                  {label}
                  <textarea className={field} name={key} rows={3} value={(draft.layout[key] || []).join('\n')} onChange={event => setLayout({ [key]: event.target.value.split('\n') })} />
                </label>
              ))}
              <p className='text-textSecondary text-xs'>Use {'{{field}}'} for a field&apos;s value. Text shrinks, then detail lines drop, until the label fits.</p>
            </section>
          ) : (
            <section className='flex flex-col gap-3' data-html-editor>
              <h2 className='text-lg font-semibold'>HTML layout</h2>
              {draft.layout.kind === 'HTML' ? (
                <>
                  <label className='flex flex-col gap-1 text-xs font-medium'>
                    HTML
                    <textarea className={field + ' font-mono'} name='html' rows={12} maxLength={200000} value={draft.layout.html || ''} onChange={event => setLayout({ html: event.target.value })} />
                  </label>
                  <p className='text-textSecondary text-xs'>
                    The first line is the label&apos;s title and the next lines its details; colors, sizes and pictures don&apos;t print, as in 1.0. For control over where things go, make an elements template instead.
                  </p>
                </>
              ) : (
                <p className='text-sm'>This layout came from 1.0 and can&apos;t be edited here.</p>
              )}
            </section>
          )}

          <section className='flex flex-col gap-3' data-field-editor>
            <h2 className='text-lg font-semibold'>Fields</h2>
            <p className='text-textSecondary text-xs'>What people fill in when they print, or what a module fills in from the record.</p>
            {draft.fields.map((item, index) => {
              const setField = (change: Partial<LabelField>) => update({ fields: draft.fields.map((other, i) => (i === index ? { ...other, ...change } : other)) })

              return (
                <div key={index} className='grid grid-cols-[1fr_1fr_1fr_auto_auto] items-end gap-2' data-field-row={item.key}>
                  <label className='flex flex-col gap-1 text-xs font-medium'>
                    Key
                    <input className={field + ' font-mono'} value={item.key} pattern='[a-zA-Z0-9_.\-]+' onChange={event => setField({ key: event.target.value.replace(/[^a-zA-Z0-9_.-]/g, '') })} />
                  </label>
                  <label className='flex flex-col gap-1 text-xs font-medium'>
                    Label
                    <input className={field} value={item.label || ''} onChange={event => setField({ label: event.target.value })} />
                  </label>
                  <label className='flex flex-col gap-1 text-xs font-medium'>
                    Default
                    <input className={field} value={item.defaultValue || ''} onChange={event => setField({ defaultValue: event.target.value || null })} />
                  </label>
                  <label className='flex items-center gap-1 pb-2 text-xs'>
                    <input type='checkbox' checked={item.required} onChange={event => setField({ required: event.target.checked })} />
                    Required
                  </label>
                  <button type='button' className='text-destructive pb-2' aria-label={'Remove field ' + item.key} onClick={() => update({ fields: draft.fields.filter((_, i) => i !== index) })}>
                    ✕
                  </button>
                </div>
              )
            })}
            <div>
              <Button
                type='button'
                size='sm'
                variant='outline'
                data-add-field
                onClick={() => {
                  let n = draft.fields.length + 1

                  while (draft.fields.some(item => item.key === 'field' + n)) n += 1
                  update({ fields: [...draft.fields, { key: 'field' + n, type: 'string', label: 'Field ' + n, required: false, defaultValue: null }] })
                }}
              >
                + Field
              </Button>
            </div>
          </section>
        </div>
      </div>
    </div>
  )
}

export default LabelDesigner
