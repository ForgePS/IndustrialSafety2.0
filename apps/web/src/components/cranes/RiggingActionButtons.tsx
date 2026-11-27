'use client'

import { useState, useTransition } from 'react'

import { useRouter } from 'next/navigation'
import { Button } from '@repo/ui/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@repo/ui/components/ui/dialog'
import { toast } from '@repo/ui/utils/toast'

import { recordRiggingInspection, setRiggingStatus } from '@/app/(back)/cranes/riggingActions'

const field = 'bg-background w-full rounded-md border px-3 py-2 text-sm'

type Step = 'inspect' | 'remove' | 'destroy' | null

/**
 * Port slice 20: a rigging item's actions: record an inspection (cranes.inspect; a fail removes it from service, a pass
 * can return a removed item after repair), remove from service and destroy (cranes.manage).
 */
const RiggingActionButtons = ({
  riggingId,
  status,
  criteria,
  canInspect,
  canManage,
  own,
  people,
  today,
  earliest
}: {
  riggingId: string
  status: string
  criteria: Record<string, string>
  canInspect: boolean
  canManage: boolean
  own: { id: string; name: string } | null
  people: { id: string; name: string }[]
  today: string
  earliest: string
}) => {
  const router = useRouter()
  const [pending, startTransition] = useTransition()
  const [open, setOpen] = useState<Step>(null)
  const [result, setResult] = useState<'pass' | 'fail'>('pass')
  const [findings, setFindings] = useState<string[]>([])
  const [notes, setNotes] = useState('')
  const [inspectedOn, setInspectedOn] = useState(today)
  const [inspectorId, setInspectorId] = useState(own?.id || '')
  const [inspectorName, setInspectorName] = useState('')
  const [returnToService, setReturnToService] = useState(false)
  const [reason, setReason] = useState('')

  if (status === 'destroyed') return null

  const start = (step: Step) => {
    setResult('pass')
    setFindings([])
    setNotes('')
    setInspectedOn(today)
    setInspectorId(own?.id || '')
    setInspectorName('')
    setReturnToService(false)
    setReason('')
    setOpen(step)
  }

  const run = (work: () => Promise<{ error?: string; message?: string }>) =>
    startTransition(async () => {
      const outcome = await work()

      if (outcome.error) return void toast('error', outcome.error)
      toast('success', outcome.message || 'Done.')
      setOpen(null)
      router.refresh()
    })

  const confirm = () => {
    if (open === 'inspect') {
      if (result === 'fail' && !findings.length && !notes.trim()) return void toast('error', 'Say what failed.')
      if (!inspectorId && !inspectorName.trim()) return void toast('error', 'Name the inspector.')
      run(() => recordRiggingInspection(riggingId, { result, findings, notes, inspectedOn, inspectorPersonnelId: inspectorId || null, inspectorName, returnToService }))
    } else if (open) {
      if (!reason.trim()) return void toast('error', 'Give a reason.')
      const action = open

      run(() => setRiggingStatus(riggingId, action, reason))
    }
  }

  const toggle = (key: string, checked: boolean) => {
    const next = checked ? [...findings, key] : findings.filter(item => item !== key)

    setFindings(next)
    if (next.length) setResult('fail')
  }

  return (
    <>
      {canInspect || canManage ? (
        <Button type='button' disabled={pending} data-rigging-action='inspect' onClick={() => start('inspect')}>
          Record inspection
        </Button>
      ) : null}
      {canManage && status === 'in_service' ? (
        <Button type='button' variant='destructive' disabled={pending} data-rigging-action='remove' onClick={() => start('remove')}>
          Remove from service
        </Button>
      ) : null}
      {canManage ? (
        <Button type='button' variant='outline' disabled={pending} data-rigging-action='destroy' onClick={() => start('destroy')}>
          Destroy
        </Button>
      ) : null}

      <Dialog open={Boolean(open)} onOpenChange={value => !value && !pending && setOpen(null)}>
        <DialogContent className='max-h-[90vh] max-w-lg overflow-y-auto' data-rigging-dialog={open || ''}>
          <DialogHeader>
            <DialogTitle>{open === 'inspect' ? 'Record an inspection' : open === 'remove' ? 'Remove from service' : 'Destroy this item'}</DialogTitle>
            <DialogDescription>
              {open === 'inspect'
                ? 'Any removal finding fails the inspection and removes the item from service.'
                : open === 'remove'
                  ? 'No one may use it until it passes an inspection after repair.'
                  : 'Destroyed gear is kept on record but can never be used or changed again.'}
            </DialogDescription>
          </DialogHeader>
          {open === 'inspect' ? (
            <div className='flex flex-col gap-3'>
              <div className='flex gap-4 text-sm'>
                <label className='flex items-center gap-2'>
                  <input type='radio' name='riggingResult' value='pass' checked={result === 'pass'} disabled={findings.length > 0} onChange={() => setResult('pass')} />
                  Pass
                </label>
                <label className='flex items-center gap-2'>
                  <input type='radio' name='riggingResult' value='fail' checked={result === 'fail'} onChange={() => setResult('fail')} />
                  Fail
                </label>
              </div>
              <fieldset className='flex flex-col gap-1 text-sm'>
                <legend className='mb-1 font-medium'>Removal criteria found</legend>
                {Object.entries(criteria).map(([key, label]) => (
                  <label key={key} className='flex items-start gap-2'>
                    <input type='checkbox' name='finding' value={key} className='mt-1' checked={findings.includes(key)} onChange={event => toggle(key, event.target.checked)} />
                    {label}
                  </label>
                ))}
              </fieldset>
              <div className='grid gap-3 md:grid-cols-2'>
                <label className='flex flex-col gap-1 text-sm font-medium'>
                  Inspector
                  {canManage ? (
                    <select name='inspector' value={inspectorId} onChange={event => setInspectorId(event.target.value)} className={field}>
                      <option value=''>Someone else (type the name)</option>
                      {people.map(person => (
                        <option key={person.id} value={person.id}>
                          {person.name}
                          {person.id === own?.id ? ' (you)' : ''}
                        </option>
                      ))}
                    </select>
                  ) : own ? (
                    <span className='py-2 font-normal'>{own.name}</span>
                  ) : null}
                  {!inspectorId ? (
                    <input name='inspectorName' aria-label='Inspector name' maxLength={200} value={inspectorName} placeholder='Inspector name' onChange={event => setInspectorName(event.target.value)} className={field} />
                  ) : null}
                </label>
                <label className='flex flex-col gap-1 text-sm font-medium'>
                  Date
                  <input name='inspectedOn' type='date' min={earliest} max={today} value={inspectedOn} onChange={event => setInspectedOn(event.target.value)} className={field} />
                </label>
              </div>
              <label className='flex flex-col gap-1 text-sm font-medium'>
                Notes
                <textarea name='inspectionNotes' rows={3} maxLength={4000} value={notes} onChange={event => setNotes(event.target.value)} className={field} />
              </label>
              {status === 'removed' && result === 'pass' ? (
                <label className='flex items-start gap-2 text-sm font-medium'>
                  <input type='checkbox' name='returnToService' className='mt-1' checked={returnToService} onChange={event => setReturnToService(event.target.checked)} />
                  Return to service: it was repaired and proof tested by the manufacturer or a qualified person (say how in the notes)
                </label>
              ) : null}
            </div>
          ) : (
            <label className='flex flex-col gap-1 text-sm font-medium'>
              Reason
              <textarea name='reason' rows={3} maxLength={1000} value={reason} onChange={event => setReason(event.target.value)} className={field} />
            </label>
          )}
          <DialogFooter>
            <Button type='button' variant='outline' disabled={pending} onClick={() => setOpen(null)}>
              Back
            </Button>
            <Button type='button' variant={open === 'inspect' ? 'default' : 'destructive'} disabled={pending} data-rigging-confirm onClick={confirm}>
              {pending ? 'Working...' : open === 'inspect' ? 'Save inspection' : open === 'remove' ? 'Remove from service' : 'Destroy'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  )
}

export default RiggingActionButtons
