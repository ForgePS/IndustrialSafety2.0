'use client'

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'

import { useRouter } from 'next/navigation'
import { Button } from '@repo/ui/components/ui/button'
import { toast } from '@repo/ui/utils/toast'

import { markThreadRead, removeMessage, sendMessage, threadOpened } from '@/app/(back)/messaging/actions'
import type { Draft } from '@/components/messaging/ThreadComposer'
import ThreadComposer, { EMPTY_DRAFT } from '@/components/messaging/ThreadComposer'
import ThreadControls from '@/components/messaging/ThreadControls'
import ThreadMessages from '@/components/messaging/ThreadMessages'
import { useThread } from '@/components/messaging/useThread'
import { threadTitle } from '@/lib/forgeMessagingRules'
import type { ThreadMessage, ThreadView } from '@/lib/forgeMessagingServer'

/** A message on its way. Its key never changes, so trying again can't send it twice. */
type Outgoing = { key: string; draft: Draft; state: 'sending' | 'sent' | 'failed'; seq?: number; error?: string; rejected?: boolean }

/** Port slice 26: one conversation. See useThread for how it stays up to date. */
const ThreadPanel = ({ initial, userId, timeZone, listHref = '/messaging' }: { initial: ThreadView; userId: string; timeZone: string; listHref?: string }) => {
  const router = useRouter()
  const { view, messages, earlier, loadingEarlier, lost, polls, lose, poll, loadEarlier } = useThread(initial)
  const [draft, setDraft] = useState<Draft>(EMPTY_DRAFT)
  const [outgoing, setOutgoing] = useState<Outgoing[]>([])
  const [atBottom, setAtBottom] = useState(false)
  const [visible, setVisible] = useState(false)
  const box = useRef<HTMLDivElement>(null)
  const bottom = useRef<HTMLDivElement>(null)
  const readUpTo = useRef(initial.last_read_seq)
  const marking = useRef(false)
  const hadUnread = useRef(initial.last_read_seq < initial.last_seq)

  // Whether to stay at the newest message when the list grows. Set by scrolling, not by the growth itself.
  const follow = useRef(true)
  const oldest = useRef<{ seq: number; height: number } | null>(null)
  const newest = messages[messages.length - 1]?.seq ?? 0
  const others = view.members.filter(member => member.id !== userId)

  const title = threadTitle(
    view,
    others.map(member => member.name)
  )

  const { id } = initial

  // The message being replied to may have been removed since.
  const replyTo = draft.replyTo && (messages.find(message => message.id === draft.replyTo?.id) || draft.replyTo)

  const onLost = useCallback(() => {
    lose()
    setOutgoing([])
    setDraft(EMPTY_DRAFT)
  }, [lose])

  // Something else (a poll) may notice first.
  useEffect(() => {
    if (!lost) return
    setOutgoing([])
    setDraft(EMPTY_DRAFT)
  }, [lost])

  useEffect(() => {
    void threadOpened(id).catch(() => {})
  }, [id])

  // Keep the newest message in view, or the same messages in view when earlier ones load above them.
  useLayoutEffect(() => {
    const element = box.current

    if (!element) return
    const first = messages[0]?.seq ?? 0

    if (oldest.current && first < oldest.current.seq) element.scrollTop += element.scrollHeight - oldest.current.height
    else if (follow.current) element.scrollTop = element.scrollHeight
    oldest.current = { seq: first, height: element.scrollHeight }
  }, [messages, outgoing])

  useEffect(() => {
    const update = () => setVisible(document.visibilityState === 'visible')

    update()
    document.addEventListener('visibilitychange', update)

    return () => document.removeEventListener('visibilitychange', update)
  }, [])

  useEffect(() => {
    const marker = bottom.current

    if (!marker || lost) return
    const observer = new IntersectionObserver(entries => setAtBottom(entries[entries.length - 1].isIntersecting))

    observer.observe(marker)

    return () => observer.disconnect()
  }, [lost])

  // Mark read only what is on screen in a visible tab. A failure is tried again after the next poll.
  useEffect(() => {
    if (!visible || !atBottom || lost || marking.current || newest <= readUpTo.current) return

    // New messages can arrive just before the marker moves out of view.
    const element = box.current

    if (!element || element.scrollHeight - element.scrollTop - element.clientHeight > 24) return
    marking.current = true

    void (async () => {
      try {
        const result = await markThreadRead(id, newest)

        if (result.gone) return onLost()
        if (result.error) return
        readUpTo.current = newest

        // Once, for the header's count.
        if (hadUnread.current) router.refresh()
        hadUnread.current = false
      } catch {
        // Tried again after the next poll.
      } finally {
        marking.current = false
      }
    })()
  }, [visible, atBottom, lost, newest, polls, id, onLost, router])

  const deliver = async (item: Outgoing) => {
    const update = (change: Partial<Outgoing>) => setOutgoing(current => current.map(other => (other.key === item.key ? { ...other, ...change } : other)))

    update({ state: 'sending', error: undefined, rejected: false })

    try {
      const result = await sendMessage(id, {
        clientKey: item.key,
        body: item.draft.body,
        links: item.draft.links,
        replyToId: item.draft.replyTo?.id || null,
        attachmentIds: item.draft.files.map(file => file.id)
      })

      if (result.gone) return onLost()
      if (result.error) return update({ state: 'failed', error: result.error, rejected: result.rejected })
      update({ state: 'sent', seq: result.seq })
      void poll()
    } catch {
      // The message may have arrived. Trying again with the same key is safe either way.
      update({ state: 'failed', error: 'No answer from the server.' })
    }
  }

  const send = () => {
    const item: Outgoing = { key: crypto.randomUUID(), draft, state: 'sending' }

    follow.current = true
    setOutgoing(current => [...current, item])
    setDraft(EMPTY_DRAFT)
    void deliver(item)
  }

  const discard = (key: string) => setOutgoing(current => current.filter(item => item.key !== key))

  const remove = async (message: ThreadMessage) => {
    if (!window.confirm('Remove this message for everyone?')) return
    const result = await removeMessage(message.id).catch(() => ({ error: 'That did not work. Try again.' }))

    if (result.error) toast('error', result.error)
    void poll()
  }

  // A sent message stays until the real one is here.
  const loaded = new Set(messages.map(message => message.seq))
  const waiting = outgoing.filter(item => item.seq === undefined || !loaded.has(item.seq))

  if (lost) {
    return (
      <div className='rounded-md border p-6 text-sm' data-thread-lost>
        <p className='font-semibold'>You can no longer open this conversation.</p>
        <p className='text-textSecondary mt-1'>You may have left or been removed, the group may be closed, or you may be signed out.</p>
      </div>
    )
  }

  return (
    <section className='flex min-w-0 flex-col gap-4' data-thread-panel={view.id}>
      <div className='flex flex-wrap items-start justify-between gap-3'>
        <div className='min-w-0'>
          <h1 className='text-textPrimary text-2xl font-bold break-words' data-thread-title>
            {title}
          </h1>
          {view.description ? <p className='text-textSecondary mt-1 text-sm break-words whitespace-pre-wrap'>{view.description}</p> : null}
          {view.thread_type === 'group' ? (
            <details className='text-textSecondary mt-1 text-sm' data-thread-members={view.members.length}>
              <summary className='cursor-pointer'>{view.members.length} people</summary>
              <ul className='mt-1'>
                {view.members.map(member => (
                  <li key={member.id} className='break-words'>
                    {member.name}
                    {member.id === view.owner_user_id ? ' (owner)' : ''}
                    {member.active ? '' : ' (no longer active)'}
                  </li>
                ))}
              </ul>
            </details>
          ) : null}
        </div>
        <ThreadControls view={view} userId={userId} onChange={() => void poll()} listHref={listHref} />
      </div>
      <div
        ref={box}
        tabIndex={0}
        role='log'
        aria-label='Messages'
        className='h-[50vh] min-h-64 overflow-x-hidden overflow-y-auto rounded-md border p-3'
        onScroll={event => {
          const element = event.currentTarget

          follow.current = element.scrollHeight - element.scrollTop - element.clientHeight < 80
        }}
      >
        {earlier ? (
          <div className='mb-2 text-center'>
            <Button
              type='button'
              size='sm'
              variant='outline'
              disabled={loadingEarlier}
              onClick={async () => {
                follow.current = false
                if (!(await loadEarlier())) toast('error', 'Earlier messages could not be loaded. Try again.')
              }}
              data-load-earlier
            >
              {loadingEarlier ? 'Loading...' : 'Load earlier messages'}
            </Button>
          </div>
        ) : null}
        {messages.length || waiting.length ? null : <p className='text-textSecondary text-sm'>No messages yet.</p>}
        <ThreadMessages messages={messages} members={view.members} userId={userId} timeZone={timeZone} onReply={message => setDraft(current => ({ ...current, replyTo: message }))} onRemove={remove} />
        {waiting.map(item => (
          <div key={item.key} className='mt-2 rounded-md border border-dashed px-2 py-1 text-sm' data-outgoing={item.state}>
            {item.draft.body ? <p className='break-words whitespace-pre-wrap [overflow-wrap:anywhere]'>{item.draft.body}</p> : null}
            {[...item.draft.links, ...item.draft.files.map(file => file.name)].map(label => (
              <p key={label} className='text-xs break-all'>
                {label}
              </p>
            ))}
            {item.state === 'failed' ? (
              <div className='mt-1 flex flex-wrap items-center gap-3 text-xs'>
                <span className='text-error'>{item.error}</span>
                <button type='button' className='underline' onClick={() => void deliver(item)} data-outgoing-action='retry'>
                  Try again
                </button>
                {item.rejected ? (
                  <button
                    type='button'
                    className='underline'
                    onClick={() => {
                      discard(item.key)
                      setDraft(() => item.draft)
                    }}
                    data-outgoing-action='edit'
                  >
                    Edit
                  </button>
                ) : null}
                <button type='button' className='underline' onClick={() => discard(item.key)} data-outgoing-action='discard'>
                  Discard
                </button>
              </div>
            ) : (
              <p className='text-textSecondary text-xs'>Sending...</p>
            )}
          </div>
        ))}
        <div ref={bottom} className='h-px' />
      </div>
      <ThreadComposer threadId={id} draft={{ ...draft, replyTo }} setDraft={setDraft} allowFiles={view.allow_attachments} onSend={send} onLost={onLost} />
    </section>
  )
}

export default ThreadPanel
