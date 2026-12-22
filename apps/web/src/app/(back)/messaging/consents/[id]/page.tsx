import type { Metadata } from 'next'
import Link from 'next/link'
import { notFound } from 'next/navigation'
import { Badge } from '@repo/ui/components/ui/badge'
import { Card, CardContent, CardHeader, CardTitle } from '@repo/ui/components/ui/card'

import { AdminConsentForm } from '@/components/messaging/ConsentForms'
import { formatWhen } from '@/components/messaging/format'
import MsgTabs from '@/components/messaging/MsgTabs'
import { isUuid } from '@/lib/forgeEmergencyRules'
import { msgPage } from '@/lib/forgeMessagingAccess'
import type { SmsPurpose } from '@/lib/forgeMessagingRules'
import { maskPhone, SMS_CONSENTS, SMS_REASON_LABELS } from '@/lib/forgeMessagingRules'
import { companyTimeZone, consentHistory, consentPeople, userNames } from '@/lib/forgeMessagingServer'

export const metadata: Metadata = { title: 'Text message consent' }

const PURPOSES = Object.keys(SMS_CONSENTS) as SmsPurpose[]

const METHODS = {
  self: 'Signed in Forge',
  admin: 'Recorded by an administrator',
  carrier_stop: 'Replied STOP',
  qr_self: 'Signed on the sign-up QR code',
  forge_1x: 'Copied from Forge 1.0'
}

/** Port slice 26: one employee's consents and their full history (messaging.manage). Records are never changed or deleted. */
const ConsentPersonPage = async ({ params }: { params: Promise<{ id: string }> }) => {
  const [who, { id }] = await Promise.all([msgPage('manage'), params])
  const person = isUuid(id) ? (await consentPeople(who.organizationId, [id]))[0] : null

  if (!person) notFound()
  const [history, timeZone] = await Promise.all([consentHistory(who.organizationId, person.id), companyTimeZone(who.organizationId)])
  const names = await userNames([...new Set(history.map(entry => entry.actorId).filter((actor): actor is string => Boolean(actor)))])
  const own = person.user_id === who.userId

  return (
    <div className='flex min-w-0 flex-col gap-6'>
      <div>
        <Link href='/messaging/consents' className='text-textSecondary text-sm hover:underline'>
          ← Text message consents
        </Link>
        <h1 className='text-textPrimary mt-2 text-3xl font-bold break-words'>{person.name}</h1>
        <p className='text-textSecondary mt-2 text-sm' data-consent-masked-phone>
          {[person.job_title, person.last4 ? maskPhone(person.last4) : 'No valid mobile number', person.active ? '' : 'Not active'].filter(Boolean).join(' · ')}
        </p>
      </div>
      <MsgTabs active='consents' rights={who.rights} />
      {PURPOSES.map(purpose => {
        const state = person.purposes[purpose]
        const on = state.reason === null

        return (
          <Card key={purpose} data-consent-purpose={purpose} data-consent-on={on}>
            <CardHeader>
              <CardTitle className='flex flex-wrap items-center gap-2 text-lg'>
                {SMS_CONSENTS[purpose].label}
                <Badge variant={on ? 'default' : 'secondary'}>{on ? 'On' : SMS_REASON_LABELS[state.reason!] || 'Off'}</Badge>
              </CardTitle>
            </CardHeader>
            <CardContent className='flex flex-col gap-3 text-sm'>
              {state.stopped ? (
                <p className='border-warning rounded-md border p-3'>
                  This number replied STOP. Only the person can turn texts back on, by signing in their preferences. The text provider also keeps blocking the number until it is taken off its opt-out
                  list.
                </p>
              ) : null}
              <details>
                <summary className='cursor-pointer'>The wording people sign (version {SMS_CONSENTS[purpose].version})</summary>
                <div className='text-textSecondary mt-2 break-words whitespace-pre-line'>{SMS_CONSENTS[purpose].text}</div>
              </details>
              {own && !on ? (
                <p>
                  Sign your own consent in{' '}
                  <Link href='/messaging/preferences' className='text-primary hover:underline'>
                    your preferences
                  </Link>
                  .
                </p>
              ) : null}
              <AdminConsentForm
                personnelId={person.id}
                purpose={purpose}
                last4={person.last4}
                canRecord={!on && !own && !state.stopped && person.active && Boolean(person.last4)}
                canStop={state.action === 'authorized'}
              />
            </CardContent>
          </Card>
        )
      })}
      <Card>
        <CardHeader>
          <CardTitle className='text-lg'>History</CardTitle>
        </CardHeader>
        <CardContent>
          {history.length ? (
            <ul className='divide-y' data-consent-history={history.length}>
              {history.map(entry => (
                <li key={entry.id} className='flex flex-col gap-1 py-3 text-sm' data-consent-entry={entry.action} data-consent-method={entry.method}>
                  <span className='font-medium'>
                    {SMS_CONSENTS[entry.purpose].label}: {entry.action === 'authorized' ? 'agreed' : 'stopped'}
                  </span>
                  <span className='text-textSecondary text-xs'>
                    {[
                      formatWhen(entry.at, timeZone),
                      METHODS[entry.method] + (entry.method !== 'carrier_stop' && entry.actorId ? ` (${names.get(entry.actorId) || 'Unknown'})` : ''),
                      entry.phone,
                      entry.version ? `Version ${entry.version}` : ''
                    ]
                      .filter(Boolean)
                      .join(' · ')}
                  </span>
                  {entry.signature ? <span className='break-words'>Signed: {entry.signature}</span> : null}
                  {entry.evidence ? <span className='break-words'>Note: {entry.evidence}</span> : null}
                  {entry.text ? (
                    <details className='text-xs'>
                      <summary className='cursor-pointer'>Signed wording</summary>
                      <div className='text-textSecondary mt-1 break-words whitespace-pre-line'>{entry.text}</div>
                    </details>
                  ) : null}
                </li>
              ))}
            </ul>
          ) : (
            <p className='text-textSecondary text-sm'>No consents recorded.</p>
          )}
        </CardContent>
      </Card>
    </div>
  )
}

export default ConsentPersonPage
