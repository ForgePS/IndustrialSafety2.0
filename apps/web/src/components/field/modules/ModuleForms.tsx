'use client'

import type { ComponentProps, ReactNode } from 'react'
import { useState, useSyncExternalStore, useTransition } from 'react'

import { useRouter } from 'next/navigation'
import { Button } from '@repo/ui/components/ui/button'
import { toast } from '@repo/ui/utils/toast'

import { recordCraneInspection, reportCraneDefect } from '@/app/(back)/cranes/actions'
import { recordRiggingInspection } from '@/app/(back)/cranes/riggingActions'
import { recordMachineInspection, reportMachineDefect } from '@/app/(back)/machines/actions'
import { recordChangeover, recordStartupCheck, reportStop, resumeStop } from '@/app/(back)/manufacturing/actions'
import { inspectRack, offloadDamage, recordDockCheck, releaseTrailer, reportRackDamage } from '@/app/(back)/warehouse/actions'
import InspectionForm from '@/components/cranes/InspectionForm'
import MachineInspectionForm from '@/components/machines/MachineInspectionForm'
import ScanMachineDefectForm from '@/components/machines/ScanMachineDefectForm'
import ChangeoverForm from '@/components/manufacturing/ChangeoverForm'
import ReportStopForm from '@/components/manufacturing/ReportStopForm'
import StartupCheckForm from '@/components/manufacturing/StartupCheckForm'
import DockCheckForm from '@/components/warehouse/DockCheckForm'
import RackInspectionForm from '@/components/warehouse/RackInspectionForm'
import ReportDamageForm from '@/components/warehouse/ReportDamageForm'
import { sendOnline } from '@/lib/forgeFieldModuleRules'

/**
 * Field slice F8a: the modules' own check forms on a phone. Each one calls the same server action as the full site;
 * what is added here is a plain message when there is no connection (the answers stay on the screen) and controls big
 * enough for a thumb.
 */

type Result = { error?: string; message?: string }

const subscribe = (changed: () => void) => {
  window.addEventListener('online', changed)
  window.addEventListener('offline', changed)

  return () => {
    window.removeEventListener('online', changed)
    window.removeEventListener('offline', changed)
  }
}

const isOnline = () => navigator.onLine

const useSend = () => {
  const [problem, setProblem] = useState<string | null>(null)

  const send = async <R extends Result>(work: () => Promise<R>) => {
    setProblem(null)
    const result = await sendOnline(work, isOnline)

    if (result.error) setProblem(result.error)

    return result
  }

  return { problem, send }
}

// The forms are the full site's: this makes their fields, radios and buttons 44px or more, with 16px text (iOS zooms into anything smaller).
const TOUCH = [
  'flex flex-col gap-4 text-base',
  '[&_fieldset]:min-w-0 [&_input]:max-w-full [&_select]:max-w-full',
  '[&_label]:min-h-11 [&_label]:text-base',
  '[&_select]:min-h-12 [&_select]:text-base',
  '[&_textarea]:text-base',
  '[&_input]:min-h-12 [&_input]:text-base',
  '[&_input[type=radio]]:size-6 [&_input[type=radio]]:min-h-0 [&_input[type=radio]]:shrink-0',
  '[&_input[type=checkbox]]:size-6 [&_input[type=checkbox]]:min-h-0 [&_input[type=checkbox]]:shrink-0',
  '[&_button]:min-h-11 [&_button[type=submit]]:min-h-12 [&_button[type=submit]]:w-full [&_button[type=submit]]:text-base'
].join(' ')

const FormFrame = ({ problem, children }: { problem?: string | null; children: ReactNode }) => {
  const online = useSyncExternalStore(subscribe, isOnline, () => true)

  return (
    <div className={TOUCH} data-testid='field-module-form'>
      {online ? null : (
        <p role='status' className='rounded-lg border-2 border-amber-500 bg-amber-50 p-3 text-sm font-semibold text-amber-900 dark:bg-amber-950/30 dark:text-amber-200' data-testid='field-offline-note'>
          No connection. This check can only be sent online; keep this screen open and send it when you have a signal.
        </p>
      )}
      {children}
      {problem ? (
        <p role='alert' className='text-error rounded-lg border-2 border-red-600 p-3 text-sm font-semibold' data-testid='field-send-problem'>
          {problem}
        </p>
      ) : null}
    </div>
  )
}

