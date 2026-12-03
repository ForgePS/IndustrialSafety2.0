'use client'

import { useState, useTransition } from 'react'

import { useRouter } from 'next/navigation'
import { Button } from '@repo/ui/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@repo/ui/components/ui/dialog'
import { toast } from '@repo/ui/utils/toast'

import { archiveZone, createWarehouseQr, offloadDamage, openDamageCapa, openDockCheckCapa, releaseTrailer, removeRack, repairDamage } from '@/app/(back)/warehouse/actions'
import { loadFits, numberOrNull } from '@/lib/forgeWarehouseRules'

const field = 'bg-background w-full rounded-md border px-3 py-2 text-sm'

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
        data-warehouse-action={name}
        onClick={() => {
          setNote('')
          setOpen(true)
        }}
      >
        {label}
      </Button>
      <Dialog open={open} onOpenChange={value => !value && !pending && setOpen(false)}>
        <DialogContent className='max-w-md' data-warehouse-dialog={name}>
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
              data-warehouse-confirm={name}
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

export const OffloadButton = ({ damageId }: { damageId: string }) => (
  <NoteAction
    name='offload'
    label='Mark offloaded'
    title='Offload and isolate'
    description='Red damage: the bays it carries must be unloaded and fenced off until the repair. Confirm that has been done.'
    noteLabel='What was done (bays unloaded, area taped off)'
    required={false}
    action={note => offloadDamage(damageId, note)}
  />
)

export const RepairButton = ({ damageId }: { damageId: string }) => (
  <NoteAction
    name='repair'
    label='Sign off repair'
    title='Sign off the repair'
    description='Damaged rack parts are replaced, not straightened (ANSI MH16.1). Once every amber and red item is repaired the rack goes back in service.'
    noteLabel='What was replaced, and who confirmed the rack is safe'
    required
    action={note => repairDamage(damageId, note)}
  />
)

export const RemoveRackButton = ({ rackId }: { rackId: string }) => {
  const router = useRouter()

  return (
    <NoteAction
      name='remove-rack'
      label='Remove rack'
      variant='destructive'
      size='default'
      title='Remove this rack'
      description='The rack and its history are kept, but it no longer shows in lists or needs inspections.'
      noteLabel='Why (for example dismantled or relocated)'
      required
      action={async note => {
        const result = await removeRack(rackId, note)

        if (!result.error) router.push('/warehouse/racks')

        return result
      }}
    />
  )
}

export const ReleaseTrailerButton = ({ checkId, trailer }: { checkId: string; trailer: string }) => {
  const { pending, run } = useRun()

  return (
    <Button
      type='button'
      size='sm'
      variant='outline'
      disabled={pending}
      data-release-trailer={checkId}
      onClick={() => {
        if (!window.confirm(`Release trailer ${trailer} from the dock?`)) return
        run(() => releaseTrailer(checkId))
      }}
    >
      Release trailer
    </Button>
  )
}

export const ArchiveZoneButton = ({ zoneId, name }: { zoneId: string; name: string }) => {
  const { pending, run } = useRun()

  return (
    <Button
      type='button'
      size='sm'
      variant='outline'
      disabled={pending}
      data-archive-zone={zoneId}
      onClick={() => {
        if (!window.confirm(`Remove the zone "${name}"? Racks and docks in it stay, without a zone.`)) return
        run(() => archiveZone(zoneId))
      }}
    >
      Remove
    </Button>
  )
}

/** Open a corrective action for amber or red damage, or for an unsafe dock check. */
export const OpenCapaButton = ({
  subject,
  subjectId,
  defaultTitle,
  defaultSeverity = 'moderate',
  people,
  today
}: {
  subject: 'damage' | 'dock_check'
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
              onClick={() => {
                const values = { title, description, dueOn, ownerPersonnelId: owner, severity }

                run(() => (subject === 'damage' ? openDamageCapa(subjectId, values) : openDockCheckCapa(subjectId, values)))
              }}
            >
              {pending ? 'Opening...' : 'Open corrective action'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  )
}

/** Make a QR sticker for a rack or dock door. */
export const CreateWarehouseQrButton = ({ targetType, targetId }: { targetType: 'warehouse_rack' | 'warehouse_dock'; targetId: string }) => {
  const [mode, setMode] = useState('employee_number')
  const { pending, run } = useRun()

  return (
    <div className='flex flex-wrap items-end gap-2' data-create-qr={targetType}>
      <label className='flex flex-col gap-1 text-sm font-medium'>
        Who can use it
        <select name='accessMode' value={mode} onChange={event => setMode(event.target.value)} className={field}>
          <option value='employee_number'>Signed in, or anyone with an employee number</option>
          <option value='signed_in'>Signed-in users only</option>
        </select>
      </label>
      <Button type='button' size='sm' disabled={pending} data-create-qr-submit onClick={() => run(() => createWarehouseQr(targetType, targetId, mode))}>
        {pending ? 'Creating...' : 'Create QR code'}
      </Button>
    </div>
  )
}

/** "Can this load go here?" against the rack's posted capacities. */
export const LoadCheck = ({ beamCapacityLb, bayCapacityLb, blocked }: { beamCapacityLb: number | null; bayCapacityLb: number | null; blocked: string | null }) => {
  const [level, setLevel] = useState('')
  const [bay, setBay] = useState('')
  const levelLoad = numberOrNull(level)
  const bayLoad = numberOrNull(bay)
  const problems = levelLoad !== null ? loadFits({ beam_capacity_lb: beamCapacityLb, bay_capacity_lb: bayCapacityLb }, levelLoad, bayLoad ?? undefined) : []
  const verdict = levelLoad === null ? null : blocked ? 'blocked' : !beamCapacityLb ? 'unknown' : problems.length ? 'no' : 'yes'

  return (
    <div className='flex flex-col gap-3' data-load-check>
      <div className='grid gap-3 md:grid-cols-2'>
        <label className='flex flex-col gap-1 text-sm font-medium'>
          Load on one beam level (lb)
          <input name='levelLoad' inputMode='decimal' value={level} onChange={event => setLevel(event.target.value)} className={field} />
        </label>
        <label className='flex flex-col gap-1 text-sm font-medium'>
          Total in the bay (lb, optional)
          <input name='bayLoad' inputMode='decimal' value={bay} onChange={event => setBay(event.target.value)} className={field} />
        </label>
      </div>
      {verdict ? (
        <div data-load-verdict={verdict} className={'rounded-md border p-3 text-sm ' + (verdict === 'yes' ? 'text-success' : 'text-error')}>
          {verdict === 'yes' ? 'Fits the posted capacities.' : verdict === 'blocked' ? blocked : verdict === 'unknown' ? "The beam capacity isn't recorded, so the load can't be checked. Don't load it until the plaque is known." : null}
          {verdict === 'no' ? (
            <ul className='list-disc pl-5'>
              {problems.map(problem => (
                <li key={problem}>{problem}</li>
              ))}
            </ul>
          ) : null}
        </div>
      ) : null}
    </div>
  )
}
