'use client'

import { useEffect, useRef, useState, useTransition } from 'react'

import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { Button } from '@repo/ui/components/ui/button'
import { toast } from '@repo/ui/utils/toast'

import type { AnnouncePreview } from '@/app/(back)/messaging/announcements/actions'
import {
  announcementSeen,
  cancelAnnouncement,
  previewAnnouncement,
  scheduleAnnouncement,
  sendAnnouncement,
  unscheduleAnnouncement
} from '@/app/(back)/messaging/announcements/actions'
import { count, field } from '@/components/messaging/format'
import { useRun } from '@/components/messaging/useRun'

/**
 * Port slice 26: marks an announcement read when a recipient opens it. This runs in the browser, so a link that only
 * prefetches the page doesn't mark it read.
 */
export const AnnouncementSeen = ({ id, unread, needsAck }: { id: string; unread: boolean; needsAck: boolean }) => {
  const router = useRouter()
  const { pending, run } = useRun()
  const done = useRef(false)

  useEffect(() => {
    if (done.current) return
    done.current = true

    void announcementSeen(id, false)
      .then(result => {
        if (!result.error && unread) router.refresh()
      })
      .catch(() => {})
  }, [id, unread, router])

  return needsAck ? (
    <div>
      <Button type='button' disabled={pending} onClick={() => run(() => announcementSeen(id, true))} data-announcement-acknowledge>
        {pending ? 'Saving...' : 'Acknowledge'}
      </Button>
    </div>
  ) : null
}

/** Port slice 26: check who a saved announcement reaches, then send, schedule or cancel it. */
export const AnnouncementControls = ({ id, status, version, timeZone }: { id: string; status: 'draft' | 'scheduled'; version: string; timeZone: string }) => {
  const { pending, run } = useRun()
  const [checking, startCheck] = useTransition()
  const [preview, setPreview] = useState<AnnouncePreview | null>(null)
  const [confirming, setConfirming] = useState<'send' | 'schedule' | 'cancel' | null>(null)
  const [at, setAt] = useState('')
  const busy = pending || checking

  // Only a check of the version on this page counts.
  const checked = preview?.version === version ? preview : null

  const check = () =>
    startCheck(async () => {
      setConfirming(null)
      const result = await previewAnnouncement(id).catch((): AnnouncePreview => ({ error: 'That did not work. Try again.' }))

      if (!result.error && result.version !== version) toast('error', 'The announcement changed. Reload the page.')
      setPreview(result)
    })

  const reach = checked ? `${count(checked.people || 0, 'person', 'people')}${checked.texts ? ` and text ${count(checked.texts, 'phone')}` : ''}` : ''

  const confirm = () => {
    const work =
      confirming === 'send' ? () => sendAnnouncement(id, version) : confirming === 'schedule' ? () => scheduleAnnouncement(id, version, at) : () => cancelAnnouncement(id, version)

    run(work, () => setConfirming(null))
  }

  return (
    <div className='flex min-w-0 flex-col gap-4 rounded-md border p-4' data-announcement-controls={status}>
      <div className='flex flex-wrap gap-2'>
        <Button type='button' variant='outline' disabled={busy} onClick={check} data-announcement-preview-button>
          {checking ? 'Checking...' : 'Check who it reaches'}
        </Button>
        <Button asChild variant='outline'>
          <Link href={`/messaging/announcements/${id}/edit`}>Edit</Link>
        </Button>
        {status === 'scheduled' ? (
          <Button type='button' variant='outline' disabled={busy} onClick={() => run(() => unscheduleAnnouncement(id, version))} data-announcement-action='unschedule'>
            Unschedule
          </Button>
        ) : null}
        <Button type='button' variant='outline' disabled={busy} onClick={() => setConfirming('cancel')} data-announcement-action='cancel'>
          Cancel announcement
        </Button>
      </div>
      {preview?.error ? (
        <p className='text-error text-sm' data-announcement-problem>
          {preview.error}
        </p>
      ) : null}
      {checked ? (
        <div className='flex flex-col gap-2 text-sm' data-announcement-preview={checked.people} data-announcement-preview-texts={checked.texts}>
          <p>
            {count(checked.people || 0, 'person', 'people')} will get it in Forge
            {checked.sample?.length ? `: ${checked.sample.join(', ')}${(checked.people || 0) > checked.sample.length ? ', ...' : ''}` : ''}.
          </p>
          {checked.smsState ? (
            <p>
              {checked.smsState === 'on'
                ? `${count(checked.texts || 0, 'phone')} will get a text, with or without a Forge account. This is everyone in the audience who agreed to company announcements by text.`
                : "No texts will be sent: they are turned off, or there's no text provider."}
            </p>
          ) : null}
          {checked.excluded?.map(item => (
            <p key={item.reason} className='text-textSecondary' data-announcement-excluded={item.reason}>
              {item.count} not reached in Forge or by email: {item.label.toLowerCase()} ({item.names.join(', ')}
              {item.count > item.names.length ? ', ...' : ''})
            </p>
          ))}
          <div className='flex flex-wrap items-end gap-3'>
            <Button type='button' disabled={busy} onClick={() => setConfirming('send')} data-announcement-action='send'>
              Send now
            </Button>
            {status === 'draft' ? (
              <>
                <label className='flex min-w-0 flex-col gap-1 text-sm font-medium'>
                  Or send at ({timeZone})
                  <input
                    type='datetime-local'
                    name='scheduledFor'
                    value={at}
                    onChange={event => {
                      setAt(event.target.value)
                      setConfirming(null)
                    }}
                    className={field}
                  />
                </label>
                <Button type='button' variant='outline' disabled={busy || !at} onClick={() => setConfirming('schedule')} data-announcement-action='schedule'>
                  Schedule
                </Button>
              </>
            ) : null}
          </div>
        </div>
      ) : (
        <p className='text-textSecondary text-xs'>Check who it reaches before sending or scheduling.</p>
      )}
      {confirming ? (
        <div className='flex flex-wrap items-center gap-3 border-t pt-4' data-announcement-confirming={confirming}>
          <span className='text-sm font-semibold'>
            {confirming === 'send'
              ? `Send this to ${reach} now?`
              : confirming === 'schedule'
                ? `Schedule this for ${at.replace('T', ' ')}? The audience is worked out again when it is sent.`
                : 'Cancel this announcement? It can never be sent.'}
          </span>
          <Button type='button' variant={confirming === 'cancel' ? 'destructive' : 'default'} disabled={busy} onClick={confirm} data-announcement-confirm>
            {pending ? 'Working...' : confirming === 'send' ? 'Yes, send it' : confirming === 'schedule' ? 'Yes, schedule it' : 'Yes, cancel it'}
          </Button>
          <Button type='button' variant='outline' disabled={busy} onClick={() => setConfirming(null)}>
            Not yet
          </Button>
        </div>
      ) : null}
    </div>
  )
}
