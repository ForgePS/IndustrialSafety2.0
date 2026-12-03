'use client'

import { useState } from 'react'

import { useRouter } from 'next/navigation'
import { Button } from '@repo/ui/components/ui/button'

import { saveAnnouncement } from '@/app/(back)/messaging/announcements/actions'
import type { AudienceValue } from '@/components/messaging/AudienceFields'
import AudienceFields, { Checks } from '@/components/messaging/AudienceFields'
import { field } from '@/components/messaging/format'
import { useRun } from '@/components/messaging/useRun'
import { MAX_BODY, smsParts } from '@/lib/forgeMessagingRules'
import type { MsgTemplate, Place, SmsState } from '@/lib/forgeMessagingServer'

export type AnnouncementValues = {
  title: string
  body: string
  priority: 'normal' | 'important'
  scope: 'company' | 'targeted'
  audience: AudienceValue
  groupIds: string[]
  sendEmail: boolean
  sendSms: boolean
  smsText: string
  requireAck: boolean
  ackDueAt: string
  expiresAt: string
}

const SMS_OFF: Record<Exclude<SmsState, 'on'>, string> = {
  off: 'Text messages are turned off in the messaging settings.',
  no_provider: 'No text message provider is set up, so texts cannot be sent.'
}

/** Port slice 26: write or edit an announcement. It is saved as a draft; checking and sending happen on its own page. */
const AnnouncementForm = ({
  id,
  initial,
  templates,
  locations,
  departments,
  groups,
  companyWide,
  sms,
  timeZone,
  warnings
}: {
  id: string | null
  initial: AnnouncementValues
  templates: MsgTemplate[]
  locations: Place[]
  departments: Place[]
  groups: Place[]
  companyWide: boolean
  sms: SmsState
  timeZone: string

  /** Parts of the saved audience that can't be used any more. */
  warnings: string[]
}) => {
  const router = useRouter()
  const { pending, run } = useRun()
  const [values, setValues] = useState(initial)
  const [templateId, setTemplateId] = useState('')
  const set = (change: Partial<AnnouncementValues>) => setValues(current => ({ ...current, ...change }))
  const parts = smsParts(values.smsText)

  const save = () =>
    run(
      () =>
        saveAnnouncement(id, {
          title: values.title,
          body: values.body,
          priority: values.priority,
          audience: {
            scope: values.scope,
            locationIds: values.audience.locationIds,
            departmentIds: values.audience.departmentIds,
            personnelIds: values.audience.people.map(person => person.id)
          },
          groupIds: values.groupIds,
          sendEmail: values.sendEmail,
          sendSms: values.sendSms,
          smsText: values.smsText,
          requireAck: values.requireAck,
          ackDueAt: values.ackDueAt,
          expiresAt: values.expiresAt
        }),
      result => router.push('/messaging/announcements/' + result.id)
    )

  return (
    <form
      onSubmit={event => {
        event.preventDefault()
        save()
      }}
      data-announcement-form
    >
      <fieldset disabled={pending} className='flex min-w-0 flex-col gap-4'>
        {warnings.length ? (
          <ul className='border-warning rounded-md border p-3 text-sm' data-announcement-warnings>
            {warnings.map(warning => (
              <li key={warning}>{warning}</li>
            ))}
          </ul>
        ) : null}
        {templates.length ? (
          <label className='flex flex-col gap-1 text-sm font-medium'>
            Start from a template
            <select
              name='template'
              value={templateId}
              onChange={event => {
                const template = templates.find(item => item.id === event.target.value)

                setTemplateId(event.target.value)
                if (template) set({ title: template.title, body: template.body, requireAck: template.require_ack })
              }}
              className={field}
            >
              <option value=''>No template</option>
              {templates.map(template => (
                <option key={template.id} value={template.id}>
                  {template.name}
                </option>
              ))}
            </select>
          </label>
        ) : null}
        <label className='flex flex-col gap-1 text-sm font-medium'>
          Title
          <input name='title' required maxLength={150} value={values.title} onChange={event => set({ title: event.target.value })} className={field} />
        </label>
        <label className='flex flex-col gap-1 text-sm font-medium'>
          Message
          <textarea name='body' required rows={8} maxLength={MAX_BODY} value={values.body} onChange={event => set({ body: event.target.value })} className={field} />
        </label>
        <label className='flex flex-col gap-1 text-sm font-medium md:w-1/2'>
          Priority
          <select name='priority' value={values.priority} onChange={event => set({ priority: event.target.value === 'important' ? 'important' : 'normal' })} className={field}>
            <option value='normal'>Normal</option>
            <option value='important'>Important</option>
          </select>
        </label>

        <div className='flex min-w-0 flex-col gap-4 rounded-md border p-4' data-announcement-audience>
          <span className='text-sm font-semibold'>Who it is for</span>
          <div className='flex flex-wrap gap-4 text-sm'>
            {companyWide ? (
              <label className='flex items-center gap-2'>
                <input type='radio' name='scope' value='company' checked={values.scope === 'company'} onChange={() => set({ scope: 'company' })} />
                Everyone in the company
              </label>
            ) : null}
            <label className='flex items-center gap-2'>
              <input type='radio' name='scope' value='targeted' checked={values.scope === 'targeted'} onChange={() => set({ scope: 'targeted' })} />
              {companyWide ? 'Chosen locations, departments, people or groups' : 'Your locations, and groups made up of them'}
            </label>
          </div>
          {values.scope === 'targeted' ? (
            <>
              <AudienceFields value={values.audience} onChange={audience => set({ audience })} locations={locations} departments={departments} companyWide={companyWide} />
              <Checks label='Saved groups' name='groupIds' options={groups} selected={values.groupIds} onChange={groupIds => set({ groupIds })} empty='No saved groups you can use.' />
            </>
          ) : null}
        </div>

        <div className='flex flex-col gap-3 rounded-md border p-4'>
          <span className='text-sm font-semibold'>How it is sent</span>
          <p className='text-textSecondary text-sm'>It always appears in Forge for people with an account.</p>
          <label className='flex items-center gap-2 text-sm'>
            <input type='checkbox' name='sendEmail' checked={values.sendEmail} onChange={event => set({ sendEmail: event.target.checked })} />
            Email it too. People can turn these emails off, unless you ask them to acknowledge it.
          </label>
          <label className='flex items-center gap-2 text-sm'>
            <input
              type='checkbox'
              name='sendSms'
              checked={values.sendSms}

              // A saved text can still be turned off when texts are unavailable.
              disabled={sms !== 'on' && !values.sendSms}
              onChange={event => set({ sendSms: event.target.checked })}
            />
            Text people who agreed to company announcements
          </label>
          {sms === 'on' ? null : (
            <p className='text-textSecondary text-sm' data-sms-unavailable={sms}>
              {SMS_OFF[sms]}
            </p>
          )}
          {values.sendSms ? (
            <label className='flex flex-col gap-1 text-sm font-medium'>
              Text message
              <textarea name='smsText' rows={3} maxLength={320} value={values.smsText} onChange={event => set({ smsText: event.target.value })} className={field} />
              <span className='text-textSecondary text-xs font-normal' data-sms-parts={parts.parts}>
                {parts.length} characters, sent as {parts.parts} {parts.parts === 1 ? 'part' : 'parts'} for each phone.
                {parts.gsm ? '' : ' It has characters, such as emoji or curly quotes, that make the parts shorter.'} Say who it is from and add &quot;Reply STOP to opt out&quot;. Texts go out from 8 AM
                to 8 PM company time, and only within 24 hours of sending.
              </span>
            </label>
          ) : null}
        </div>

        <div className='flex flex-col gap-3 rounded-md border p-4'>
          <label className='flex items-center gap-2 text-sm font-medium'>
            <input type='checkbox' name='requireAck' checked={values.requireAck} onChange={event => set({ requireAck: event.target.checked })} />
            Ask people to acknowledge it
          </label>
          <div className='grid gap-4 md:grid-cols-2'>
            {values.requireAck ? (
              <label className='flex min-w-0 flex-col gap-1 text-sm font-medium'>
                Acknowledge by (optional)
                <input type='datetime-local' name='ackDueAt' value={values.ackDueAt} onChange={event => set({ ackDueAt: event.target.value })} className={field} />
                <span className='text-textSecondary text-xs font-normal'>People who haven&apos;t are reminded once. Without a date, nobody is reminded.</span>
              </label>
            ) : null}
            <label className='flex min-w-0 flex-col gap-1 text-sm font-medium'>
              Expires (optional)
              <input type='datetime-local' name='expiresAt' value={values.expiresAt} onChange={event => set({ expiresAt: event.target.value })} className={field} />
              <span className='text-textSecondary text-xs font-normal'>It can still be opened after that, marked as expired.</span>
            </label>
          </div>
          <p className='text-textSecondary text-xs'>Times are in the company&apos;s time zone ({timeZone}).</p>
        </div>

        <div className='flex flex-wrap items-center gap-3'>
          <Button type='submit' disabled={pending} data-announcement-save>
            {pending ? 'Saving...' : 'Save draft'}
          </Button>
          <span className='text-textSecondary text-xs'>Nothing is sent yet. Next you check who it reaches.</span>
        </div>
      </fieldset>
    </form>
  )
}

export default AnnouncementForm
