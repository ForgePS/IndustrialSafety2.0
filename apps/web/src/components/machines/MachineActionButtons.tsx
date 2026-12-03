'use client'

import { useState, useTransition } from 'react'

import { useRouter } from 'next/navigation'
import { Button } from '@repo/ui/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@repo/ui/components/ui/dialog'
import { toast } from '@repo/ui/utils/toast'

import { openHazardCapa } from '@/app/(back)/machines/assessmentActions'
import { openDefectCapa, reportMachineDefect, resolveMachineDefect, returnMachineToService, takeMachineOutOfService } from '@/app/(back)/machines/actions'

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

type Step = 'out' | 'return' | null

/** Port slice 21: out of service / return to service (manage), each with a dialog. */
export const MachineServiceButtons = ({ machineId, status, canManage, openCritical }: { machineId: string; status: string; canManage: boolean; openCritical: number }) => {
  const [open, setOpen] = useState<Step>(null)
  const [reason, setReason] = useState('')
  const { pending, run } = useRun(() => setOpen(null))

  if (status === 'retired' || !canManage) return null

  const start = (step: Step) => {
    setReason('')
    setOpen(step)
  }

  return (
    <>
      {status !== 'out_of_service' ? (
        <Button type='button' variant='destructive' disabled={pending} data-machine-action='out' onClick={() => start('out')}>
          Take out of service
        </Button>
      ) : (
        <Button type='button' disabled={pending} data-machine-action='return' onClick={() => start('return')}>
          Return to service
        </Button>
      )}
      <Dialog open={Boolean(open)} onOpenChange={value => !value && !pending && setOpen(null)}>
        <DialogContent className='max-w-md' data-machine-dialog={open || ''}>
          <DialogHeader>
            <DialogTitle>{open === 'out' ? 'Take the machine out of service' : 'Return the machine to service'}</DialogTitle>
            <DialogDescription>
              {open === 'out'
                ? 'No one may use it until it is returned to service.'
                : openCritical
                  ? `There ${openCritical === 1 ? 'is an open critical defect' : `are ${openCritical} open critical defects`}. Close ${openCritical === 1 ? 'it' : 'them'} as repaired first.`
                  : 'Confirm the guards are in place and the machine is safe to use.'}
            </DialogDescription>
          </DialogHeader>
          <label className='flex flex-col gap-1 text-sm font-medium'>
            {open === 'out' ? 'Why is it out of service?' : 'Note (optional)'}
            <textarea name='reason' rows={3} value={reason} maxLength={open === 'out' ? 500 : 2000} onChange={event => setReason(event.target.value)} className={field} />
          </label>
          <DialogFooter>
            <Button type='button' variant='outline' disabled={pending} onClick={() => setOpen(null)}>
              Back
            </Button>
            <Button
              type='button'
              variant={open === 'out' ? 'destructive' : 'default'}
              disabled={pending}
              data-machine-confirm
              onClick={() => {
                if (open === 'out') {
                  if (!reason.trim()) return void toast('error', 'Say why the machine is out of service.')
                  run(() => takeMachineOutOfService(machineId, reason))
                } else run(() => returnMachineToService(machineId, reason))
              }}
            >
              {pending ? 'Working...' : open === 'out' ? 'Take out of service' : 'Return to service'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  )
}

export type ReportableMachine = { id: string; name: string; safeguards: { id: string; description: string }[] }

/** Port slice 21: report a defect on a machine (or one of its safeguards). A safeguard defect is always critical. */
export const ReportDefectButton = ({ machines, label: buttonLabel = 'Report a defect' }: { machines: ReportableMachine[]; label?: string }) => {
  const [open, setOpen] = useState(false)
  const [machineId, setMachineId] = useState(machines.length === 1 ? machines[0].id : '')
  const [safeguardId, setSafeguardId] = useState('')
  const [label, setLabel] = useState('')
  const [description, setDescription] = useState('')
  const [critical, setCritical] = useState(true)
  const { pending, run } = useRun(() => setOpen(false))
  const machine = machines.find(item => item.id === machineId)

  if (!machines.length) return null

  return (
    <>
      <Button
        type='button'
        variant='outline'
        disabled={pending}
        data-machine-action='defect'
        onClick={() => {
          setMachineId(machines.length === 1 ? machines[0].id : '')
          setSafeguardId('')
          setLabel('')
          setDescription('')
          setCritical(true)
          setOpen(true)
        }}
      >
        {buttonLabel}
      </Button>
      <Dialog open={open} onOpenChange={value => !value && !pending && setOpen(false)}>
        <DialogContent className='max-w-md' data-machine-dialog='defect'>
          <DialogHeader>
            <DialogTitle>Report a defect</DialogTitle>
            <DialogDescription>A critical defect, or any problem with a safeguard, takes the machine out of service until it is repaired.</DialogDescription>
          </DialogHeader>
          <div className='flex flex-col gap-3'>
            {machines.length > 1 ? (
              <label className='flex flex-col gap-1 text-sm font-medium'>
                Machine
                <select
                  name='defectMachine'
                  value={machineId}
                  onChange={event => {
                    setMachineId(event.target.value)
                    setSafeguardId('')
                  }}
                  className={field}
                >
                  <option value=''>Pick the machine</option>
                  {machines.map(item => (
                    <option key={item.id} value={item.id}>
                      {item.name}
                    </option>
                  ))}
                </select>
              </label>
            ) : null}
            {machine?.safeguards.length ? (
              <label className='flex flex-col gap-1 text-sm font-medium'>
                Safeguard (if a safeguard is the problem)
                <select name='defectSafeguard' value={safeguardId} onChange={event => setSafeguardId(event.target.value)} className={field}>
                  <option value=''>Not a safeguard</option>
                  {machine.safeguards.map(guard => (
                    <option key={guard.id} value={guard.id}>
                      {guard.description}
                    </option>
                  ))}
                </select>
              </label>
            ) : null}
            {!safeguardId ? (
              <label className='flex flex-col gap-1 text-sm font-medium'>
                What is wrong
                <input name='defectLabel' value={label} maxLength={300} onChange={event => setLabel(event.target.value)} placeholder='For example "Belt guard cracked"' className={field} />
              </label>
            ) : null}
            <label className='flex flex-col gap-1 text-sm font-medium'>
              Describe the defect
              <textarea name='defectDescription' rows={3} value={description} maxLength={4000} onChange={event => setDescription(event.target.value)} className={field} />
            </label>
            <label className='flex items-center gap-2 text-sm font-medium'>
              <input type='checkbox' name='defectCritical' checked={critical || Boolean(safeguardId)} disabled={Boolean(safeguardId)} onChange={event => setCritical(event.target.checked)} />
              Critical: a safety hazard
            </label>
          </div>
          <DialogFooter>
            <Button type='button' variant='outline' disabled={pending} onClick={() => setOpen(false)}>
              Back
            </Button>
            <Button
              type='button'
              disabled={pending}
              data-machine-confirm
              onClick={() => {
                if (!machineId) return void toast('error', 'Pick the machine.')
                run(() => reportMachineDefect(machineId, { label, description, critical, safeguardId: safeguardId || null }))
              }}
            >
              {pending ? 'Working...' : 'Report defect'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  )
}

/** Port slice 21: close a machine defect as repaired (optionally recorded as maintenance) or as not a defect. */
export const MachineDefectCloseButton = ({ defectId, label }: { defectId: string; label: string }) => {
  const [open, setOpen] = useState(false)
  const [status, setStatus] = useState<'repaired' | 'not_a_defect'>('repaired')
  const [note, setNote] = useState('')
  const [recordRepair, setRecordRepair] = useState(true)
  const { pending, run } = useRun(() => setOpen(false))

  return (
    <>
      <Button
        type='button'
        size='sm'
        variant='outline'
        disabled={pending}
        data-defect-close={defectId}
        onClick={() => {
          setStatus('repaired')
          setNote('')
          setRecordRepair(true)
          setOpen(true)
        }}
      >
        Close
      </Button>
      <Dialog open={open} onOpenChange={value => !value && !pending && setOpen(false)}>
        <DialogContent className='max-w-md' data-defect-dialog>
          <DialogHeader>
            <DialogTitle>Close the defect</DialogTitle>
            <DialogDescription>{label}</DialogDescription>
          </DialogHeader>
          <div className='flex flex-col gap-3'>
            <div className='flex flex-col gap-1 text-sm'>
              <label className='flex items-center gap-2'>
                <input type='radio' name='defectStatus' value='repaired' checked={status === 'repaired'} onChange={() => setStatus('repaired')} />
                Repaired
              </label>
              <label className='flex items-center gap-2'>
                <input type='radio' name='defectStatus' value='not_a_defect' checked={status === 'not_a_defect'} onChange={() => setStatus('not_a_defect')} />
                Not a defect
              </label>
            </div>
            <label className='flex flex-col gap-1 text-sm font-medium'>
              {status === 'repaired' ? 'What was repaired?' : 'Why is this not a defect?'}
              <textarea name='resolutionNote' rows={3} value={note} maxLength={4000} onChange={event => setNote(event.target.value)} className={field} />
            </label>
            {status === 'repaired' ? (
              <label className='flex items-center gap-2 text-sm font-medium'>
                <input type='checkbox' name='recordRepair' checked={recordRepair} onChange={event => setRecordRepair(event.target.checked)} />
                Record the repair as maintenance on the equipment
              </label>
            ) : null}
          </div>
          <DialogFooter>
            <Button type='button' variant='outline' disabled={pending} onClick={() => setOpen(false)}>
              Back
            </Button>
            <Button
              type='button'
              disabled={pending}
              data-defect-confirm
              onClick={() => {
                if (!note.trim()) return void toast('error', status === 'repaired' ? 'Say what was repaired.' : 'Say why this is not a defect.')
                run(() => resolveMachineDefect(defectId, { status, note, recordRepair }))
              }}
            >
              {pending ? 'Working...' : 'Close defect'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  )
}

/** Port slice 21: open a corrective action for a defect or an assessed hazard (once; the row keeps its id). */
export const OpenCapaButton = ({
  subject,
  subjectId,
  defaultTitle,
  defaultSeverity = 'moderate',
  people,
  today,
  disabledReason
}: {
  subject: 'defect' | 'hazard'
  subjectId: string
  defaultTitle: string
  defaultSeverity?: string
  people: { id: string; name: string }[]
  today: string
  disabledReason?: string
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
          if (disabledReason) return void toast('error', disabledReason)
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
              data-capa-confirm
              onClick={() => {
                const values = { title, description, dueOn, ownerPersonnelId: owner, severity }

                run(() => (subject === 'defect' ? openDefectCapa(subjectId, values) : openHazardCapa(subjectId, values)))
              }}
            >
              {pending ? 'Working...' : 'Open corrective action'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  )
}
