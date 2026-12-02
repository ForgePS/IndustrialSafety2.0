import type { Metadata } from 'next'

import { TemplateButtons } from '@/components/messaging/ManageForms'
import MsgTabs from '@/components/messaging/MsgTabs'
import { msgPage } from '@/lib/forgeMessagingAccess'
import { listMsgTemplates } from '@/lib/forgeMessagingServer'

export const metadata: Metadata = { title: 'Announcement templates' }

/** Port slice 26: announcement templates (messaging.manage). */
const TemplatesPage = async () => {
  const who = await msgPage('manage')
  const templates = await listMsgTemplates(who.organizationId)

  return (
    <div className='flex flex-col gap-6'>
      <div className='flex flex-wrap items-start justify-between gap-3'>
        <div>
          <h1 className='text-textPrimary text-3xl font-bold'>Templates</h1>
          <p className='text-textSecondary mt-2'>Starting points for announcements you send often.</p>
        </div>
        <TemplateButtons template={null} />
      </div>
      <MsgTabs active='templates' rights={who.rights} />
      {templates.length ? (
        <ul className='divide-y rounded-md border'>
          {templates.map(template => (
            <li key={template.id} className='flex flex-wrap items-start justify-between gap-3 p-3' data-template={template.name}>
              <div className='min-w-0 flex-1'>
                <div className='font-medium break-words'>{template.name}</div>
                <div className='text-textSecondary text-sm break-words'>
                  {template.title}
                  {template.require_ack ? ' · Needs acknowledgment' : ''}
                </div>
              </div>
              <TemplateButtons template={template} />
            </li>
          ))}
        </ul>
      ) : (
        <p className='text-textSecondary text-sm'>No templates yet.</p>
      )}
    </div>
  )
}

export default TemplatesPage
