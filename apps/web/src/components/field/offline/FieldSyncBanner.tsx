'use client'

import Link from 'next/link'
import { TbAlertTriangle, TbCloudOff, TbCloudUpload, TbRefresh } from 'react-icons/tb'

import { useAppUpdate } from '@/components/field/offline/useAppUpdate'
import { useConnected, useQueue } from '@/components/field/offline/hooks'
import { useSending } from '@/components/field/offline/useSending'
import { FIELD_UNSENT_PATH, queueSummary, type OfflineScope } from '@/lib/fieldOffline/rules'

const items = (count: number) => `${count} ${count === 1 ? 'item' : 'items'}`
const row = 'flex min-h-12 flex-wrap items-center gap-x-3 gap-y-1 px-4 py-2 text-sm font-semibold'

/**
 * Field slice F7a: the strip under the top bar. Nothing when all is well; otherwise what is waiting to send, what the
 * server refused, that there is no connection, or that a new version is ready.
 */
const FieldSyncBanner = ({ organizationId, userId, offlinePage = false }: OfflineScope & { offlinePage?: boolean }) => {
  const connected = useConnected()
  const queue = useQueue({ organizationId, userId })
  const { total, rejected, waiting } = queueSummary(queue || [])
  const { status, sending, sendNow } = useSending({ organizationId, userId }, waiting)
  const { ready, update } = useAppUpdate(!offlinePage)

  const reason = status === 'signed_out' ? ' Sign in again to send.' : status === 'other_person' ? ' Someone else is signed in now, or another company is open.' : !connected ? ' It is sent when you’re back online.' : ''

  return (
    <div className='mx-auto flex max-w-3xl flex-col' aria-live='polite' data-testid='field-sync' data-connected={connected} data-waiting={waiting} data-rejected={rejected}>
      {ready ? (
        <div className={row + ' bg-sky-100 text-sky-950'} data-testid='field-update'>
          <TbRefresh className='shrink-0 text-xl' aria-hidden />
          <span className='flex-1'>A new version is ready.{total ? ' Your unsent work stays on this phone.' : ''}</span>
          <button type='button' className='min-h-11 underline' onClick={update}>
            Update
          </button>
        </div>
      ) : null}

      {!connected && !waiting && !offlinePage ? (
        <div className={row + ' bg-slate-200 text-slate-900'} data-testid='field-no-connection'>
          <TbCloudOff className='shrink-0 text-xl' aria-hidden />
          <span className='flex-1'>No connection. Forms, inspections, vehicle and forklift checks, supply requests, and hazard, observation and equipment reports still work.</span>
        </div>
      ) : null}

      {rejected ? (
        <Link href={FIELD_UNSENT_PATH} className={row + ' bg-red-700 text-white'} data-testid='field-rejected'>
          <TbAlertTriangle className='shrink-0 text-xl' aria-hidden />
          <span className='flex-1'>{items(rejected)} not accepted. Nothing is lost.</span>
          <span className='underline'>Fix</span>
        </Link>
      ) : null}

      {waiting ? (
        <div className={row + ' bg-amber-100 text-amber-950'} data-testid='field-pending'>
          <TbCloudUpload className='shrink-0 text-xl' aria-hidden />
          <Link href={FIELD_UNSENT_PATH} className='flex min-h-11 flex-1 items-center'>
            <span>
              <span className='underline'>{items(waiting)} waiting to send.</span>
              {reason}
            </span>
          </Link>
          {connected ? (
            <button type='button' className='min-h-11 underline disabled:no-underline disabled:opacity-70' disabled={sending} onClick={() => void sendNow()}>
              {sending ? 'Sending…' : 'Send now'}
            </button>
          ) : null}
        </div>
      ) : null}
    </div>
  )
}

export default FieldSyncBanner
