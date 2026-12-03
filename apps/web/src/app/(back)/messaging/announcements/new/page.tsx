import type { Metadata } from 'next'

import { announcementFormProps } from '@/app/(back)/messaging/announcements/formProps'
import AnnouncementForm from '@/components/messaging/AnnouncementForm'
import MsgTabs from '@/components/messaging/MsgTabs'
import { msgPage } from '@/lib/forgeMessagingAccess'

export const metadata: Metadata = { title: 'New announcement' }

/** Port slice 26: write an announcement (messaging.announce). */
const NewAnnouncementPage = async () => {
  const who = await msgPage('announce')

  return (
    <div className='flex flex-col gap-6'>
      <h1 className='text-textPrimary text-3xl font-bold'>New announcement</h1>
      <MsgTabs active='announcements' rights={who.rights} />
      <AnnouncementForm {...await announcementFormProps(who.organizationId, who.rights.announce!, null)} />
    </div>
  )
}

export default NewAnnouncementPage
