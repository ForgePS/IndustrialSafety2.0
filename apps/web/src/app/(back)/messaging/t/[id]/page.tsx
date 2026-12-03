import type { Metadata } from 'next'
import Link from 'next/link'
import { notFound } from 'next/navigation'

import ThreadPanel from '@/components/messaging/ThreadPanel'
import { conversationPage } from '@/lib/forgeMessagingAccess'
import { companyTimeZone, loadThread } from '@/lib/forgeMessagingServer'

// Not the conversation's name: titles show in browser history and tabs.
export const metadata: Metadata = { title: 'Conversation' }

/** Port slice 26: one conversation, for the people in it now. Nobody else, whatever their role, gets past the 404. */
const ThreadPage = async ({ params }: { params: Promise<{ id: string }> }) => {
  const who = await conversationPage()
  const view = await loadThread(who.organizationId, who.userId, (await params).id)

  if (!view) notFound()

  return (
    <div className='flex flex-col gap-4'>
      <Link href='/messaging' className='text-textSecondary text-sm hover:underline'>
        ← Conversations
      </Link>
      <ThreadPanel key={view.id} initial={view} userId={who.userId} timeZone={await companyTimeZone(who.organizationId)} />
    </div>
  )
}

export default ThreadPage