type Without<T, K extends keyof T> = Omit<T, K>

// ---------------------------------------------------------------------------------------------------------------------
// Cranes and rigging
// ---------------------------------------------------------------------------------------------------------------------

export const FieldCraneInspection = (props: Without<ComponentProps<typeof InspectionForm>, 'submit' | 'doneHref' | 'kind'>) => {
  const { send } = useSend()

  return (
    <FormFrame>
      <InspectionForm {...props} kind='frequent' submit={input => send(() => recordCraneInspection(props.craneId, input))} doneHref={`/field/cranes/${props.craneId}?done={id}`} />
    </FormFrame>
  )
}

export const FieldCraneDefect = ({ craneId, criticalOutOfService }: { craneId: string; criticalOutOfService: boolean }) => {
  const { send } = useSend()

  return (
    <FormFrame>
      <ScanMachineDefectForm
        noun='crane'
        safeguards={[]}
        criticalOutOfService={criticalOutOfService}
        submit={input => send(() => reportCraneDefect(craneId, input))}
        doneHref={`/field/cranes/${craneId}`}
        doneLabel='Back to the crane'
      />
    </FormFrame>
  )
}

/** A rigging item's inspection: any removal finding fails it, and a fail removes it from service (slice 20). */
export const FieldRiggingInspection = ({ riggingId, criteria, own }: { riggingId: string; criteria: Record<string, string>; own: { id: string; name: string } | null }) => {
  const router = useRouter()
  const { problem, send } = useSend()
  const [pending, startTransition] = useTransition()
  const [result, setResult] = useState<'pass' | 'fail' | ''>('')
  const [findings, setFindings] = useState<string[]>([])
  const [name, setName] = useState('')
  const [notes, setNotes] = useState('')
  const [missing, setMissing] = useState<string | null>(null)
  const failed = findings.length > 0 || result === 'fail'

  return (
    <FormFrame problem={missing || problem}>
      <form
        className='flex flex-col gap-4'
        data-field-rigging-form
        onSubmit={event => {
          event.preventDefault()
          const found = !result && !findings.length ? 'Choose pass or fail.' : !own && !name.trim() ? 'Give your name.' : failed && !findings.length && !notes.trim() ? 'Say what failed.' : null

          setMissing(found)
          if (found) return
          startTransition(async () => {
            const sent = await send(() => recordRiggingInspection(riggingId, { result: failed ? 'fail' : 'pass', findings, notes, inspectorPersonnelId: own?.id || null, inspectorName: name }))

            if (sent.error) return
            router.push(`/field/cranes/rigging/${riggingId}?done=1`)
            router.refresh()
          })
        }}
      >
        <fieldset className='bg-backgroundPaper border-divider flex flex-col rounded-lg border p-4'>
          <legend className='px-1 font-bold'>Did you find any of these?</legend>
          {Object.entries(criteria).map(([key, label]) => (
            <label key={key} className='flex items-center gap-3 py-1'>
              <input
                type='checkbox'
                name='finding'
                value={key}
                checked={findings.includes(key)}
                onChange={event => setFindings(current => (event.target.checked ? [...current, key] : current.filter(item => item !== key)))}
              />
              {label}
            </label>
          ))}
        </fieldset>
        <fieldset className='flex gap-6'>
          <legend className='mb-1 font-bold'>Result</legend>
          <label className='flex items-center gap-2'>
            <input type='radio' name='riggingResult' value='pass' checked={!failed && result === 'pass'} disabled={findings.length > 0} onChange={() => setResult('pass')} />
            Pass
          </label>
          <label className='flex items-center gap-2'>
            <input type='radio' name='riggingResult' value='fail' checked={failed} onChange={() => setResult('fail')} />
            Fail
          </label>
        </fieldset>
        {failed ? <p className='text-error text-sm font-semibold'>This removes the item from service. Tag it and set it aside.</p> : null}
        {own ? (
          <p className='text-sm'>Inspector: {own.name}</p>
        ) : (
          <label className='flex flex-col gap-1 font-medium'>
            Your name
            <input name='inspectorName' value={name} maxLength={200} onChange={event => setName(event.target.value)} className='bg-background w-full rounded-md border px-3' />
          </label>
        )}
        <label className='flex flex-col gap-1 font-medium'>
          Notes
          <textarea name='notes' rows={3} value={notes} maxLength={4000} onChange={event => setNotes(event.target.value)} className='bg-background w-full rounded-md border px-3 py-2' />
        </label>
        <Button type='submit' disabled={pending}>
          {pending ? 'Saving...' : 'Save inspection'}
        </Button>
      </form>
    </FormFrame>
  )
}

