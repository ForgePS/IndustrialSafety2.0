'use client'

import { useState, useTransition } from 'react'

import { useRouter } from 'next/navigation'
import { Button } from '@repo/ui/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@repo/ui/components/ui/dialog'
import { toast } from '@repo/ui/utils/toast'

import { addSdsReference, confirmSdsCurrent, countContainer, discontinueChemical, disposeContainer, openExposureCapa, reviewChemical } from '@/app/(back)/chemicals/actions'
import type { ChemicalSettings, ReviewDecision } from '@/lib/forgeChemicalRules'
import { reviewProblems, sdsProblems } from '@/lib/forgeChemicalRules'
import { filterNote, filterOptions } from '@/components/common/optionFilter'
import { appPath } from '@/lib/appPath'

const field = 'bg-background w-full rounded-md border px-3 py-2 text-sm'

type Result = { error?: string; message?: string }

export const useRun = (after: () => void) => {
  const router = useRouter()
  const [pending, startTransition] = useTransition()

  const run = (work: () => Promise<Result>) =>
    startTransition(async () => {
      const result = await work()

      if (result.error) return void toast('error', result.error)
      toast('success', result.message || 'Done.')
      after()
      router.refresh()
    })

  return { pending, run }
}

type Option = { id: string; name: string }

/** Port slice 22: approve / restrict / reject a chemical (chemicals.approve). Restricting takes conditions and allowed locations. */
export const ReviewChemicalButton = ({
  chemicalId,
  status,
  hasCurrentSds,
  settings,
  locations,
  companyWide,
  initialConditions,
  initialLocations
}: {
  chemicalId: string
  status: string
  hasCurrentSds: boolean
  settings: ChemicalSettings
  locations: Option[]
  companyWide: boolean
  initialConditions: string
  initialLocations: string[]
}) => {
  const [open, setOpen] = useState(false)
  const [decision, setDecision] = useState<ReviewDecision>(companyWide ? 'approve' : 'restrict')
  const [note, setNote] = useState('')
  const [conditions, setConditions] = useState(initialConditions)
  const [allowed, setAllowed] = useState<string[]>(initialLocations)
  const { pending, run } = useRun(() => setOpen(false))
  const problems = reviewProblems(status, decision, { note, conditions, allowed_location_ids: allowed }, hasCurrentSds, settings)
  const choices = (['approve', 'restrict', 'reject'] as ReviewDecision[]).filter(item => (item !== 'approve' || companyWide) && (item !== 'reject' || status === 'requested'))

  return (
    <>
      <Button type='button' disabled={pending} data-chemical-action='review' onClick={() => setOpen(true)}>
        {status === 'requested' ? 'Review request' : 'Change approval'}
      </Button>
      <Dialog open={open} onOpenChange={value => !value && !pending && setOpen(false)}>
        <DialogContent className='max-w-lg' data-chemical-dialog='review'>
          <DialogHeader>
            <DialogTitle>Review the chemical</DialogTitle>
            <DialogDescription>Approve it for use, approve it with conditions or for some locations only, or reject the request.</DialogDescription>
          </DialogHeader>
          <div className='flex flex-col gap-3'>
            <div className='flex flex-wrap gap-3 text-sm'>
              {choices.map(item => (
                <label key={item} className='flex items-center gap-1'>
                  <input type='radio' name='decision' value={item} checked={decision === item} onChange={() => setDecision(item)} />
                  {item === 'approve' ? 'Approve' : item === 'restrict' ? 'Approve with restrictions' : 'Reject'}
                </label>
              ))}
            </div>
            {decision === 'restrict' ? (
              <>
                <label className='flex flex-col gap-1 text-sm font-medium'>
                  Conditions of use
                  <textarea name='conditions' rows={3} value={conditions} maxLength={2000} onChange={event => setConditions(event.target.value)} className={field} />
                </label>
                <div className='flex flex-col gap-1 text-sm'>
                  <span className='font-medium'>Approved for these locations{companyWide ? ' (none = every location)' : ''}</span>
                  {locations.map(location => (
                    <label key={location.id} className='flex items-center gap-1'>
                      <input
                        type='checkbox'
                        name='allowed_location'
                        value={location.id}
                        checked={allowed.includes(location.id)}
                        onChange={event => setAllowed(current => (event.target.checked ? [...current, location.id] : current.filter(id => id !== location.id)))}
                      />
                      {location.name}
                    </label>
                  ))}
                </div>
              </>
            ) : null}
            <label className='flex flex-col gap-1 text-sm font-medium'>
              {decision === 'reject' ? 'Why is it rejected?' : 'Note (optional)'}
              <textarea name='reviewNote' rows={2} value={note} maxLength={2000} onChange={event => setNote(event.target.value)} className={field} />
            </label>
            {problems.length ? (
              <p className='text-warning text-sm' data-review-problem>
                {problems[0]}
              </p>
            ) : null}
          </div>
          <DialogFooter>
            <Button type='button' variant='outline' disabled={pending} onClick={() => setOpen(false)}>
              Back
            </Button>
            <Button
              type='button'
              variant={decision === 'reject' ? 'destructive' : 'default'}
              disabled={pending}
              data-review-confirm
              onClick={() => {
                if (problems.length) return void toast('error', problems[0])
                run(() => reviewChemical(chemicalId, { decision, note, conditions, allowedLocationIds: allowed }))
              }}
            >
              {pending ? 'Working...' : decision === 'reject' ? 'Reject' : 'Approve'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  )
}

/** A dialog that takes one note and runs one action (discontinue, dispose, confirm SDS). */
const NoteAction = ({
  label,
  title,
  description,
  noteLabel,
  required,
  destructive,
  dataKey,
  work,
  size = 'default'
}: {
  label: string
  title: string
  description: string
  noteLabel: string
  required?: string
  destructive?: boolean
  dataKey: string
  work: (note: string) => Promise<Result>
  size?: 'default' | 'sm'
}) => {
  const [open, setOpen] = useState(false)
  const [note, setNote] = useState('')
  const { pending, run } = useRun(() => setOpen(false))

  return (
    <>
      <Button
        type='button'
        size={size}
        variant={destructive ? 'destructive' : 'outline'}
        disabled={pending}
        data-chemical-action={dataKey}
        onClick={() => {
          setNote('')
          setOpen(true)
        }}
      >
        {label}
      </Button>
      <Dialog open={open} onOpenChange={value => !value && !pending && setOpen(false)}>
        <DialogContent className='max-w-md' data-chemical-dialog={dataKey}>
          <DialogHeader>
            <DialogTitle>{title}</DialogTitle>
            <DialogDescription>{description}</DialogDescription>
          </DialogHeader>
          <label className='flex flex-col gap-1 text-sm font-medium'>
            {noteLabel}
            <textarea name='note' rows={3} value={note} maxLength={2000} onChange={event => setNote(event.target.value)} className={field} />
          </label>
          <DialogFooter>
            <Button type='button' variant='outline' disabled={pending} onClick={() => setOpen(false)}>
              Back
            </Button>
            <Button
              type='button'
              variant={destructive ? 'destructive' : 'default'}
              disabled={pending}
              data-chemical-confirm
              onClick={() => {
                if (required && !note.trim()) return void toast('error', required)
                run(() => work(note))
              }}
            >
              {pending ? 'Working...' : label}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  )
}

export const DiscontinueChemicalButton = ({ chemicalId }: { chemicalId: string }) => (
  <NoteAction
    label='Discontinue'
    title='Discontinue the chemical'
    description='It stays in the catalog with its safety data sheets, but no new containers can be added. Dispose of or empty its containers first.'
    noteLabel='Why? (optional)'
    destructive
    dataKey='discontinue'
    work={note => discontinueChemical(chemicalId, note)}
  />
)

export const ConfirmSdsButton = ({ chemicalId }: { chemicalId: string }) => (
  <NoteAction
    label='Confirm still current'
    title='Confirm the SDS is current'
    description="You checked the manufacturer's latest revision and it matches the one on file. The next review date moves out."
    noteLabel='How was it checked? (optional)'
    dataKey='confirm-sds'
    size='sm'
    work={note => confirmSdsCurrent(chemicalId, note)}
  />
)

export const DisposeContainerButton = ({ containerId }: { containerId: string }) => (
  <NoteAction
    label='Dispose'
    title='Dispose of the container'
    description='The container leaves the inventory. Its history is kept.'
    noteLabel='How was it disposed of? (for example a waste manifest number)'
    required='Say how it was disposed of.'
    destructive
    dataKey='dispose'
    size='sm'
    work={note => disposeContainer(containerId, note)}
  />
)

export const CountContainerButton = ({ containerId, current }: { containerId: string; current: number }) => {
  const [open, setOpen] = useState(false)
  const [count, setCount] = useState(String(current))
  const [note, setNote] = useState('')
  const { pending, run } = useRun(() => setOpen(false))

  return (
    <>
      <Button
        type='button'
        size='sm'
        variant='outline'
        disabled={pending}
        data-chemical-action='count'
        data-count-container={containerId}
        onClick={() => {
          setCount(String(current))
          setNote('')
          setOpen(true)
        }}
      >
        Count
      </Button>
      <Dialog open={open} onOpenChange={value => !value && !pending && setOpen(false)}>
        <DialogContent className='max-w-sm' data-chemical-dialog='count'>
          <DialogHeader>
            <DialogTitle>Count the containers</DialogTitle>
            <DialogDescription>How many are on hand today? Zero marks it empty.</DialogDescription>
          </DialogHeader>
          <label className='flex flex-col gap-1 text-sm font-medium'>
            Number on hand
            <input name='count' type='number' min={0} max={10000} step={1} value={count} onChange={event => setCount(event.target.value)} className={field} />
          </label>
          <label className='flex flex-col gap-1 text-sm font-medium'>
            Note (optional)
            <input name='countNote' value={note} maxLength={2000} onChange={event => setNote(event.target.value)} className={field} />
          </label>
          <DialogFooter>
            <Button type='button' variant='outline' disabled={pending} onClick={() => setOpen(false)}>
              Back
            </Button>
            <Button type='button' disabled={pending} data-chemical-confirm onClick={() => run(() => countContainer(containerId, count, note))}>
              {pending ? 'Working...' : 'Record count'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  )
}

type SdsMode = 'upload' | 'document' | 'link'

/** Add an SDS revision: upload the file, choose a Document Control document, or give the manufacturer's link. */
export const AddSdsButton = ({
  chemicalId,
  documents,
  currentRevision,
  today,
  label = 'Add SDS revision'
}: {
  chemicalId: string
  documents: Option[]
  currentRevision: string | null
  today: string
  label?: string
}) => {
  const router = useRouter()
  const [open, setOpen] = useState(false)
  const [mode, setMode] = useState<SdsMode>('upload')
  const [revisionDate, setRevisionDate] = useState('')
  const [language, setLanguage] = useState('en')
  const [file, setFile] = useState<File | null>(null)
  const [documentId, setDocumentId] = useState('')
  const [documentQuery, setDocumentQuery] = useState('')
  const [url, setUrl] = useState('')
  const [notes, setNotes] = useState('')
  const [pending, startTransition] = useTransition()

  const problems = sdsProblems(
    { revision_date: revisionDate, storage_path: mode === 'upload' && file ? 'file' : '', document_id: mode === 'document' ? documentId : '', url: mode === 'link' ? url : '' },
    language === 'en' ? currentRevision : null,
    today
  )

  const submit = () =>
    startTransition(async () => {
      if (problems.length) return void toast('error', problems[0])
      let result: Result

      if (mode === 'upload') {
        const body = new FormData()

        body.set('file', file as File)
        body.set('revisionDate', revisionDate)
        body.set('language', language)
        body.set('notes', notes)
        const response = await fetch(appPath(`/chemicals/${chemicalId}/sds`), { method: 'POST', body })

        result = await response.json().catch(() => ({ error: 'Unable to upload the file.' }))
        if (!response.ok && !result.error) result = { error: 'Unable to upload the file.' }
      } else {
        result = await addSdsReference(chemicalId, { revisionDate, language, notes, url: mode === 'link' ? url : '', documentId: mode === 'document' ? documentId : '' })
      }

      if (result.error) return void toast('error', result.error)
      toast('success', result.message || 'Safety data sheet added.')
      setOpen(false)
      router.refresh()
    })

  return (
    <>
      <Button
        type='button'
        size='sm'
        disabled={pending}
        data-chemical-action='add-sds'
        onClick={() => {
          setMode('upload')
          setRevisionDate('')
          setFile(null)
          setDocumentId('')
          setUrl('')
          setNotes('')
          setOpen(true)
        }}
      >
        {label}
      </Button>
      <Dialog open={open} onOpenChange={value => !value && !pending && setOpen(false)}>
        <DialogContent className='max-w-lg' data-chemical-dialog='add-sds'>
          <DialogHeader>
            <DialogTitle>Add a safety data sheet</DialogTitle>
            <DialogDescription>The new revision becomes the current one; earlier revisions are kept.</DialogDescription>
          </DialogHeader>
          <div className='flex flex-col gap-3'>
            <div className='flex flex-wrap gap-3 text-sm'>
              {(
                [
                  ['upload', 'Upload the file'],
                  ['document', 'Document Control document'],
                  ['link', "Manufacturer's link"]
                ] as const
              ).map(([value, text]) => (
                <label key={value} className='flex items-center gap-1'>
                  <input type='radio' name='sdsMode' value={value} checked={mode === value} onChange={() => setMode(value)} />
                  {text}
                </label>
              ))}
            </div>
            {mode === 'upload' ? (
              <label className='flex flex-col gap-1 text-sm font-medium'>
                SDS file (PDF or image, up to 25 MB)
                <input name='sdsFile' type='file' accept='application/pdf,image/jpeg,image/png,image/webp' onChange={event => setFile(event.target.files?.[0] || null)} className={field} />
              </label>
            ) : mode === 'document' ? (
              <label className='flex flex-col gap-1 text-sm font-medium'>
                Document
                <input
                  type='search'
                  aria-label='Filter documents'
                  placeholder='Type a number or name'
                  value={documentQuery}
                  onChange={event => setDocumentQuery(event.target.value)}
                  className={field}
                />
                {(() => {
                  const filtered = filterOptions(documents, documentQuery, documentId)

                  return (
                    <>
                      <select name='sdsDocument' value={documentId} onChange={event => setDocumentId(event.target.value)} className={field}>
                        <option value=''>Choose a document</option>
                        {filtered.shown.map(doc => (
                          <option key={doc.id} value={doc.id}>
                            {doc.name}
                          </option>
                        ))}
                      </select>
                      {filterNote(filtered) ? <span className='text-textSecondary text-xs font-normal'>{filterNote(filtered)}</span> : null}
                    </>
                  )
                })()}
              </label>
            ) : (
              <label className='flex flex-col gap-1 text-sm font-medium'>
                Link
                <input name='sdsUrl' type='url' placeholder='https://' value={url} maxLength={2000} onChange={event => setUrl(event.target.value)} className={field} />
              </label>
            )}
            <div className='grid gap-3 md:grid-cols-2'>
              <label className='flex flex-col gap-1 text-sm font-medium'>
                Revision date
                <input name='sdsRevision' type='date' max={today} value={revisionDate} onChange={event => setRevisionDate(event.target.value)} className={field} />
              </label>
              <label className='flex flex-col gap-1 text-sm font-medium'>
                Language
                <select name='sdsLanguage' value={language} onChange={event => setLanguage(event.target.value)} className={field}>
                  <option value='en'>English</option>
                  <option value='es'>Spanish</option>
                  <option value='fr'>French</option>
                </select>
              </label>
            </div>
            <label className='flex flex-col gap-1 text-sm font-medium'>
              Notes (optional)
              <input name='sdsNotes' value={notes} maxLength={2000} onChange={event => setNotes(event.target.value)} className={field} />
            </label>
            {problems.length && (revisionDate || file || documentId || url) ? (
              <p className='text-warning text-sm' data-sds-problem>
                {problems[0]}
              </p>
            ) : null}
          </div>
          <DialogFooter>
            <Button type='button' variant='outline' disabled={pending} onClick={() => setOpen(false)}>
              Back
            </Button>
            <Button type='button' disabled={pending} data-sds-confirm onClick={submit}>
              {pending ? 'Saving...' : 'Add SDS'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  )
}

/** Open a corrective action for an exposure sample (once). */
export const OpenExposureCapaButton = ({ exposureId, defaultTitle, people, today }: { exposureId: string; defaultTitle: string; people: Option[]; today: string }) => {
  const [open, setOpen] = useState(false)
  const [title, setTitle] = useState(defaultTitle)
  const [description, setDescription] = useState('')
  const [dueOn, setDueOn] = useState('')
  const [owner, setOwner] = useState('')
  const [severity, setSeverity] = useState('high')
  const { pending, run } = useRun(() => setOpen(false))

  return (
    <>
      <Button
        type='button'
        size='sm'
        variant='outline'
        disabled={pending}
        data-open-capa={exposureId}
        onClick={() => {
          setTitle(defaultTitle.slice(0, 200))
          setDescription('')
          setDueOn(new Date(Date.parse(today + 'T00:00:00Z') + 14 * 86400_000).toISOString().slice(0, 10))
          setOwner('')
          setSeverity('high')
          setOpen(true)
        }}
      >
        Open corrective action
      </Button>
      <Dialog open={open} onOpenChange={value => !value && !pending && setOpen(false)}>
        <DialogContent className='max-w-md' data-capa-dialog>
          <DialogHeader>
            <DialogTitle>Open a corrective action</DialogTitle>
            <DialogDescription>It is tracked under Corrective Actions and linked to this sample.</DialogDescription>
          </DialogHeader>
          <div className='flex flex-col gap-3'>
            <label className='flex flex-col gap-1 text-sm font-medium'>
              Title
              <input name='capaTitle' value={title} maxLength={200} onChange={event => setTitle(event.target.value)} className={field} />
            </label>
            <label className='flex flex-col gap-1 text-sm font-medium'>
              What needs to be done
              <textarea name='capaDescription' rows={3} value={description} maxLength={4000} onChange={event => setDescription(event.target.value)} className={field} />
            </label>
            <div className='grid gap-3 md:grid-cols-2'>
              <label className='flex flex-col gap-1 text-sm font-medium'>
                Due
                <input name='capaDue' type='date' min={today} value={dueOn} onChange={event => setDueOn(event.target.value)} className={field} />
              </label>
              <label className='flex flex-col gap-1 text-sm font-medium'>
                Severity
                <select name='capaSeverity' value={severity} onChange={event => setSeverity(event.target.value)} className={field}>
                  <option value='low'>Low</option>
                  <option value='moderate'>Moderate</option>
                  <option value='high'>High</option>
                  <option value='critical'>Critical</option>
                </select>
              </label>
            </div>
            <label className='flex flex-col gap-1 text-sm font-medium'>
              Owner
              <select name='capaOwner' value={owner} onChange={event => setOwner(event.target.value)} className={field}>
                <option value=''>Unassigned</option>
                {people.map(person => (
                  <option key={person.id} value={person.id}>
                    {person.name}
                  </option>
                ))}
              </select>
            </label>
          </div>
          <DialogFooter>
            <Button type='button' variant='outline' disabled={pending} onClick={() => setOpen(false)}>
              Back
            </Button>
            <Button type='button' disabled={pending} data-capa-confirm onClick={() => run(() => openExposureCapa(exposureId, { title, description, dueOn, ownerPersonnelId: owner, severity }))}>
              {pending ? 'Working...' : 'Open corrective action'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  )
}
