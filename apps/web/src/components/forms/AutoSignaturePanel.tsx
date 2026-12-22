'use client'

import { useState, useTransition } from 'react'

import Link from 'next/link'

import { Button } from '@repo/ui/components/ui/button'

import { setAutoSignatureAction } from '@/app/(back)/forms/templates/[id]/autoSignActions'
import type { AutoSignatureState } from '@/lib/forgeFormAutoSign'

/**
 * A form's automatic EHS Director signature (Forge 1.0's "auto-apply my signature"). The director turns it on for their
 * own saved signature; anyone who manages forms can turn it off.
 */
const AutoSignaturePanel = ({ templateId, state, viewerUserId }: { templateId: string; state: AutoSignatureState; viewerUserId: string }) => {
  const [includeSupervisor, setIncludeSupervisor] = useState(state.setting?.includeSupervisor ?? false)
  const [error, setError] = useState<string | null>(null)
  const [busy, startTransition] = useTransition()
  const { setting } = state
  const mine = setting?.userId === viewerUserId

  const change = (on: boolean) => {
    setError(null)
    startTransition(async () => {
      const result = await setAutoSignatureAction(templateId, on, includeSupervisor)

      if (!result.ok) setError(result.error)
    })
  }

  return (
    <section className='bg-card mb-6 flex flex-col gap-3 rounded-lg border p-4' data-testid='auto-signature' data-on={setting ? 'true' : 'false'}>
      <div>
        <h2 className='font-semibold'>Automatic EHS Director signature</h2>
        <p className='text-textSecondary text-sm'>
          Once the employee signs, the form&apos;s EHS Director signature is signed with the director&apos;s saved signature, with their name and the
          date.
        </p>
      </div>

      {setting ? (
        <p className='text-sm' data-testid='auto-signature-status'>
          On: signs as <strong>{setting.name}</strong>
          {setting.includeSupervisor ? ', also as the Supervisor' : ''}, since {setting.enabledAt.slice(0, 10)}.
          {setting.working ? null : (
            <span className='mt-1 block text-red-700'>
              Not signing now: {setting.name} no longer signs as EHS Director for the whole company, or has no saved signature. The form waits for a signature
              instead.
            </span>
          )}
        </p>
      ) : (
        <p className='text-textSecondary text-sm' data-testid='auto-signature-status'>
          Off.
        </p>
      )}

      {state.canUseOwn ? (
        state.hasOwnSignature ? (
          <div className='flex flex-col gap-2'>
            <label className='flex items-center gap-2 text-sm'>
              <input type='checkbox' className='size-4' checked={includeSupervisor} disabled={busy} onChange={event => setIncludeSupervisor(event.target.checked)} />
              Also sign as the Supervisor
            </label>
            <div className='flex gap-2'>
              <Button type='button' disabled={busy} onClick={() => change(true)} data-testid='auto-signature-on'>
                {setting && mine ? 'Save' : setting ? 'Use my signature instead' : 'Sign automatically with my signature'}
              </Button>
              {setting ? (
                <Button type='button' variant='outline' disabled={busy} onClick={() => change(false)} data-testid='auto-signature-off'>
                  Turn off
                </Button>
              ) : null}
            </div>
          </div>
        ) : (
          <p className='text-sm'>
            <Link className='text-primary underline' href='/my-profile'>
              Save your signature on your profile
            </Link>{' '}
            to have this form sign with it.
          </p>
        )
      ) : setting ? (
        <div>
          <Button type='button' variant='outline' disabled={busy} onClick={() => change(false)} data-testid='auto-signature-off'>
            Turn off
          </Button>
        </div>
      ) : (
        <p className='text-textSecondary text-sm'>Only an EHS Director who signs for the whole company can turn this on.</p>
      )}

      {error ? (
        <p role='alert' className='text-sm text-red-700'>
          {error}
        </p>
      ) : null}
    </section>
  )
}

export default AutoSignaturePanel