// ---------------------------------------------------------------------------------------------------------------------
// Machines
// ---------------------------------------------------------------------------------------------------------------------

export const FieldMachineInspection = (props: Without<ComponentProps<typeof MachineInspectionForm>, 'submit' | 'doneHref' | 'kind'>) => {
  const { send } = useSend()

  return (
    <FormFrame>
      <MachineInspectionForm {...props} kind='pre_use' submit={input => send(() => recordMachineInspection(props.machineId, input))} doneHref={`/field/machines/${props.machineId}?done={id}`} />
    </FormFrame>
  )
}

export const FieldMachineDefect = ({ machineId, safeguards, criticalOutOfService }: { machineId: string; safeguards: { id: string; description: string }[]; criticalOutOfService: boolean }) => {
  const { send } = useSend()

  return (
    <FormFrame>
      <ScanMachineDefectForm
        safeguards={safeguards}
        criticalOutOfService={criticalOutOfService}
        submit={input => send(() => reportMachineDefect(machineId, input))}
        doneHref={`/field/machines/${machineId}`}
        doneLabel='Back to the machine'
      />
    </FormFrame>
  )
}

// ---------------------------------------------------------------------------------------------------------------------
// Warehouse
// ---------------------------------------------------------------------------------------------------------------------

export const FieldRackInspection = (props: Without<ComponentProps<typeof RackInspectionForm>, 'submit' | 'doneHref' | 'scanToken'>) => {
  const { problem, send } = useSend()

  return (
    <FormFrame problem={problem}>
      <RackInspectionForm {...props} submit={input => send(() => inspectRack(props.rackId, input))} doneHref={`/field/warehouse/racks/${props.rackId}?done={id}`} />
    </FormFrame>
  )
}

export const FieldRackDamage = (props: Without<ComponentProps<typeof ReportDamageForm>, 'submit' | 'doneHref' | 'scanToken'>) => {
  const { problem, send } = useSend()

  return (
    <FormFrame problem={problem}>
      <ReportDamageForm {...props} submit={row => send(() => reportRackDamage(props.rackId, row))} doneHref={`/field/warehouse/racks/${props.rackId}?damage={id}`} />
    </FormFrame>
  )
}

export const FieldDockCheck = (props: Without<ComponentProps<typeof DockCheckForm>, 'submit' | 'doneHref' | 'scanToken'>) => {
  const { problem, send } = useSend()

  return (
    <FormFrame problem={problem}>
      <DockCheckForm {...props} submit={values => send(() => recordDockCheck(props.dockId, values))} doneHref={`/field/warehouse/docks/${props.dockId}?done={id}`} />
    </FormFrame>
  )
}

// ---------------------------------------------------------------------------------------------------------------------
// Manufacturing
// ---------------------------------------------------------------------------------------------------------------------

export const FieldStartupCheck = (props: Without<ComponentProps<typeof StartupCheckForm>, 'submit' | 'doneHref' | 'scanToken'>) => {
  const { problem, send } = useSend()

  return (
    <FormFrame problem={problem}>
      <StartupCheckForm {...props} submit={values => send(() => recordStartupCheck(props.lineId, values))} doneHref={`/field/manufacturing/${props.lineId}?check={id}`} />
    </FormFrame>
  )
}

