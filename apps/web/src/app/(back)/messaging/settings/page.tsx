import type { Metadata } from 'next'
import { Card, CardContent, CardHeader, CardTitle } from '@repo/ui/components/ui/card'

import { SettingsForm } from '@/components/messaging/ManageForms'
import MsgTabs from '@/components/messaging/MsgTabs'
import { msgPage } from '@/lib/forgeMessagingAccess'
import { loadMsgSettings } from '@/lib/forgeMessagingServer'
import { getSmsAdapter } from '@/lib/forgeSms'

export const metadata: Metadata = { title: 'Messaging settings' }

/** Port slice 26: company messaging settings (messaging.manage). Says whether a text provider is set up, never its details. */
const MessagingSettingsPage = async () => {
  const who = await msgPage('manage')
  const settings = await loadMsgSettings(who.organizationId)
  const configured = getSmsAdapter() !== null

  return (
    <div className='flex flex-col gap-6'>
      <h1 className='text-textPrimary text-3xl font-bold'>Messaging settings</h1>
      <MsgTabs active='settings' rights={who.rights} />
      <Card>
        <CardHeader>
          <CardTitle className='text-lg'>Text message provider</CardTitle>
        </CardHeader>
        <CardContent className='text-sm' data-sms-provider={configured ? 'configured' : 'none'}>
          {configured
            ? 'A text message provider is set up on this server.'
            : "No text message provider is set up on this server, so no texts can be sent, even with texts allowed below. Forge's operator sets one up."}
        </CardContent>
      </Card>
      <Card>
        <CardContent className='pt-6'>
          <SettingsForm key={JSON.stringify(settings)} initial={settings} />
        </CardContent>
      </Card>
    </div>
  )
}

export default MessagingSettingsPage
