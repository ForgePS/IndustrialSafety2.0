'use client'

import { useMemo, useState, useTransition } from 'react'

import { useRouter } from 'next/navigation'
import { Button } from '@repo/ui/components/ui/button'
import { toast } from '@repo/ui/utils/toast'

import { emailInspectionPdf } from '@/app/(back)/sanitation/reportActions'
import { MAX_PDF_RECIPIENTS } from '@/lib/forgeSanitationReportRules'

import { field } from './SanitationBits'

/**
 * Port slice 30d: emails a completed inspection's PDF to people chosen from the company's personnel who have an email
 * address on file, with an optional note.
 */
const EmailPdfForm = ({ inspectionId, people }: { inspectionId: string; people: { id: string; name: string; location: string }[] }) => {
  const router = useRouter()
  const [pending, startTransition] = useTransition()
  const [open, setOpen] = useState(false)
  const [search, setSearch] = useState('')
  const [chosen, setChosen] = useState<string[]>([])
  const [note, setNote] = useState('')

  const shown = useMemo(() => {
    const term = search.trim().toLowerCase()

    return (term ? people.filter(person => `${person.name} ${person.location}`.toLowerCase().includes(term)) : people).slice(0, 200)
  }, [people, search])

  if (!open) {
    return (
      <Button type='button' variant='outline' onClick={() => setOpen(true)} data-email-pdf-open>
        Email PDF
      </Button>
    )
  }

  const toggle = (id: string) => setChosen(current => (current.includes(id) ? current.filter(item => item !== id) : [...current, id]))

  return (
    <section className='flex w-full flex-col gap-3 rounded-md border p-4 print:hidden' data-email-pdf>
      <h2 className='text-lg font-semibold'>Email this inspection as a PDF</h2>
      {people.length ? (
        <>
          <label className='flex flex-col gap-1 text-sm font-medium'>
            Find people
            <input value={search} onChange={event => setSearch(event.target.value)} className={field} placeholder='Name or location' data-email-search />
          </label>
          <div className='flex max-h-64 flex-col gap-1 overflow-y-auto rounded-md border p-2 text-sm'>
            {shown.map(person => (
              <label key={person.id} className='flex items-center gap-2'>
                <input type='checkbox' checked={chosen.includes(person.id)} onChange={() => toggle(person.id)} data-email-person={person.id} />
                <span>{person.name}</span>
                {person.location ? <span className='text-textSecondary'>{person.location}</span> : null}
              </label>
            ))}
            {!shown.length ? <span className='text-textSecondary'>Nobody matches.</span> : null}
          </div>
          <span className='text-textSecondary text-sm'>
            {chosen.length} chosen (up to {MAX_PDF_RECIPIENTS}). Only people with an email address on their personnel record are listed.
          </span>
        </>
      ) : (
        <p className='text-sm'>Nobody in the company has an email address on their personnel record yet.</p>
      )}
      <label className='flex flex-col gap-1 text-sm font-medium'>
        Note (optional)
        <textarea value={note} onChange={event => setNote(event.target.value)} className={field} rows={3} maxLength={2000} data-email-note />
      </label>
      <div className='flex flex-wrap gap-2'>
        <Button
          type='button'
          disabled={pending || !chosen.length}
          data-email-send
          onClick={() =>
            startTransition(async () => {
              const result = await emailInspectionPdf({ inspectionId, personIds: chosen, note })

              if (result.error) return void toast('error', result.error)
              toast('success', result.message || 'Emailed.')
              setChosen([])
              setNote('')
              setOpen(false)
              router.refresh()
            })
          }
        >
          {pending ? 'Sending…' : 'Send'}
        </Button>
        <Button type='button' variant='outline' disabled={pending} onClick={() => setOpen(false)}>
          Cancel
        </Button>
      </div>
    </section>
  )
}

export default EmailPdfForm