export const FieldReportStop = (props: Without<ComponentProps<typeof ReportStopForm>, 'submit' | 'doneHref' | 'scanToken' | 'needsName'>) => {
  const { problem, send } = useSend()

  return (
    <FormFrame problem={problem}>
      <ReportStopForm {...props} submit={input => send(() => reportStop(props.lineId, input))} doneHref={`/field/manufacturing/${props.lineId}?stop={id}`} />
    </FormFrame>
  )
}

export const FieldChangeover = (props: Without<ComponentProps<typeof ChangeoverForm>, 'submit' | 'doneHref'>) => {
  const { problem, send } = useSend()

  return (
    <FormFrame problem={problem}>
      <ChangeoverForm {...props} submit={values => send(() => recordChangeover(props.lineId, values))} doneHref={`/field/manufacturing/${props.lineId}`} />
    </FormFrame>
  )
}

// ---------------------------------------------------------------------------------------------------------------------
// One-tap actions
// ---------------------------------------------------------------------------------------------------------------------

/** A button that opens the question under it, with a note when the action takes one, then runs the module's action. */
const ConfirmAction = ({
  name,
  label,
  question,
  noteLabel,
  noteRequired = false,
  work
}: {
  name: string
  label: string
  question: string
  noteLabel?: string
  noteRequired?: boolean
  work: (note: string) => Promise<Result>
}) => {
  const router = useRouter()
  const { problem, send } = useSend()
  const [pending, startTransition] = useTransition()
  const [open, setOpen] = useState(false)
  const [note, setNote] = useState('')
  const [missing, setMissing] = useState<string | null>(null)

  if (!open) {
    return (
      <Button type='button' variant='outline' className='min-h-12 w-full text-base' data-field-action-button={name} onClick={() => setOpen(true)}>
        {label}
      </Button>
    )
  }

  return (
    <FormFrame problem={missing || problem}>
      <div className='border-divider flex flex-col gap-3 rounded-lg border p-3' data-field-confirm={name}>
        <p className='text-sm font-semibold'>{question}</p>
        {noteLabel ? (
          <label className='flex flex-col gap-1 font-medium'>
            {noteLabel}
            {noteRequired ? '' : ' (optional)'}
            <textarea name='note' rows={3} value={note} maxLength={1000} onChange={event => setNote(event.target.value)} className='bg-background w-full rounded-md border px-3 py-2' />
          </label>
        ) : null}
        <div className='flex gap-3'>
          <Button type='button' variant='outline' className='flex-1' disabled={pending} onClick={() => setOpen(false)}>
            Back
          </Button>
          <Button
            type='button'
            className='flex-1'
            disabled={pending}
            data-field-confirm-button={name}
            onClick={() => {
              const found = noteRequired && !note.trim() ? 'Fill in the note first.' : null

              setMissing(found)
              if (found) return
              startTransition(async () => {
                const result = await send(() => work(note))

                if (result.error) return
                toast('success', ('message' in result && result.message) || 'Done.')
                setOpen(false)
                router.refresh()
              })
            }}
          >
            {pending ? 'Saving...' : label}
          </Button>
        </div>
      </div>
    </FormFrame>
  )
}

export const FieldOffload = ({ damageId }: { damageId: string }) => (
  <ConfirmAction
    name='offload'
    label='Mark offloaded'
    question='Red damage: the bays it carries must be unloaded and fenced off until the repair. Has that been done?'
    noteLabel='What was done'
    work={note => offloadDamage(damageId, note)}
  />
)

export const FieldReleaseTrailer = ({ checkId, trailer }: { checkId: string; trailer: string }) => (
  <ConfirmAction name='release' label='Release trailer' question={`Release trailer ${trailer} from the dock?`} work={() => releaseTrailer(checkId)} />
)

export const FieldResumeStop = ({ stopId, holds }: { stopId: string; holds: boolean }) => (
  <ConfirmAction
    name='resume'
    label={holds ? 'Release the line' : 'Resume the line'}
    question={holds ? 'This stop holds the line. Release it only once the hazard is controlled.' : 'Say what was done before the line restarts.'}
    noteLabel='What was done before the restart'
    noteRequired
    work={note => resumeStop(stopId, note)}
  />
)
