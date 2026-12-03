import type { Metadata } from 'next'
import Link from 'next/link'
import { redirect } from 'next/navigation'
import { Badge } from '@repo/ui/components/ui/badge'
import { Button } from '@repo/ui/components/ui/button'

import { formatWhen } from '@/components/messaging/format'
import MsgTabs from '@/components/messaging/MsgTabs'
import NewConversation from '@/components/messaging/NewConversation'
import { msgPage } from '@/lib/forgeMessagingAccess'
import { companyTimeZone, listThreads } from '@/lib/forgeMessagingServer'

export const metadata: Metadata = { title: 'Messaging' }

/** Port slice 26: the person's conversations, newest first, with unread counts and search by name or last message. */
const MessagingPage = async ({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) => {
  const who = await msgPage()

  // Everyone has announcements; conversations need messaging.use.
  if (!who.rights.use) redirect('/messaging/announcements')
  const params = await searchParams
  const query = (typeof params.q === 'string' ? params.q : '').trim().slice(0, 100)
  const [threads, timeZone] = await Promise.all([listThreads(who.organizationId, who.userId), companyTimeZone(who.organizationId)])
  const shown = query ? threads.filter(thread => `${thread.title} ${thread.preview}`.toLowerCase().includes(query.toLowerCase())) : threads

  return (
    <div className='flex flex-col gap-6'>
      <div className='flex flex-wrap items-start justify-between gap-3'>
        <div>
          <h1 className='text-textPrimary text-3xl font-bold'>Messaging</h1>
          <p className='text-textSecondary mt-2'>Private conversations. Only the people in one can read it.</p>
        </div>
        <NewConversation />
      </div>
      <MsgTabs active='conversations' rights={who.rights} />
      {threads.length ? (
        <form className='flex flex-wrap items-end gap-3'>
          <label className='flex min-w-0 flex-1 flex-col gap-1 text-sm font-medium'>
            Search conversations
            <input type='search' name='q' defaultValue={query} className='bg-background w-full rounded-md border px-3 py-2 text-sm' />
          </label>
          <Button type='submit' variant='outline'>
            Search
          </Button>
        </form>
      ) : null}
      {shown.length ? (
        <ul className='divide-y rounded-md border' data-threads={shown.length}>
          {shown.map(thread => (
            <li key={thread.id}>
              <Link href={'/messaging/t/' + thread.id} prefetch={false} className='hover:bg-muted/50 flex items-start gap-3 p-3' data-thread={thread.title} data-thread-unread={thread.unread}>
                <div className='min-w-0 flex-1'>
                  <div className={'truncate ' + (thread.unread ? 'font-semibold' : 'font-medium')}>{thread.title}</div>
                  <div className='text-textSecondary truncate text-sm' data-thread-preview>
                    {thread.preview}
                  </div>
                  <div className='text-textSecondary mt-1 text-xs'>
                    {[thread.type === 'group' ? `Group of ${thread.people}` : null, thread.muted ? 'Muted' : null, formatWhen(thread.lastMessageAt, timeZone)].filter(Boolean).join(' · ')}
                  </div>
                </div>
                {thread.unread ? (
                  <Badge size='sm' variant={thread.muted ? 'secondary' : 'destructive'} aria-label={`${thread.unread} unread`}>
                    {thread.unread > 99 ? '99+' : thread.unread}
                  </Badge>
                ) : null}
              </Link>
            </li>
          ))}
        </ul>
      ) : (
        <p className='text-textSecondary text-sm'>{query ? 'No conversations match.' : 'No conversations yet. Start one with someone in your company.'}</p>
      )}
    </div>
  )
}

export default MessagingPage
