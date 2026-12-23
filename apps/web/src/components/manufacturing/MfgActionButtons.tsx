'use client'

import { useState, useTransition } from 'react'

import { useRouter } from 'next/navigation'
import { Button } from '@repo/ui/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@repo/ui/components/ui/dialog'
import { toast } from '@repo/ui/utils/toast'

import type { CapaKind } from '@/app/(back)/manufacturing/actions'
import { addStopPhotos, archiveLine, closeHazard, createMfgQr, linkStopIncident, openMfgCapa, resumeStop, reviewStop, seedMfgTemplate } from '@/app/(back)/manufacturing/actions'
import { ROOT_CAUSE_LABELS } from '@/lib/forgeManufacturingRules'

export const field = 'bg-background w-full rounded-md border px-3 py-2 text-sm'

type Result = { error?: string; message?: string; id?: string }

export const useRun = (after: (result: Result) => void = () => {}) => {
  const router = useRouter()
  const [pending, startTransition] = useTransition()

  const run = (work: () => Promise<Result>) =>
    startTransition(async () => {
      const result = await work()

      if (result.error) return void toast('error', result.error)
      toast('success', result.message || 'Done.')
      after(result)
      router.refresh()
    })

  return { pending, run }
}

/** Upload one photo to a line's folder; the server returns the stored path. */
export const uploadStopPhoto = async (uploadUrl: string, file: File) => {
  const body = new FormData()

  body.append('file', file)

  const response = await fetch(uploadUrl, { method: 'POST', body }).catch(() => {
    throw new Error('No connection. The photo was not sent; try again when you have a signal.')
  })

  const json = await response.json().catch(() => ({}))

  if (!response.ok || !json.path) throw new Error(json.error || 'Unable to upload the photo.')

  return json.path as string
}

/** A button that opens a dialog asking for a note, then runs the action. */
const NoteAction = ({
  label,
  title,
  description,
  noteLabel,
  required,
  variant = 'outline',
  size = 'sm',
  name,
  action
}: {
  label: string
  title: string
  description: string
  noteLabel: string
  required: boolean
  variant?: 'outline' | 'destructive' | 'default'
  size?: 'sm' | 'default'
  name: string
  action: (note: string) => Promise<Result>
}) => {
  const [open, setOpen] = useState(false)
  const [note, setNote] = useState('')
  const { pending, run } = useRun(() => setOpen(false))

  return (
    <>
      <Button
        type='button'
        size={size}
        variant={variant}
        disabled={pending}
        data-mfg-action={name}
        onClick={() => {
          setNote('')
          setOpen(true)
        }}
      >
        {label}
      </Button>
      <Dialog open={open} onOpenChange={value => !value && !pending && setOpen(false)}>
        <DialogContent className='max-w-md' data-mfg-dialog={name}>
          <DialogHeader>
            <DialogTitle>{title}</DialogTitle>
            <DialogDescription>{description}</DialogDescription>
          </DialogHeader>
          <label className='flex flex-col gap-1 text-sm font-medium'>
            {noteLabel}
            {required ? '' : ' (optional)'}
            <textarea name='note' rows={3} value={note} maxLength={2000} onChange={event => setNote(event.target.value)} className={field} />
          </label>
          <DialogFooter>
            <Button type='button' variant='outline' disabled={pending} onClick={() => setOpen(false)}>
              Back
            </Button>
            <Button
              type='button'
              variant={variant === 'destructive' ? 'destructive' : 'default'}
              disabled={pending}
              data-mfg-confirm={name}
              onClick={() => {
                if (required && !note.trim()) return void toast('error', 'Fill in the note first.')
                run(() => action(note))
              }}
            >
              {pending ? 'Saving...' : label}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  )
}

export const ArchiveLineButton = ({ lineId }: { lineId: string }) => {
  const router = useRouter()

  return (
    <NoteAction
      name='archive-line'
      label='Retire line'
      variant='destructive'
      size='default'
      title='Retire this line'
      description='The line and its records are kept, but it no longer shows in lists or needs startup checks. Open safety stops must be resumed first.'
      noteLabel='Why (for example dismantled or moved)'
      required
      action={async note => {
        const result = await archiveLine(lineId, note)

        if (!result.error) router.push('/manufacturing/lines')

        return result
      }}
    />
  )
}

