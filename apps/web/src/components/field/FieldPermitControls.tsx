'use client'

import { useState, useTransition } from 'react'

import { useRouter } from 'next/navigation'
import { Button } from '@repo/ui/components/ui/button'
import { Input } from '@repo/ui/components/ui/input'

import { approvePermit, closePermit, completePermitWork, issuePermit, recordPermitGasTest, resumePermit, signInEntrant, signOutEntrant } from '@/app/(back)/permits/workflowActions'
import OnlineOnly from '@/components/field/offline/OnlineOnly'

type Outcome = { error?: string; message?: string; passed?: boolean }

/** Runs one permit action and shows its answer in place. The desktop server actions re-check every right. */
const useRun = () => {
  const router = useRouter()
  const [pending, startTransition] = useTransition()
  const [outcome, setOutcome] = useState<{ tone: 'ok' | 'bad'; text: string } | null>(null)

  const run = (action: () => Promise<Outcome>) =>
    startTransition(async () => {
      const result = await action()

      if (result.error) setOutcome({ tone: 'bad', text: result.error })
      else setOutcome({ tone: result.passed === false ? 'bad' : 'ok', text: result.message || 'Done.' })
      router.refresh()
    })

  return { pending, outcome, run }
}

const OutcomeNote = ({ outcome }: { outcome: { tone: 'ok' | 'bad'; text: string } | null }) =>
  outcome ? (
    <p role={outcome.tone === 'bad' ? 'alert' : 'status'} className={'rounded-md p-3 text-sm font-semibold ' + (outcome.tone === 'bad' ? 'bg-red-50 text-red-800' : 'bg-green-50 text-green-800')} data-testid='field-permit-outcome'>
      {outcome.text}
    </p>
  ) : null

/** Field slice F4: record a gas test. A failing test on an active permit suspends it (S18's database rule). */
export const FieldGasTestForm = (props: { permitId: string; limits: string }) => (
  <OnlineOnly reason='gas_test'>
    <GasTestForm {...props} />
  </OnlineOnly>
)

const GasTestForm = ({ permitId, limits }: { permitId: string; limits: string }) => {
  const { pending, outcome, run } = useRun()
  const [values, setValues] = useState({ o2: '', lel: '', h2s: '', co: '', instrument: '', testPoint: '' })
  const [bump, setBump] = useState(false)

  const set = (key: keyof typeof values) => (event: React.ChangeEvent<HTMLInputElement>) => setValues({ ...values, [key]: event.target.value })

  const field = (key: 'o2' | 'lel' | 'h2s' | 'co', label: string) => (
    <label className='flex flex-col gap-1 text-sm font-semibold'>
      {label}
      <Input inputMode='decimal' className='h-12 text-lg' value={values[key]} onChange={set(key)} disabled={pending} name={`gas-${key}`} />
    </label>
  )

  return (
    <form
      className='flex flex-col gap-3'
      data-testid='field-gas-test'
      onSubmit={event => {
        event.preventDefault()
        run(async () => {
          const result = await recordPermitGasTest(permitId, { ...values, bumpTested: bump })

          if (!result.error) setValues({ ...values, o2: '', lel: '', h2s: '', co: '' })

          return result
        })
      }}
    >
      <div className='grid grid-cols-2 gap-3'>
        {field('o2', 'O₂ %')}
        {field('lel', 'LEL %')}
        {field('h2s', 'H₂S ppm')}
        {field('co', 'CO ppm')}
      </div>
      <p className='text-textSecondary text-xs'>Limits: {limits}</p>
      <div className='grid grid-cols-1 gap-3 sm:grid-cols-2'>
        <label className='flex flex-col gap-1 text-sm font-semibold'>
          Instrument
          <Input value={values.instrument} onChange={set('instrument')} disabled={pending} />
        </label>
        <label className='flex flex-col gap-1 text-sm font-semibold'>
          Test point
          <Input value={values.testPoint} onChange={set('testPoint')} disabled={pending} placeholder='e.g. Top, middle, bottom' />
        </label>
      </div>
      <label className='flex min-h-11 items-center gap-3 text-sm'>
        <input type='checkbox' className='size-5' checked={bump} onChange={event => setBump(event.target.checked)} disabled={pending} />
        The instrument was bump tested today
      </label>
      <OutcomeNote outcome={outcome} />
      <Button type='submit' size='lg' className='min-h-12' disabled={pending || ![values.o2, values.lel, values.h2s, values.co].some(Boolean)}>
        {pending ? 'Saving…' : 'Record gas test'}
      </Button>
    </form>
  )
}

