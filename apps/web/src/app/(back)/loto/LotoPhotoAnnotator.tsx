'use client'

import { useRef, useState, useTransition } from 'react'

import { useRouter } from 'next/navigation'
import { Button } from '@repo/ui/components/ui/button'
import { Input } from '@repo/ui/components/ui/input'
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@repo/ui/components/ui/dialog'
import { cn } from '@repo/ui/lib/utils'
import { toast } from '@repo/ui/utils/toast'
import { TbArrowUpRight, TbLetterT } from 'react-icons/tb'

import LotoAnnotatedImage from '@/components/loto/LotoAnnotatedImage'
import {
  LOTO_LABEL_MAX_LENGTH,
  LOTO_LABEL_SIZES,
  LOTO_MAX_ARROWS,
  LOTO_MAX_LABELS,
  lotoLabelBox,
  normalizeLotoArrows,
  normalizeLotoLabels,
  type LotoArrow,
  type LotoLabel
} from '@/lib/forgeLotoRules'
import { updateLotoPhoto } from './content-actions'

const inside = (value: number) => Math.min(1, Math.max(0, value))

/** A label as the photo draws it: spaces tidied, and a stand-in until it has text. */
const asDrawn = (label: LotoLabel): LotoLabel => normalizeLotoLabels([label])[0] || { ...label, text: 'Text' }

const NUDGE: Record<string, [number, number]> = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }

const count = (amount: number, word: string) => `${amount} ${word}${amount === 1 ? '' : 's'}`

/**
 * Marks up a photo. Arrow: drag to draw one (the tip is where you let go), tap one to select it.
 * Text: tap to place a label and type it, drag a label to move it. By keyboard: Add label, then the label's own button
 * selects it and the arrow keys move it.
 */
