'use client'

import type { ReactNode } from 'react'
import { useState } from 'react'

import { Button } from '@repo/ui/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@repo/ui/components/ui/dialog'

import { archiveGroup, archiveTemplate, saveGroup, saveSettings, saveTemplate } from '@/app/(back)/messaging/settings/actions'
import type { AudienceValue } from '@/components/messaging/AudienceFields'
import AudienceFields from '@/components/messaging/AudienceFields'
import { field } from '@/components/messaging/format'
import { useRun } from '@/components/messaging/useRun'
import { MAX_BODY } from '@/lib/forgeMessagingRules'
import type { MsgSettings, MsgTemplate, Place } from '@/lib/forgeMessagingServer'

/** A button that opens a form in a dialog. The form starts fresh each time it opens. */
const FormDialog = ({ label, title, description, name, primary, children }: { label: string; title: string; description: string; name: string; primary?: boolean; children: (close: () => void) => ReactNode }) => {
  const [open, setOpen] = useState(false)

  return (
    <>
      <Button type='button' size={primary ? 'default' : 'sm'} variant={primary ? 'default' : 'outline'} onClick={() => setOpen(true)} data-open-form={name}>
        {label}
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className='max-h-[90vh] max-w-2xl overflow-y-auto' data-form-dialog={name}>
          <DialogHeader>
            <DialogTitle>{title}</DialogTitle>
            <DialogDescription>{description}</DialogDescription>
          </DialogHeader>
          {open ? children(() => setOpen(false)) : null}
        </DialogContent>
      </Dialog>
    </>
  )
}

const Archive = ({ what, name, action }: { what: string; name: string; action: () => Promise<{ error?: string; message?: string }> }) => {
  const { pending, run } = useRun()

  return (
    <Button
      type='button'
      size='sm'
      variant='outline'
      disabled={pending}
      onClick={() => {
        if (window.confirm(`Archive "${name}"?`)) run(action)
      }}
      data-archive={what}
    >
      Archive
    </Button>
  )
}

export type GroupValues = { id: string; name: string; description: string; audience: AudienceValue; dropped: number }

const GroupForm = ({ group, locations, departments, close }: { group: GroupValues | null; locations: Place[]; departments: Place[]; close: () => void }) => {
  const { pending, run } = useRun()
  const [name, setName] = useState(group?.name || '')
  const [description, setDescription] = useState(group?.description || '')
  const [audience, setAudience] = useState<AudienceValue>(group?.audience || { locationIds: [], departmentIds: [], people: [] })

  return (
    <fieldset disabled={pending} className='flex min-w-0 flex-col gap-4'>
      {group?.dropped ? <p className='text-error text-sm'>{group.dropped} of its locations, departments or people are no longer active. Saving removes them.</p> : null}
      <label className='flex flex-col gap-1 text-sm font-medium'>
        Name
        <input name='name' maxLength={120} value={name} onChange={event => setName(event.target.value)} className={field} />
      </label>
      <label className='flex flex-col gap-1 text-sm font-medium'>
        Description (optional)
        <textarea name='description' rows={2} maxLength={500} value={description} onChange={event => setDescription(event.target.value)} className={field} />
      </label>
      <AudienceFields value={audience} onChange={setAudience} locations={locations} departments={departments} companyWide />
      <DialogFooter>
        <Button
          type='button'
          onClick={() =>
            run(
              () =>
                saveGroup(group?.id || null, {
                  name,
                  description,
                  locationIds: audience.locationIds,
                  departmentIds: audience.departmentIds,
                  personnelIds: audience.people.map(person => person.id)
                }),
              close
            )
          }
          data-save-form
        >
          {pending ? 'Saving...' : 'Save group'}
        </Button>
      </DialogFooter>
    </fieldset>
  )
}

/** Port slice 26: add a saved group, or edit and archive one. */
export const GroupButtons = ({ group, locations, departments }: { group: GroupValues | null; locations: Place[]; departments: Place[] }) => (
  <div className='flex flex-wrap gap-2'>
    <FormDialog
      label={group ? 'Edit' : 'New group'}
      title={group ? 'Edit group' : 'New group'}
      description='An announcement to this group goes to everyone who matches any of these when it is sent.'
      name='group'
      primary={!group}
    >
      {close => <GroupForm group={group} locations={locations} departments={departments} close={close} />}
    </FormDialog>
    {group ? <Archive what='group' name={group.name} action={() => archiveGroup(group.id)} /> : null}
  </div>
)