export const CloseHazardButton = ({ hazardId, lineId }: { hazardId: string; lineId: string }) => {
  const router = useRouter()

  return (
    <NoteAction
      name='close-hazard'
      label='Close hazard'
      title='Close this hazard'
      description='Close a hazard only when it no longer exists. A hazard that is controlled stays open with its controls and residual rating.'
      noteLabel='Why the hazard no longer exists'
      required
      action={async note => {
        const result = await closeHazard(hazardId, note)

        if (!result.error) router.push('/manufacturing/lines/' + lineId)

        return result
      }}
    />
  )
}

export const ResumeStopButton = ({ stopId, holds }: { stopId: string; holds: boolean }) => (
  <NoteAction
    name='resume'
    label={holds ? 'Release the line' : 'Resume the line'}
    variant='default'
    title={holds ? 'Release the safety hold' : 'Resume the line'}
    description={
      holds
        ? 'This stop holds the line. Release it only once the hazard is controlled: guards back, the injured person cared for, the area made safe.'
        : 'Say what was done before the line restarted. The stop is then reviewed by a manager.'
    }
    noteLabel='What was done before the restart'
    required
    action={note => resumeStop(stopId, note)}
  />
)

/** Review a resumed stop: root cause and what was found. */
export const ReviewStopButton = ({ stopId, needsIncident }: { stopId: string; needsIncident: boolean }) => {
  const [open, setOpen] = useState(false)
  const [cause, setCause] = useState('')
  const [note, setNote] = useState('')
  const { pending, run } = useRun(() => setOpen(false))

  return (
    <>
      <Button type='button' size='sm' disabled={pending} data-mfg-action='review' onClick={() => setOpen(true)}>
        Review the stop
      </Button>
      <Dialog open={open} onOpenChange={value => !value && !pending && setOpen(false)}>
        <DialogContent className='max-w-md' data-mfg-dialog='review'>
          <DialogHeader>
            <DialogTitle>Review the safety stop</DialogTitle>
            <DialogDescription>Record the root cause and what was found. Open a corrective action for anything that needs fixing.</DialogDescription>
          </DialogHeader>
          {needsIncident ? <p className='text-warning text-sm'>This stop was an injury: link its incident report before reviewing.</p> : null}
          <label className='flex flex-col gap-1 text-sm font-medium'>
            Root cause
            <select name='root_cause' value={cause} onChange={event => setCause(event.target.value)} className={field}>
              <option value=''>Choose</option>
              {Object.entries(ROOT_CAUSE_LABELS).map(([value, label]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </select>
          </label>
          <label className='flex flex-col gap-1 text-sm font-medium'>
            What was found
            <textarea name='review_note' rows={3} value={note} maxLength={4000} onChange={event => setNote(event.target.value)} className={field} />
          </label>
          <DialogFooter>
            <Button type='button' variant='outline' disabled={pending} onClick={() => setOpen(false)}>
              Back
            </Button>
            <Button
              type='button'
              disabled={pending}
              data-mfg-confirm='review'
              onClick={() => {
                if (!cause) return void toast('error', 'Choose the root cause.')
                if (!note.trim()) return void toast('error', 'Say what was found.')
                run(() => reviewStop(stopId, { root_cause: cause, review_note: note }))
              }}
            >
              {pending ? 'Saving...' : 'Save review'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  )
}

export const LinkIncidentForm = ({ stopId, incidents }: { stopId: string; incidents: { id: string; label: string }[] }) => {
  const [incident, setIncident] = useState('')
  const { pending, run } = useRun()

  return (
    <div className='flex flex-wrap items-end gap-2' data-link-incident>
      <label className='flex min-w-64 flex-1 flex-col gap-1 text-sm font-medium'>
        Incident report
        <select name='incident_id' value={incident} onChange={event => setIncident(event.target.value)} className={field}>
          <option value=''>Choose the incident</option>
          {incidents.map(item => (
            <option key={item.id} value={item.id}>
              {item.label}
            </option>
          ))}
        </select>
      </label>
      <Button
        type='button'
        size='sm'
        variant='outline'
        disabled={pending}
        data-link-incident-submit
        onClick={() => {
          if (!incident) return void toast('error', 'Choose the incident.')
          run(() => linkStopIncident(stopId, incident))
        }}
      >
        {pending ? 'Linking...' : 'Link incident'}
      </Button>
    </div>
  )
}

/** Add photos to a reported stop (uploaded to the line's folder first). */
export const AddStopPhotos = ({ stopId, uploadUrl, count }: { stopId: string; uploadUrl: string; count: number }) => {
  const [uploading, setUploading] = useState(false)
  const { pending, run } = useRun()

  return (
    <label className='flex flex-wrap items-center gap-2 text-sm font-medium' data-add-stop-photo>
      Add a photo
      <input
        type='file'
        accept='image/jpeg,image/png,image/webp'
        name='stop_photo'
        disabled={uploading || pending || count >= 10}
        onChange={async event => {
          const file = event.target.files?.[0]

          event.target.value = ''
          if (!file) return
          setUploading(true)

          try {
            const path = await uploadStopPhoto(uploadUrl, file)

            run(() => addStopPhotos(stopId, [path]))
          } catch (error) {
            toast('error', error instanceof Error ? error.message : 'Unable to upload the photo.')
          } finally {
            setUploading(false)
          }
        }}
      />
      {uploading ? <span className='text-textSecondary font-normal'>Uploading...</span> : null}
    </label>
  )
}

/** Open a corrective action for a stop, a hazard or a startup check that wasn't all clear. */
export const OpenCapaButton = ({
  kind,
  subjectId,
  defaultTitle,
  defaultSeverity = 'moderate',
  people,
  today
}: {
  kind: CapaKind
  subjectId: string
  defaultTitle: string
  defaultSeverity?: string
  people: { id: string; name: string }[]
  today: string
}) => {
  const [open, setOpen] = useState(false)
  const [title, setTitle] = useState(defaultTitle)
  const [description, setDescription] = useState('')
  const [dueOn, setDueOn] = useState('')
  const [owner, setOwner] = useState('')
  const [severity, setSeverity] = useState(defaultSeverity)
  const { pending, run } = useRun(() => setOpen(false))

  return (
    <>
      <Button
        type='button'
        size='sm'
        variant='outline'
        disabled={pending}
        data-open-capa={subjectId}
        onClick={() => {
          setTitle(defaultTitle.slice(0, 200))
          setDescription('')
          setDueOn(new Date(Date.parse(today + 'T00:00:00Z') + 14 * 86400_000).toISOString().slice(0, 10))
          setOwner('')
          setSeverity(defaultSeverity)
          setOpen(true)
        }}
      >
        Open corrective action
      </Button>
      <Dialog open={open} onOpenChange={value => !value && !pending && setOpen(false)}>
        <DialogContent className='max-w-md' data-capa-dialog>
          <DialogHeader>
            <DialogTitle>Open a corrective action</DialogTitle>
            <DialogDescription>It is tracked under Corrective Actions and linked here.</DialogDescription>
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
            <Button
              type='button'
              disabled={pending}
              data-capa-submit
              onClick={() => run(() => openMfgCapa(kind, subjectId, { title, description, dueOn, ownerPersonnelId: owner, severity }))}
            >
              {pending ? 'Opening...' : 'Open corrective action'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  )
}

/** Make a QR sticker for a line. */
export const CreateMfgQrButton = ({ lineId }: { lineId: string }) => {
  const [mode, setMode] = useState('employee_number')
  const { pending, run } = useRun()

  return (
    <div className='flex flex-wrap items-end gap-2' data-create-qr='mfg_line'>
      <label className='flex flex-col gap-1 text-sm font-medium'>
        Who can use it
        <select name='accessMode' value={mode} onChange={event => setMode(event.target.value)} className={field}>
          <option value='employee_number'>Signed in, or anyone with an employee number</option>
          <option value='public_report'>Anyone can report a safety stop with their name</option>
          <option value='signed_in'>Signed-in users only</option>
        </select>
      </label>
      <Button type='button' size='sm' disabled={pending} data-create-qr-submit onClick={() => run(() => createMfgQr(lineId, mode))}>
        {pending ? 'Creating...' : 'Create QR code'}
      </Button>
    </div>
  )
}

export const SeedTemplateButton = ({ seeded }: { seeded: boolean }) => {
  const { pending, run } = useRun()

  return (
    <Button type='button' size='sm' variant='outline' className='h-auto whitespace-normal' disabled={pending || seeded} data-seed-template onClick={() => run(() => seedMfgTemplate())}>
      {seeded ? 'Walkthrough template added' : pending ? 'Adding...' : 'Add the production line walkthrough to Inspections'}
    </Button>
  )
}
