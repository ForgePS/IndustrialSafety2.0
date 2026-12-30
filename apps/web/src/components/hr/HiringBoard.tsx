'use client'

import { useState } from 'react'

import Link from 'next/link'

import { moveApplicant } from '@/app/(back)/hr/actions/hiring'
import { STAGES } from '@/lib/forgeHrRules'

import { Face } from './HrBits'
import { useHrAction } from './HrForm'

type CardItem = {
  id: string
  name: string
  source: string
  stage: string
  days: number
  rating: number | null
  next: string | null
}

/** Slice 49: applicants for one job by stage. Drag a card, or use its stage list on a phone or keyboard. */
const HiringBoard = ({ applicants }: { applicants: CardItem[] }) => {
  const [moved, setMoved] = useState<Record<string, string>>({})
  const [over, setOver] = useState<string | null>(null)
  const { pending, send } = useHrAction()
  const stageOf = (item: CardItem) => moved[item.id] || item.stage

  const move = (id: string, stage: string) => {
    const item = applicants.find(applicant => applicant.id === id)

    if (!item || stageOf(item) === stage || stage === 'hired' || item.stage === 'hired') return
    setMoved(current => ({ ...current, [id]: stage }))
    send(
      async values => {
        const result = await moveApplicant(values)

        // The refreshed page has the new stage; drop the local copy (or put the card back after an error).
        setMoved(current => Object.fromEntries(Object.entries(current).filter(([key]) => key !== id)))

        return result
      },
      { id, stage }
    )
  }

  return (
    <div
      className='grid auto-cols-[minmax(190px,1fr)] grid-flow-col gap-3 overflow-x-auto pb-2'
      aria-busy={pending}
      data-hiring-board
    >
      {STAGES.map(stage => {
        const cards = applicants.filter(item => stageOf(item) === stage.key)

        return (
          <section
            key={stage.key}
            aria-label={stage.label}
            data-stage={stage.key}
            onDragOver={event => {
              if (stage.key === 'hired') return
              event.preventDefault()
              setOver(stage.key)
            }}
            onDragLeave={() => setOver(null)}
            onDrop={event => {
              event.preventDefault()
              setOver(null)
              move(event.dataTransfer.getData('text/plain'), stage.key)
            }}
            className={
              'bg-muted/60 flex min-h-56 flex-col gap-3 rounded-lg p-3 ' +
              (over === stage.key ? 'outline-primary outline outline-2' : '')
            }
          >
            <h3 className='flex items-center justify-between px-1 text-sm font-semibold'>
              {stage.label}
              <span className='text-textSecondary font-normal'>{cards.length}</span>
            </h3>
            {cards.map(item => (
              <article
                key={item.id}
                draggable={item.stage !== 'hired'}
                onDragStart={event => event.dataTransfer.setData('text/plain', item.id)}
                className={
                  'bg-card rounded-lg p-3 text-sm shadow ' +
                  (item.stage !== 'hired' ? 'cursor-grab active:cursor-grabbing' : '')
                }
              >
                <div className='flex items-center gap-2.5'>
                  <Face name={item.name} />
                  <div className='min-w-0'>
                    <Link
                      href={'/hr/hiring/applicants/' + item.id}
                      className='hover:text-primary block truncate font-medium hover:underline'
                    >
                      {item.name}
                    </Link>
                    <span className='text-textSecondary text-xs'>{item.source}</span>
                  </div>
                </div>
                <div className='text-textSecondary mt-2 flex items-center justify-between text-xs'>
                  <span>
                    {item.next || (item.days === 0 ? 'Today' : `${item.days} ${item.days === 1 ? 'day' : 'days'} here`)}
                  </span>
                  {item.rating ? <span aria-label={`Rated ${item.rating} of 5`}>{'★'.repeat(item.rating)}</span> : null}
                </div>
                {item.stage !== 'hired' ? (
                  <select
                    aria-label={`Stage for ${item.name}`}
                    value={stageOf(item)}
                    onChange={event => move(item.id, event.target.value)}
                    className='border-input bg-card text-textSecondary mt-2 w-full rounded-md border px-2 py-1 text-xs'
                  >
                    {STAGES.filter(option => option.key !== 'hired').map(option => (
                      <option key={option.key} value={option.key}>
                        {option.label}
                      </option>
                    ))}
                  </select>
                ) : null}
              </article>
            ))}
          </section>
        )
      })}
    </div>
  )
}

export default HiringBoard
