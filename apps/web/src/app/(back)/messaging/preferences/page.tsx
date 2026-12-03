import type { Metadata } from 'next'
import { Badge } from '@repo/ui/components/ui/badge'
import { Card, CardContent, CardHeader, CardTitle } from '@repo/ui/components/ui/card'

import { MyConsentForm, PreferencesForm } from '@/components/messaging/ConsentForms'
import { formatWhen } from '@/components/messaging/format'
import MsgTabs from '@/components/messaging/MsgTabs'
import { msgPage } from '@/lib/forgeMessagingAccess'
import type { SmsPurpose } from '@/lib/forgeMessagingRules'
import { SMS_CONSENTS, SMS_REASON_LABELS } from '@/lib/forgeMessagingRules'
import { companyTimeZone, loadPreferences, myConsentRecords } from '@/lib/forgeMessagingServer'

export const metadata: Metadata = { title: 'Messaging preferences' }

const PURPOSES = Object.keys(SMS_CONSENTS) as SmsPurpose[]

/** Port slice 26: a person's own email preferences and text message consents. This is the only page with a full phone number. */
const PreferencesPage = async () => {
  const who = await msgPage()

  const [preferences, records, timeZone] = await Promise.all([
    loadPreferences(who.organizationId, who.userId),
    myConsentRecords(who.organizationId, who.userId),
    companyTimeZone(who.organizationId)
  ])

  return (
    <div className='flex min-w-0 flex-col gap-6'>
      <h1 className='text-textPrimary text-3xl font-bold'>My preferences</h1>
      <MsgTabs active='preferences' rights={who.rights} />
      <Card>
        <CardHeader>
          <CardTitle className='text-lg'>Email</CardTitle>
        </CardHeader>
        <CardContent>
          <PreferencesForm initial={preferences} />
        </CardContent>
      </Card>
      <Card>
        <CardHeader>
          <CardTitle className='text-lg'>Text messages</CardTitle>
        </CardHeader>
        <CardContent className='flex flex-col gap-6 text-sm'>
          <p className='text-textSecondary'>Each kind of text is separate: agreeing to one doesn&apos;t turn on the other, and stopping one doesn&apos;t stop the other.</p>
          {records.length === 0 ? (
            <p data-consent-no-record>Your account isn&apos;t linked to an employee record, so you can&apos;t get texts. Ask your administrator to link it.</p>
          ) : null}
          {records.length > 1 ? <p data-consent-many-records>You have {records.length} employee records. Each one has its own number and consents.</p> : null}
          {records.map(record => (
            <section key={record.id} className='flex min-w-0 flex-col gap-4' data-consent-record-id={record.id}>
              <div>
                <p className='font-semibold break-words'>
                  {record.name}
                  {record.employee_number ? ` (${record.employee_number})` : ''}
                </p>
                <p data-consent-phone={record.phone || ''}>
                  {record.phone ? `Mobile number on your record: ${record.phone}` : 'There is no valid mobile number on this record. Ask your administrator to add it before you sign.'}
                </p>
                {record.active ? null : <p>This employee record isn&apos;t active, so it can&apos;t get texts.</p>}
              </div>
              {PURPOSES.map(purpose => {
                const state = record.purposes[purpose]
                const on = state.reason === null

                return (
                  <div key={purpose} className='flex min-w-0 flex-col gap-3 rounded-md border p-4' data-consent-purpose={purpose} data-consent-on={on}>
                    <div className='flex flex-wrap items-center gap-2'>
                      <span className='font-semibold'>{SMS_CONSENTS[purpose].label}</span>
                      <Badge variant={on ? 'default' : 'secondary'}>{on ? 'On' : SMS_REASON_LABELS[state.reason!] || 'Off'}</Badge>
                      {state.at ? <span className='text-textSecondary text-xs'>Last changed {formatWhen(state.at, timeZone)}</span> : null}
                    </div>
                    {state.stopped ? (
                      <p className='border-warning rounded-md border p-3' data-consent-carrier-stop>
                        This number replied STOP. Signing again in Forge is not enough: the text provider keeps blocking the number until it is taken off its opt-out list. Ask your administrator to
                        have that done.
                      </p>
                    ) : null}
                    <div className='text-textSecondary break-words whitespace-pre-line' data-consent-wording>
                      {SMS_CONSENTS[purpose].text}
                    </div>
                    <MyConsentForm personnelId={record.id} purpose={purpose} phone={record.phone} canSign={!on && record.active && Boolean(record.phone)} canStop={state.action === 'authorized'} />
                  </div>
                )
              })}
            </section>
          ))}
        </CardContent>
      </Card>
    </div>
  )
}

export default PreferencesPage
