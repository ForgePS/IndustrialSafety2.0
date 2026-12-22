'use client'

import type { ReactNode } from 'react'

import { TbCloudOff } from 'react-icons/tb'

import { useConnected } from '@/components/field/offline/hooks'
import { ONLINE_ONLY, type OnlineOnlyKey } from '@/lib/fieldOffline/rules'

export const OnlineOnlyNote = ({ reason }: { reason: OnlineOnlyKey }) => (
  <p role='alert' className='flex items-start gap-3 rounded-lg border-2 border-amber-500 bg-amber-50 p-3 text-sm font-semibold text-amber-950' data-testid='field-online-only' data-reason={reason}>
    <TbCloudOff className='mt-0.5 shrink-0 text-xl' aria-hidden />
    <span>{ONLINE_ONLY[reason]}</span>
  </p>
)

/** Field slice F7a: controls that must reach the server while the person waits. Without a connection they are off, and say why. */
const OnlineOnly = ({ reason, children }: { reason: OnlineOnlyKey; children: ReactNode }) => {
  const connected = useConnected()

  return (
    <div className='flex flex-col gap-3'>
      {connected ? null : <OnlineOnlyNote reason={reason} />}
      <fieldset disabled={!connected} className={'min-w-0 ' + (connected ? '' : 'opacity-60')}>
        {children}
      </fieldset>
    </div>
  )
}

export default OnlineOnly
