'use client'

import { useCallback, useEffect, useState } from 'react'

import { pushState, turnPushOffHere, turnPushOn, type PushBlock } from '@/lib/fieldOffline/push'

const WHY: Record<PushBlock, string> = {
  install: 'On an iPhone or iPad, notifications work only when Forge Field is on your home screen. In Safari, tap Share, then Add to Home Screen. Open Forge Field from there and turn them on here.',
  unsupported: 'This browser can’t show notifications from Forge Field.',
  denied: 'Notifications from Forge Field are blocked on this phone. Allow them in the browser’s or phone’s settings, then come back here.',
  update: 'Update the app first: tap Update at the top of the screen, or close every Forge Field window and open it again.',
  server: 'Notifications aren’t set up for Forge Field yet.',
  offline: 'Connect to the internet to change this.'
}

/**
 * Field slice F8b: push notifications on this phone, for this person in the open company. `publicKey` is the server's,
 * or null when the server has none, which leaves the switch off and says so.
 */
const FieldPushSwitch = ({ organizationId, userId, companyName, publicKey }: { organizationId: string; userId: string; companyName: string | null; publicKey: string | null }) => {
  const [on, setOn] = useState<boolean | null>(null)
  const [block, setBlock] = useState<PushBlock | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  const look = useCallback(async () => {
    const state = await pushState({ organizationId, userId }, publicKey).catch(() => ({ block: 'unsupported' as const }))

    setBlock('block' in state ? state.block : null)
    setOn('on' in state && state.on)
  }, [organizationId, userId, publicKey])

  useEffect(() => {
    void look()
    const again = () => void look()

    // The person may have changed the phone's settings, or be back online.
    window.addEventListener('focus', again)
    window.addEventListener('online', again)

    return () => {
      window.removeEventListener('focus', again)
      window.removeEventListener('online', again)
    }
  }, [look])

  const change = async () => {
    setBusy(true)
    setError('')

    try {
      const problem = on ? await turnPushOffHere({ organizationId, userId }) : await turnPushOn({ organizationId, userId }, publicKey!)

      if (problem) setError(problem)
      await look()
    } catch (failure) {
      console.error('[field] notifications', failure)
      setError('That did not work. Try again.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className='border-divider bg-backgroundPaper rounded-lg border px-4 py-3' data-testid='field-push'>
      <div className='flex min-h-11 items-center gap-3'>
        <span id='field-push-label' className='text-textPrimary flex-1 font-semibold'>
          Notifications on this phone
          {companyName ? <span className='text-textSecondary block text-sm font-normal'>For {companyName}</span> : null}
        </span>
        <button
          type='button'
          role='switch'
          aria-checked={Boolean(on)}
          aria-labelledby='field-push-label'
          aria-describedby='field-push-about'
          disabled={on === null || block !== null || busy}
          onClick={() => void change()}
          className={'relative flex h-11 w-14 shrink-0 items-center disabled:opacity-50'}
          data-testid='field-push-switch'
        >
          <span className={'block h-8 w-14 rounded-full transition-colors ' + (on ? 'bg-primary' : 'bg-slate-400')} />
          <span className={'absolute left-1 size-6 rounded-full bg-white transition-transform ' + (on ? 'translate-x-6' : '')} />
        </button>
      </div>
      <p id='field-push-about' className='text-textSecondary text-sm' data-testid='field-push-about'>
        {block ? WHY[block] : 'Emergency alerts, new work, messages and other alerts. They say only that there is something to read. They stop when you sign out.'}
      </p>
      {error ? (
        <p role='alert' className='mt-2 text-sm text-red-600'>
          {error}
        </p>
      ) : null}
    </div>
  )
}

export default FieldPushSwitch