const TemplateForm = ({ template, close }: { template: MsgTemplate | null; close: () => void }) => {
  const { pending, run } = useRun()
  const [values, setValues] = useState({ name: template?.name || '', title: template?.title || '', body: template?.body || '', requireAck: template?.require_ack || false })

  return (
    <fieldset disabled={pending} className='flex min-w-0 flex-col gap-4'>
      <label className='flex flex-col gap-1 text-sm font-medium'>
        Template name
        <input name='name' maxLength={120} value={values.name} onChange={event => setValues({ ...values, name: event.target.value })} className={field} />
      </label>
      <label className='flex flex-col gap-1 text-sm font-medium'>
        Title
        <input name='title' maxLength={150} value={values.title} onChange={event => setValues({ ...values, title: event.target.value })} className={field} />
      </label>
      <label className='flex flex-col gap-1 text-sm font-medium'>
        Message
        <textarea name='body' rows={6} maxLength={MAX_BODY} value={values.body} onChange={event => setValues({ ...values, body: event.target.value })} className={field} />
      </label>
      <label className='flex items-center gap-2 text-sm'>
        <input type='checkbox' name='requireAck' checked={values.requireAck} onChange={event => setValues({ ...values, requireAck: event.target.checked })} />
        Ask people to acknowledge it
      </label>
      <DialogFooter>
        <Button type='button' onClick={() => run(() => saveTemplate(template?.id || null, values), close)} data-save-form>
          {pending ? 'Saving...' : 'Save template'}
        </Button>
      </DialogFooter>
    </fieldset>
  )
}

/** Port slice 26: add an announcement template, or edit and archive one. */
export const TemplateButtons = ({ template }: { template: MsgTemplate | null }) => (
  <div className='flex flex-wrap gap-2'>
    <FormDialog
      label={template ? 'Edit' : 'New template'}
      title={template ? 'Edit template' : 'New template'}
      description='A starting point for announcements. Announcements already written from it do not change.'
      name='template'
      primary={!template}
    >
      {close => <TemplateForm template={template} close={close} />}
    </FormDialog>
    {template ? <Archive what='template' name={template.name} action={() => archiveTemplate(template.id)} /> : null}
  </div>
)

/** Port slice 26: the company's messaging settings. */
export const SettingsForm = ({ initial }: { initial: MsgSettings }) => {
  const { pending, run } = useRun()
  const [smsEnabled, setSmsEnabled] = useState(initial.sms_enabled)
  const [allowAttachments, setAllowAttachments] = useState(initial.allow_attachments)
  const [reminderHours, setReminderHours] = useState(String(initial.ack_reminder_hours))

  return (
    <fieldset disabled={pending} className='flex flex-col gap-4' data-messaging-settings>
      <label className='flex items-start gap-2 text-sm'>
        <input type='checkbox' name='smsEnabled' checked={smsEnabled} onChange={event => setSmsEnabled(event.target.checked)} className='mt-1' />
        <span>
          <span className='font-medium'>Allow text messages</span>
          <span className='text-textSecondary block'>
            For emergency alerts and company announcements. Turning this on sends nothing by itself: texts go only to people who agreed, when someone sends an alert or announcement.
          </span>
        </span>
      </label>
      <label className='flex items-start gap-2 text-sm'>
        <input type='checkbox' name='allowAttachments' checked={allowAttachments} onChange={event => setAllowAttachments(event.target.checked)} className='mt-1' />
        <span>
          <span className='font-medium'>Allow files in conversations</span>
          <span className='text-textSecondary block'>Turning this off stops new files. Files already shared can still be opened.</span>
        </span>
      </label>
      <label className='flex max-w-xs flex-col gap-1 text-sm font-medium'>
        Remind people to acknowledge (hours before it is due)
        <input type='number' name='reminderHours' min={1} max={168} value={reminderHours} onChange={event => setReminderHours(event.target.value)} className={field} />
      </label>
      <div>
        <Button type='button' onClick={() => run(() => saveSettings({ smsEnabled, allowAttachments, reminderHours }))} data-save-settings>
          {pending ? 'Saving...' : 'Save settings'}
        </Button>
      </div>
    </fieldset>
  )
}
