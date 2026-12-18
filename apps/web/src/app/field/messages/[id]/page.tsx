import type { Metadata } from 'next'
import { notFound } from 'next/navigation'

import { FieldScreenHeader } from '@/components/field/ops/FieldBits'
import ThreadPanel from '@/components/messaging/ThreadPanel'
import { fieldPage } from '@/lib/forgeField'
import { FIELD_MESSAGE_PATHS } from '@/lib/forgeFieldOpsRules'
import { msgSession } from '@/lib/forgeMessagingAccess'
import { companyTimeZone, loadThread } from '@/lib/forgeMessagingServer'

// Not the conversation's name: titles show in browser history and tabs.
export const metadata: Metadata = { title: 'Conversation' }

/** Field slice F6: one conversation, with slice 26's thread panel. Anyone not in it gets the same 404 as on the full site. */
const FieldThread = async ({ params }: { params: Promise<{ id: string }> }) => {
  await fieldPage()
  const who = await msgSession()

  if (!who?.rights.use) notFound()
  const view = await loadThread(who.organizationId, who.userId, (await params).id)

  if (!view) notFound()

  return (
    <div className='flex flex-col gap-4'>
      <FieldScreenHeader title='Conversation' back={{ href: FIELD_MESSAGE_PATHS.list, label: 'Messages' }} />
      <ThreadPanel key={view.id} initial={view} userId={who.userId} timeZone={await companyTimeZone(who.organizationId)} listHref={FIELD_MESSAGE_PATHS.list} />
    </div>
  )
}

export default FieldThread
