'use client'

import type { ReactNode } from 'react'

import Link from 'next/link'
import { TbAlertTriangle, TbCircleCheck, TbCloudUpload } from 'react-icons/tb'

import { useConnected, useQueue } from '@/components/field/offline/hooks'
import { NotOutYet } from '@/components/field/offline/SafetyNotice'
import { FIELD_UNSENT_PATH, isBlocked, type OfflineScope } from '@/lib/fieldOffline/rules'

/**
 * Field slice F7a: after sending something that is still on the phone. Follows it until it has arrived or been refused.
 * `unsafe` names what must not be used, when it reports a defect or a hazard (F7b).
 */
const QueuedNotice = ({ person, id, what, sent, unsafe }: { person: OfflineScope; id: string; what: string; sent?: ReactNode; unsafe?: string | null }) => {
  const connected = useConnected()
  const queue = useQueue(person)
  const item = queue?.find(entry => entry.id === id)
  const state = !queue ? 'waiting' : !item ? 'sent' : item.state === 'rejected' || isBlocked(item, queue) ? 'rejected' : 'waiting'
  const Icon = state === 'sent' ? TbCircleCheck : state === 'rejected' ? TbAlertTriangle : TbCloudUpload

  return (
    <div className='flex flex-col items-center gap-4 py-6 text-center' role='status' data-testid='field-queued' data-state={state}>
      <Icon className={'text-6xl ' + (state === 'sent' ? 'text-green-700' : state === 'rejected' ? 'text-red-700' : 'text-amber-600')} aria-hidden />
      <h2 className='text-textPrimary text-2xl font-extrabold'>{state === 'sent' ? 'Sent' : state === 'rejected' ? 'Not accepted yet' : 'Kept on this phone'}</h2>
      {unsafe ? <NotOutYet state={state} what={unsafe} /> : null}
      <p className='text-textSecondary'>
        {state === 'sent'
          ? `${what} has arrived.`
          : state === 'rejected'
            ? item?.error || 'Something sent before it was refused. Fix that first, then this is sent.'
            : `${what} has not been sent yet. ${connected ? 'It is still on its way.' : 'It is sent by itself when you’re back online.'} Open this app again if you close it.`}
      </p>
      {state === 'sent' ? sent : null}
      {state === 'sent' ? null : (
        <Link href={FIELD_UNSENT_PATH} className={state === 'rejected' ? 'bg-primary flex min-h-12 w-full items-center justify-center rounded-lg px-4 font-bold text-white' : 'text-primary min-h-11 py-2 font-semibold'}>
          {state === 'rejected' ? 'See what to fix' : 'See what is waiting'}
        </Link>
      )}
      <Link href='/field' className='border-divider text-textPrimary flex min-h-12 w-full items-center justify-center rounded-lg border px-4 font-bold'>
        Back to Home
      </Link>
    </div>
  )
}

export default QueuedNotice
