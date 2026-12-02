import type { Metadata } from 'next'
import { notFound, redirect } from 'next/navigation'

import { announcementFormProps } from '@/app/(back)/messaging/announcements/formProps'
import AnnouncementForm from '@/components/messaging/AnnouncementForm'
import MsgTabs from '@/components/messaging/MsgTabs'
import { msgPage } from '@/lib/forgeMessagingAccess'
import { loadAsSender } from '@/lib/forgeMessagingAnnounce'

export const metadata: Metadata = { title: 'Edit announcement' }

/** Port slice 26: edit a draft or scheduled announcement, for its senders. */
const EditAnnouncementPage = async ({ params }: { params: Promise<{ id: string }> }) => {
  const who = await msgPage('announce')
  const row = await loadAsSender(who.organizationId, who.userId, who.rights.announce, (await params).id)

  if (!row) notFound()
  if (row.status !== 'draft' && row.status !== 'scheduled') redirect('/messaging/announcements/' + row.id)

  return (
    <div className='flex flex-col gap-6'>
      <div>
        <h1 className='text-textPrimary text-3xl font-bold'>Edit {row.announcement_number}</h1>
        {row.status === 'scheduled' ? <p className='text-textSecondary mt-2'>Saving makes it a draft again, so you will need to schedule it again.</p> : null}
      </div>
      <MsgTabs active='announcements' rights={who.rights} />
      <AnnouncementForm key={row.updated_at} {...await announcementFormProps(who.organizationId, who.rights.announce!, row)} />
    </div>
  )
}

export default EditAnnouncementPage
