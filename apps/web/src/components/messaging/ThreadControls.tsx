'use client'

import { useState } from 'react'

import { useRouter } from 'next/navigation'
import { Button } from '@repo/ui/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@repo/ui/components/ui/dialog'

import { closeThread, leaveThread, muteThread, searchMembers, updateThreadGroup } from '@/app/(back)/messaging/actions'
import { field } from '@/components/messaging/format'
import PeoplePicker from '@/components/messaging/PeoplePicker'
import { useRun } from '@/components/messaging/useRun'
import type { PickerPerson, ThreadView } from '@/lib/forgeMessagingServer'

/** Port slice 26: mute, leave, and for a group's owner edit and close. The database checks each one again. */
const ThreadControls = ({ view, userId, onChange, listHref = '/messaging' }: { view: ThreadView; userId: string; onChange: () => void; listHref?: string }) => {
  const router = useRouter()
  const [dialog, setDialog] = useState<'edit' | 'leave' | 'close' | null>(null)
  const [title, setTitle] = useState('')
  const [description, setDescription] = useState('')
  const [people, setPeople] = useState<PickerPerson[]>([])
  const { pending, run } = useRun()
  const group = view.thread_type === 'group'
  const owner = group && view.owner_user_id === userId

  const edit = () => {
    setTitle(view.title || '')
    setDescription(view.description || '')
    setPeople(view.members.map(member => ({ id: member.id, name: member.name, detail: '' })))
    setDialog('edit')
  }

  const confirm = () => {
    if (dialog === 'edit') {
      return run(
        () => updateThreadGroup(view.id, { title, description, userIds: people.map(person => person.id) }),
        () => {
          setDialog(null)
          onChange()
        }
      )
    }

    return run(
      () => (dialog === 'leave' ? leaveThread(view.id) : closeThread(view.id)),
      () => router.push(listHref)
    )
  }

  return (
    <div className='flex flex-wrap gap-2'>
      <Button
        type='button'
        size='sm'
        variant='outline'
        disabled={pending}
        aria-pressed={view.muted}
        onClick={() => run(() => muteThread(view.id, !view.muted), onChange)}
        data-thread-action='mute'
      >
        {view.muted ? 'Unmute' : 'Mute'}
      </Button>
      {owner ? (
        <>
          <Button type='button' size='sm' variant='outline' disabled={pending} onClick={edit} data-thread-action='edit'>
            Edit group
          </Button>
          <Button type='button' size='sm' variant='outline' disabled={pending} onClick={() => setDialog('close')} data-thread-action='close'>
            Close group
          </Button>
        </>
      ) : null}
      {group ? (
        <Button type='button' size='sm' variant='outline' disabled={pending} onClick={() => setDialog('leave')} data-thread-action='leave'>
          Leave
        </Button>
      ) : null}
      <Dialog open={dialog !== null} onOpenChange={value => !value && !pending && setDialog(null)}>
        <DialogContent className='max-h-[90vh] max-w-lg overflow-y-auto' data-thread-dialog={dialog || undefined}>
          <DialogHeader>
            <DialogTitle>{dialog === 'edit' ? 'Edit group' : dialog === 'leave' ? 'Leave this group?' : 'Close this group?'}</DialogTitle>
            <DialogDescription>
              {dialog === 'edit'
                ? 'People you add can read the earlier messages. People you remove can no longer open the group.'
                : dialog === 'leave'
                  ? `You won't be able to read it any more.${owner ? ' The person who has been in it the longest becomes the owner.' : ''}`
                  : 'Nobody will be able to open it, including you. The messages are kept.'}
            </DialogDescription>
          </DialogHeader>
          {dialog === 'edit' ? (
            <div className='flex flex-col gap-4'>
              <label className='flex flex-col gap-1 text-sm font-medium'>
                Group name
                <input name='title' maxLength={120} value={title} onChange={event => setTitle(event.target.value)} className={field} />
              </label>
              <label className='flex flex-col gap-1 text-sm font-medium'>
                Description (optional)
                <textarea name='description' rows={2} maxLength={1000} value={description} onChange={event => setDescription(event.target.value)} className={field} />
              </label>
              <PeoplePicker label='People' selected={people} onChange={setPeople} search={searchMembers} locked={[userId]} />
            </div>
          ) : null}
          <DialogFooter>
            <Button type='button' variant='outline' disabled={pending} onClick={() => setDialog(null)}>
              Back
            </Button>
            <Button type='button' variant={dialog === 'edit' ? 'default' : 'destructive'} disabled={pending} onClick={confirm} data-thread-confirm={dialog || undefined}>
              {pending ? 'Saving...' : dialog === 'edit' ? 'Save' : dialog === 'leave' ? 'Leave' : 'Close group'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  )
}

export default ThreadControls
