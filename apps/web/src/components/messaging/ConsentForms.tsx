'use client'

import { useState } from 'react'

import { Button } from '@repo/ui/components/ui/button'

import { recordConsent } from '@/app/(back)/messaging/consents/actions'
import { saveMyConsent, savePreferences } from '@/app/(back)/messaging/preferences/actions'
import { field } from '@/components/messaging/format'
import { useRun } from '@/components/messaging/useRun'
import type { SmsPurpose } from '@/lib/forgeMessagingRules'

/** Port slice 26: a person's own email preferences. */
export const PreferencesForm = ({ initial }: { initial: { messageEmail: boolean; announcementEmail: boolean } }) => {
  const { pending, run } = useRun()
  const [values, setValues] = useState(initial)

  return (
    <fieldset disabled={pending} className='flex flex-col gap-3' data-messaging-preferences>
      <label className='flex items-center gap-2 text-sm'>
        <input type='checkbox' name='messageEmail' checked={values.messageEmail} onChange={event => setValues({ ...values, messageEmail: event.target.checked })} />
        Email me when I get new messages in a conversation
      </label>
      <label className='flex items-center gap-2 text-sm'>
        <input type='checkbox' name='announcementEmail' checked={values.announcementEmail} onChange={event => setValues({ ...values, announcementEmail: event.target.checked })} />
        Email me company announcements
      </label>
      <p className='text-textSecondary text-sm'>Announcements you must acknowledge, reminders about them, and emergency alerts always come through, whatever you choose here.</p>
      <div>
        <Button type='button' onClick={() => run(() => savePreferences(values))} data-save-preferences>
          {pending ? 'Saving...' : 'Save preferences'}
        </Button>
      </div>
    </fieldset>
  )
}

/** Port slice 26: sign or stop one kind of text. The checkbox is never ticked for the person. */
export const MyConsentForm = ({ personnelId, purpose, phone, canSign, canStop }: { personnelId: string; purpose: SmsPurpose; phone: string | null; canSign: boolean; canStop: boolean }) => {
  const { pending, run } = useRun()
  const [agreed, setAgreed] = useState(false)
  const [signatureName, setSignatureName] = useState('')

  return (
    <fieldset disabled={pending} className='flex flex-col gap-3'>
      {canSign ? (
        <>
          <label className='flex items-start gap-2 text-sm'>
            <input type='checkbox' name='agreed' checked={agreed} onChange={event => setAgreed(event.target.checked)} className='mt-1' />I have read this and agree to get these texts at {phone}.
          </label>
          <label className='flex max-w-md flex-col gap-1 text-sm font-medium'>
            Type your full name to sign
            <input name='signatureName' maxLength={200} autoComplete='off' value={signatureName} onChange={event => setSignatureName(event.target.value)} className={field} />
          </label>
        </>
      ) : null}
      <div className='flex flex-wrap gap-2'>
        {canSign ? (
          <Button
            type='button'
            disabled={pending || !agreed || !signatureName.trim()}
            onClick={() =>
              run(
                () => saveMyConsent(personnelId, { purpose, action: 'authorized', agreed, signatureName, phoneShown: phone }),
                () => {
                  setAgreed(false)
                  setSignatureName('')
                }
              )
            }
            data-consent-agree
          >
            Agree
          </Button>
        ) : null}
        {canStop ? (
          <Button type='button' variant='outline' disabled={pending} onClick={() => run(() => saveMyConsent(personnelId, { purpose, action: 'revoked' }))} data-consent-stop>
            Stop these texts
          </Button>
        ) : null}
      </div>
    </fieldset>
  )
}

/** Port slice 26: record a signed paper consent, or stop texts, for an employee. */
export const AdminConsentForm = ({ personnelId, purpose, last4, canRecord, canStop }: { personnelId: string; purpose: SmsPurpose; last4: string | null; canRecord: boolean; canStop: boolean }) => {
  const { pending, run } = useRun()
  const [agreed, setAgreed] = useState(false)
  const [signatureName, setSignatureName] = useState('')
  const [evidenceNote, setEvidenceNote] = useState('')

  const clear = () => {
    setAgreed(false)
    setSignatureName('')
    setEvidenceNote('')
  }

  if (!canRecord && !canStop) return null

  return (
    <fieldset disabled={pending} className='flex flex-col gap-3'>
      {canRecord ? (
        <>
          <label className='flex max-w-md flex-col gap-1 text-sm font-medium'>
            Name on the signed form
            <input name='signatureName' maxLength={200} value={signatureName} onChange={event => setSignatureName(event.target.value)} className={field} />
          </label>
          <label className='flex items-start gap-2 text-sm'>
            <input type='checkbox' name='agreed' checked={agreed} onChange={event => setAgreed(event.target.checked)} className='mt-1' />
            They signed this exact wording, for the number ending in {last4}.
          </label>
        </>
      ) : null}
      <label className='flex max-w-md flex-col gap-1 text-sm font-medium'>
        {canRecord ? 'Where the signed form is kept' : 'Note (optional)'}
        <textarea name='evidenceNote' rows={2} maxLength={1000} value={evidenceNote} onChange={event => setEvidenceNote(event.target.value)} className={field} />
      </label>
      <div className='flex flex-wrap gap-2'>
        {canRecord ? (
          <Button
            type='button'
            disabled={pending}
            onClick={() => run(() => recordConsent(personnelId, { purpose, action: 'authorized', agreed, signatureName, evidenceNote, last4 }), clear)}
            data-consent-record
          >
            Record signed consent
          </Button>
        ) : null}
        {canStop ? (
          <Button
            type='button'
            variant='outline'
            disabled={pending}
            onClick={() => run(() => recordConsent(personnelId, { purpose, action: 'revoked', evidenceNote }), clear)}
            data-consent-revoke
          >
            Stop these texts
          </Button>
        ) : null}
      </div>
    </fieldset>
  )
}