/** Field slice F4: the confined space entry log. One button per entrant: sign in, or sign out when inside. */
export const FieldEntryLog = ({
  permitId,
  entrants,
  canSignIn,
  canSignOut
}: {
  permitId: string
  entrants: Array<{ id: string; name: string; inside: boolean; since: string | null }>
  canSignIn: boolean
  canSignOut: boolean
}) => {
  const { pending, outcome, run } = useRun()

  return (
    <OnlineOnly reason='permit'>
      <div className='flex flex-col gap-2' data-testid='field-entry-log'>
        <ul className='flex flex-col gap-2'>
          {entrants.map(person => (
            <li key={person.id} className='border-divider flex min-h-14 items-center gap-3 rounded-lg border p-3' data-entrant={person.name}>
              <div className='min-w-0 flex-1'>
                <p className='text-textPrimary font-semibold'>{person.name}</p>
                <p className={'text-xs ' + (person.inside ? 'font-semibold text-amber-700' : 'text-textSecondary')}>{person.inside ? `Inside since ${person.since}` : 'Outside'}</p>
              </div>
              {person.inside ? (
                canSignOut ? (
                  <Button type='button' variant='outline' className='min-h-11' disabled={pending} onClick={() => run(() => signOutEntrant(permitId, person.id))}>
                    Sign out
                  </Button>
                ) : null
              ) : canSignIn ? (
                <Button type='button' className='min-h-11' disabled={pending} onClick={() => run(() => signInEntrant(permitId, person.id))}>
                  Sign in
                </Button>
              ) : null}
            </li>
          ))}
        </ul>
        <OutcomeNote outcome={outcome} />
      </div>
    </OnlineOnly>
  )
}

/** Field slice F4: the workflow steps for people who hold them: approve, issue, resume, work complete, close. */
export const FieldPermitSteps = ({ permitId, steps }: { permitId: string; steps: { approve: boolean; issue: boolean; resume: boolean; completeWork: boolean; close: boolean } }) => {
  const { pending, outcome, run } = useRun()

  const buttons = [
    steps.approve && { key: 'approve', label: 'Approve', action: () => approvePermit(permitId) },
    steps.issue && { key: 'issue', label: 'Issue: work may start', action: () => issuePermit(permitId) },
    steps.resume && { key: 'resume', label: 'Resume work', action: () => resumePermit(permitId) },
    steps.completeWork && { key: 'complete', label: 'Work complete: start fire watch', action: () => completePermitWork(permitId) },
    steps.close && { key: 'close', label: 'Close the permit', action: () => closePermit(permitId) }
  ].filter(Boolean) as Array<{ key: string; label: string; action: () => Promise<Outcome> }>

  if (!buttons.length) return null

  return (
    <OnlineOnly reason='permit'>
      <div className='flex flex-col gap-2' data-testid='field-permit-steps'>
        {buttons.map(button => (
          <Button key={button.key} type='button' size='lg' variant={button.key === 'close' ? 'outline' : 'default'} className='min-h-12' disabled={pending} onClick={() => run(button.action)} data-permit-step={button.key}>
            {button.label}
          </Button>
        ))}
        <OutcomeNote outcome={outcome} />
      </div>
    </OnlineOnly>
  )
}
