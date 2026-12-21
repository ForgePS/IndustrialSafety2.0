'use client'

import { useState, useTransition } from 'react'

import { useRouter } from 'next/navigation'
import { Button } from '@repo/ui/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@repo/ui/components/ui/dialog'
import { toast } from '@repo/ui/utils/toast'

import { searchMembers, startThread } from '@/app/(back)/messaging/actions'
import { field } from '@/components/messaging/format'
import PeoplePicker from '@/components/messaging/PeoplePicker'
import type { PickerPerson } from '@/lib/forgeMessagingServer'

/** Port slice 26: start a direct conversation (or open the one that exists) or a group. */
const NewConversation = ({ threadHref = '/messaging/t/' }: { threadHref?: string }) => {
  const router = useRouter()
  const [open, setOpen] = useState(false)
  const [type, setType] = useState<'direct' | 'group'>('direct')
  const [people, setPeople] = useState<PickerPerson[]>([])
  const [title, setTitle] = useState('')
  const [description, setDescription] = useState('')
  const [pending, startTransition] = useTransition()

  const start = () =>
    startTransition(async () => {
      const result = await startThread({ type, title, description, userIds: people.map(person => person.id) }).catch(() => ({ error: 'That did not work. Try again.', id: undefined }))

      if (!result.id) return void toast('error', result.error || 'The conversation could not be started.')
      setOpen(false)
      router.push(threadHref + result.id)
    })

  return (
    <>
      <Button
        type='button'
        onClick={() => {
          setPeople([])
          setTitle('')
          setDescription('')
          setType('direct')
          setOpen(true)
        }}
        data-new-conversation
      >
        New conversation
      </Button>
      <Dialog open={open} onOpenChange={value => !value && !pending && setOpen(false)}>
        <DialogContent className='max-h-[90vh] max-w-lg overflow-y-auto' data-new-conversation-dialog>
          <DialogHeader>
            <DialogTitle>New conversation</DialogTitle>
            <DialogDescription>Only the people in a conversation can read it.</DialogDescription>
          </DialogHeader>
          <div className='flex flex-col gap-4'>
            <div className='flex flex-wrap gap-4 text-sm'>
              <label className='flex items-center gap-2'>
                <input
                  type='radio'
                  name='thread-type'
                  checked={type === 'direct'}
                  onChange={() => {
                    setType('direct')
                    setPeople(people.slice(0, 1))
                  }}
                />
                One person
              </label>
              <label className='flex items-center gap-2'>
                <input type='radio' name='thread-type' checked={type === 'group'} onChange={() => setType('group')} data-thread-type-group />
                A group
              </label>
            </div>
            {type === 'group' ? (
              <>
                <label className='flex flex-col gap-1 text-sm font-medium'>
                  Group name
                  <input name='title' maxLength={120} value={title} onChange={event => setTitle(event.target.value)} className={field} />
                </label>
                <label className='flex flex-col gap-1 text-sm font-medium'>
                  Description (optional)
                  <textarea name='description' rows={2} maxLength={1000} value={description} onChange={event => setDescription(event.target.value)} className={field} />
                </label>
              </>
            ) : null}
            <PeoplePicker label={type === 'group' ? 'People' : 'Person'} selected={people} onChange={setPeople} search={searchMembers} max={type === 'direct' ? 1 : undefined} />
          </div>
          <DialogFooter>
            <Button type='button' variant='outline' disabled={pending} onClick={() => setOpen(false)}>
              Back
            </Button>
            <Button type='button' disabled={pending || !people.length} onClick={start} data-start-conversation>
              {pending ? 'Starting...' : 'Start'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  )
}

export default NewConversation
