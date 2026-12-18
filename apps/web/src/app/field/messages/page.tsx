import type { Metadata } from 'next'
import { Badge } from '@repo/ui/components/ui/badge'

import { FieldEmpty, FieldListLink, FieldNotAllowed, FieldScreenHeader, FieldSection } from '@/components/field/ops/FieldBits'
import { formatWhen } from '@/components/messaging/format'
import NewConversation from '@/components/messaging/NewConversation'
import { fieldPage } from '@/lib/forgeField'
import { FIELD_MESSAGE_PATHS } from '@/lib/forgeFieldOpsRules'
import { msgSession } from '@/lib/forgeMessagingAccess'
import { listForMe } from '@/lib/forgeMessagingAnnounce'
import { companyTimeZone, listThreads } from '@/lib/forgeMessagingServer'

export const metadata: Metadata = { title: 'Messages' }

/**
 * Field slice F6: Messages. Announcements sent to the person (unread and ones to acknowledge first), then their
 * conversations (messaging.use) with unread counts. Slice 26's own reads, so only the people in a conversation see it.
 */
const FieldMessages = async ({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) => {
  await fieldPage()
  const who = await msgSession()

  if (!who) return <FieldNotAllowed title='Messages'>Messaging isn&apos;t turned on for your company.</FieldNotAllowed>

  const params = await searchParams
  const query = (typeof params.q === 'string' ? params.q : '').trim().slice(0, 100)

  const [announcements, threads, timeZone] = await Promise.all([
    listForMe(who.organizationId, who.userId),
    who.rights.use ? listThreads(who.organizationId, who.userId) : Promise.resolve([]),
    companyTimeZone(who.organizationId)
  ])

  const waiting = announcements.filter(row => !row.read_at || (row.require_ack && !row.acknowledged_at))
  const recent = announcements.filter(row => !waiting.includes(row)).slice(0, 5)
  const shownThreads = query ? threads.filter(thread => `${thread.title} ${thread.preview}`.toLowerCase().includes(query.toLowerCase())) : threads

  return (
    <div className='flex flex-col gap-6'>
      <FieldScreenHeader title='Messages' />

      <FieldSection title='Announcements' testId='field-announcements'>
        {waiting.length || recent.length ? (
          <ul className='flex flex-col gap-2'>
            {[...waiting, ...recent].map(row => {
              const needsAck = row.require_ack && !row.acknowledged_at

              return (
                <li key={row.id}>
                  <FieldListLink
                    href={`/messaging/announcements/${row.id}`}
                    tone={needsAck || row.priority === 'important' ? 'warning' : 'default'}
                    title={<span className={row.read_at ? 'font-semibold' : 'font-extrabold'}>{row.title}</span>}
                    detail={[formatWhen(row.sent_at, timeZone), needsAck ? 'Needs your acknowledgment' : null].filter(Boolean).join(' · ')}
                    badge={!row.read_at ? <Badge size='sm'>Unread</Badge> : undefined}
                    data-field-announcement={row.title}
                  />
                </li>
              )
            })}
          </ul>
        ) : (
          <FieldEmpty>No announcements.</FieldEmpty>
        )}
      </FieldSection>

      {who.rights.use ? (
        <FieldSection title='Conversations' testId='field-conversations' action={<NewConversation threadHref={FIELD_MESSAGE_PATHS.thread} />}>
          {threads.length > 5 ? (
            <form className='flex gap-2'>
              <input type='search' name='q' defaultValue={query} placeholder='Search conversations' aria-label='Search conversations' className='bg-background min-h-11 min-w-0 flex-1 rounded-md border px-3 text-base' />
              <button type='submit' className='border-divider min-h-11 rounded-md border px-4 text-sm font-semibold'>
                Search
              </button>
            </form>
          ) : null}
          {shownThreads.length ? (
            <ul className='flex flex-col gap-2' data-field-threads={shownThreads.length}>
              {shownThreads.map(thread => (
                <li key={thread.id}>
                  <FieldListLink
                    href={FIELD_MESSAGE_PATHS.thread + thread.id}
                    title={<span className={thread.unread ? 'font-extrabold' : 'font-semibold'}>{thread.title}</span>}
                    detail={
                      <>
                        <span className='block truncate'>{thread.preview}</span>
                        <span className='block text-xs'>{[thread.type === 'group' ? `Group of ${thread.people}` : null, thread.muted ? 'Muted' : null, formatWhen(thread.lastMessageAt, timeZone)].filter(Boolean).join(' · ')}</span>
                      </>
                    }
                    badge={
                      thread.unread ? (
                        <Badge size='sm' variant={thread.muted ? 'secondary' : 'destructive'} aria-label={`${thread.unread} unread`}>
                          {thread.unread > 99 ? '99+' : thread.unread}
                        </Badge>
                      ) : undefined
                    }
                    data-field-thread={thread.title}
                    data-field-thread-unread={thread.unread}
                  />
                </li>
              ))}
            </ul>
          ) : (
            <FieldEmpty>{query ? 'No conversations match.' : 'No conversations yet. Start one with someone in your company.'}</FieldEmpty>
          )}
        </FieldSection>
      ) : null}
    </div>
  )
}

export default FieldMessages