const LotoPhotoAnnotator = ({
  open,
  onOpenChange,
  procedureId,
  photo
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  procedureId: string
  photo: { id: string; url: string; file_name: string; annotations: unknown }
}) => {
  const router = useRouter()
  const [pending, startTransition] = useTransition()
  const [arrows, setArrows] = useState<LotoArrow[]>(() => normalizeLotoArrows(photo.annotations))
  const [labels, setLabels] = useState<LotoLabel[]>(() => normalizeLotoLabels(photo.annotations))
  const [tool, setTool] = useState<'arrow' | 'text'>('arrow')
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [draft, setDraft] = useState<LotoArrow | null>(null)
  const [moving, setMoving] = useState<{ id: string; x: number; y: number; fromX: number; fromY: number; width: number; height: number } | null>(null)
  const surface = useRef<HTMLDivElement>(null)
  const selectedLabel = labels.find(label => label.id === selectedId) || null

  const point = (event: React.PointerEvent) => {
    const rect = surface.current?.getBoundingClientRect()

    if (!rect || !rect.width || !rect.height) return null

    return {
      x: Math.min(1, Math.max(0, (event.clientX - rect.left) / rect.width)),
      y: Math.min(1, Math.max(0, (event.clientY - rect.top) / rect.height))
    }
  }

  // Selecting: the nearest arrow within ~4% of the image to the tap.
  const nearest = (x: number, y: number) => {
    let best: { id: string; distance: number } | null = null

    for (const arrow of arrows) {
      const dx = arrow.x2 - arrow.x1
      const dy = arrow.y2 - arrow.y1
      const lengthSq = dx * dx + dy * dy || 1
      const t = Math.min(1, Math.max(0, ((x - arrow.x1) * dx + (y - arrow.y1) * dy) / lengthSq))
      const distance = Math.hypot(x - (arrow.x1 + t * dx), y - (arrow.y1 + t * dy))

      if (distance < 0.04 && (!best || distance < best.distance)) best = { id: arrow.id, distance }
    }

    return best?.id || null
  }

  // Where a label is drawn. At an edge that is further in than its stored place.
  const drawnCentre = (label: LotoLabel) => {
    const rect = surface.current?.getBoundingClientRect()

    if (!rect?.width || !rect.height) return { x: label.x, y: label.y }

    const box = lotoLabelBox(asDrawn(label), rect.width, rect.height)

    return { x: inside((box.left + box.width / 2) / rect.width), y: inside((box.top + box.height / 2) / rect.height) }
  }

  // The topmost label under the tap.
  const labelAt = (x: number, y: number) => {
    const rect = surface.current?.getBoundingClientRect()

    if (!rect) return null

    return (
      [...labels].reverse().find(label => {
        const box = lotoLabelBox(asDrawn(label), rect.width, rect.height)
        const px = x * rect.width
        const py = y * rect.height

        return px >= box.left && px <= box.left + box.width && py >= box.top && py <= box.top + box.height
      }) || null
    )
  }

  // Selecting something else drops a label left without text.
  const select = (id: string | null) => {
    setSelectedId(id)
    setLabels(current => current.filter(label => label.id === id || label.text.trim()))
  }

  const changeLabel = (patch: Partial<LotoLabel>) => setLabels(current => current.map(label => (label.id === selectedId ? { ...label, ...patch } : label)))

  const addLabel = (p: { x: number; y: number }) => {
    // Still no text in the label just placed: move it here instead of adding another.
    if (selectedLabel && !selectedLabel.text.trim()) return void changeLabel(p)

    if (labels.length >= LOTO_MAX_LABELS) return void toast('error', `A photo can hold ${LOTO_MAX_LABELS} text labels.`)

    const id = 't' + Date.now()

    setLabels(current => [...current, { id, text: '', ...p, size: selectedLabel?.size || 'medium' }])
    setSelectedId(id)
  }

  const pressText = (p: { x: number; y: number }, event: React.PointerEvent) => {
    const hit = labelAt(p.x, p.y)

    if (hit) {
      select(hit.id)

      const rect = surface.current?.getBoundingClientRect()

      if (rect) setMoving({ id: hit.id, ...drawnCentre(hit), fromX: event.clientX, fromY: event.clientY, width: rect.width, height: rect.height })

      return
    }

    addLabel(p)
  }

  const save = () => {
    startTransition(async () => {
      const result = await updateLotoPhoto({ procedureId, photoId: photo.id, annotations: [...arrows, ...normalizeLotoLabels(labels)] })

      if (result.error) {
        toast('error', result.error)

        return
      }

      toast('success', result.message || 'Arrows and text saved.')
      onOpenChange(false)
      router.refresh()
    })
  }

  const shown = [...arrows, ...(draft ? [draft] : []), ...labels.map(asDrawn)]

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className='max-h-[95vh] max-w-4xl overflow-y-auto'>
        <DialogHeader>
          <DialogTitle>Mark isolation points</DialogTitle>
        </DialogHeader>
        <div className='flex flex-wrap items-center gap-2' role='group' aria-label='Markup tool'>
          <Button size='sm' variant={tool === 'arrow' ? 'default' : 'outline'} aria-pressed={tool === 'arrow'} onClick={() => setTool('arrow')}>
            <TbArrowUpRight />Arrow
          </Button>
          <Button size='sm' variant={tool === 'text' ? 'default' : 'outline'} aria-pressed={tool === 'text'} onClick={() => setTool('text')}>
            <TbLetterT />Text
          </Button>
          {tool === 'text' ? (
            <Button size='sm' variant='outline' disabled={pending} onClick={() => addLabel({ x: 0.5, y: 0.5 })}>
              Add label
            </Button>
          ) : null}
        </div>
        <p className='text-textSecondary text-sm'>
          {tool === 'arrow'
            ? 'Drag from where the arrow starts to the isolation point. Tap an arrow or a label to select it.'
            : 'Tap the photo where the text goes, then type it below. Drag a label to move it.'}
        </p>
        {/* Hidden rather than left out when nothing is selected, so the photo never moves under the pointer. */}
        <div className={cn('flex flex-wrap items-center gap-2', { invisible: !selectedLabel })}>
          <Input
            key={selectedLabel?.id || 'none'}
            autoFocus={selectedLabel?.text === ''}
            aria-label='Label text'
            placeholder='Type the text, such as MAIN DISCONNECT'
            className='min-w-48 flex-1'
            maxLength={LOTO_LABEL_MAX_LENGTH}
            value={selectedLabel?.text || ''}
            disabled={pending || !selectedLabel}
            onChange={event => changeLabel({ text: event.target.value })}
            onKeyDown={event => {
              if (event.key === 'Enter') select(null)
            }}
          />
          {LOTO_LABEL_SIZES.map(size => (
            <Button key={size} size='sm' className='capitalize' variant={selectedLabel?.size === size ? 'default' : 'outline'} aria-pressed={selectedLabel?.size === size} disabled={pending || !selectedLabel} onClick={() => changeLabel({ size })}>
              {size}
            </Button>
          ))}
        </div>
        <div
          ref={surface}
          className='relative mx-auto w-fit touch-none select-none'
          onMouseDown={event => event.preventDefault()} // keeps the cursor in the text box
          onPointerDown={event => {
            const p = point(event)

            if (!p || pending) return

            ;(event.target as HTMLElement).setPointerCapture?.(event.pointerId)

            if (tool === 'text') return pressText(p, event)

            const hit = nearest(p.x, p.y)

            if (hit) {
              select(hit)

              return
            }

            select(null)

            if (arrows.length >= LOTO_MAX_ARROWS) {
              toast('error', `A photo can hold ${LOTO_MAX_ARROWS} arrows.`)

              return
            }

            setDraft({ id: 'n' + Date.now(), x1: p.x, y1: p.y, x2: p.x, y2: p.y })
          }}
          onPointerMove={event => {
            if (moving) {
              const x = inside(moving.x + (event.clientX - moving.fromX) / moving.width)
              const y = inside(moving.y + (event.clientY - moving.fromY) / moving.height)

              // A tap that hardly moves only selects.
              if (Math.hypot(event.clientX - moving.fromX, event.clientY - moving.fromY) > 2) setLabels(current => current.map(label => (label.id === moving.id ? { ...label, x, y } : label)))
            }

            const p = point(event)

            if (p && draft) setDraft({ ...draft, x2: p.x, y2: p.y })
          }}
          onPointerCancel={() => {
            setMoving(null)
            setDraft(null)
          }}
          onPointerUp={() => {
            setMoving(null)
            if (!draft) return

            const kept = normalizeLotoArrows([draft])

            // A tap rather than a drag selects the label under it.
            if (kept.length) setArrows(current => [...current, kept[0]])
            else select(labelAt(draft.x1, draft.y1)?.id || null)
            setDraft(null)
          }}
        >
          <LotoAnnotatedImage src={photo.url} alt={photo.file_name} annotations={shown} selectedId={selectedId} imgClassName='max-h-[65vh]' />
        </div>
        <div className='flex min-h-10 items-center gap-2 overflow-x-auto' role='group' aria-label='Labels on this photo'>
          {labels.length ? (
            labels.map(label => (
              <Button
                key={label.id}
                size='sm'
                className='shrink-0'
                variant={label.id === selectedId ? 'default' : 'outline'}
                aria-pressed={label.id === selectedId}
                title='Arrow keys move it'
                disabled={pending}
                onClick={() => select(label.id)}
                onKeyDown={event => {
                  const step = NUDGE[event.key]

                  if (!step) return
                  event.preventDefault()
                  const from = drawnCentre(label)

                  if (label.id !== selectedId) select(label.id)
                  setLabels(current => current.map(item => (item.id === label.id ? { ...item, x: inside(from.x + step[0] * 0.02), y: inside(from.y + step[1] * 0.02) } : item)))
                }}
              >
                {asDrawn(label).text}
              </Button>
            ))
          ) : (
            <span className='text-textSecondary text-sm'>No text labels yet.</span>
          )}
        </div>
        <div className='flex flex-wrap gap-2'>
          <Button onClick={save} disabled={pending}>{pending ? 'Saving...' : 'Save'}</Button>
          <Button
            variant='outline'
            disabled={pending || !selectedId}
            onClick={() => {
              setArrows(current => current.filter(arrow => arrow.id !== selectedId))
              setLabels(current => current.filter(label => label.id !== selectedId))
              setSelectedId(null)
            }}
          >
            Remove selected
          </Button>
          <Button variant='outline' disabled={pending || !(arrows.length || labels.length)} onClick={() => { setArrows([]); setLabels([]); setSelectedId(null) }}>Clear all</Button>
          <Button variant='outline' disabled={pending} onClick={() => onOpenChange(false)}>Cancel</Button>
          <span className='text-textSecondary self-center text-sm'>{count(arrows.length, 'arrow')}, {count(labels.length, 'label')}</span>
        </div>
      </DialogContent>
    </Dialog>
  )
}

export default LotoPhotoAnnotator
