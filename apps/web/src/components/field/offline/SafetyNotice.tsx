'use client'

import { TbAlertTriangle } from 'react-icons/tb'

import { useConnected } from '@/components/field/offline/hooks'
import { NOT_OUT_YET } from '@/lib/fieldOffline/rules'

/** Field slice F7b: something unsafe was found, and nobody else can see it yet. */
export const NotOutYet = ({ state, what }: { state: keyof typeof NOT_OUT_YET; what: string }) => (
  <p
    role={state === 'sent' ? undefined : 'alert'}
    className={'flex w-full items-start gap-3 rounded-lg p-4 text-left font-bold ' + (state === 'sent' ? 'border-2 border-red-600 text-red-700' : 'bg-red-700 text-white')}
    data-testid='field-not-out-yet'
    data-state={state}
  >
    <TbAlertTriangle className='mt-0.5 shrink-0 text-2xl' aria-hidden />
    <span>{NOT_OUT_YET[state](what)}</span>
  </p>
)

/** Beside the Submit button once a defect is marked and there is no connection. */
export const DefectOffline = ({ what }: { what: string }) => (useConnected() ? null : <NotOutYet state='before' what={what} />)

/** What happens to this form without a connection, and that it isn't kept until it is submitted. */
export const KeepOpen = ({ what }: { what: string }) => {
  const connected = useConnected()

  return (
    <p className='text-textSecondary text-sm' data-testid='field-keep-open'>
      {connected ? '' : `There is no connection. You can still submit ${what}: it is kept on this phone and sent when you’re back online. `}
      What you enter here is not kept until you submit it, so don’t close this screen before then.
    </p>
  )
}
