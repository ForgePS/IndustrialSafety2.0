'use client'

import { useState, useTransition } from 'react'

import { useRouter } from 'next/navigation'
import { TbPlus, TbX } from 'react-icons/tb'
import { Button } from '@repo/ui/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@repo/ui/components/ui/card'
import { Checkbox } from '@repo/ui/components/ui/checkbox'
import { Input } from '@repo/ui/components/ui/input'
import { toast } from '@repo/ui/utils/toast'

import type { TaskItem } from '@/lib/forgeTasks'
import { addTaskItem, removeTaskItem, setTaskItemDone } from './itemActions'

const WORDS = {
  subtask: { title: 'Subtasks', add: 'Add a subtask', none: 'No subtasks.' },
  checklist: { title: 'Checklist', add: 'Add a checklist item', none: 'No checklist items.' }
}

/** A task's subtasks or its checklist (port slice 43). */
const TaskItems = ({ taskId, kind, items, canTick, canEdit }: { taskId: string; kind: 'subtask' | 'checklist'; items: TaskItem[]; canTick: boolean; canEdit: boolean }) => {
  const router = useRouter()
  const [pending, startTransition] = useTransition()
  const [title, setTitle] = useState('')
  const words = WORDS[kind]
  const done = items.filter(item => item.done_at).length

  const run = (work: () => Promise<{ ok?: boolean; error?: string }>, after?: () => void) =>
    startTransition(async () => {
      try {
        const result = await work()

        if (result.error) toast('error', result.error)
        else after?.()
        router.refresh()
      } catch {
        toast('error', 'That could not be saved. Check your connection and try again.')
      }
    })

  return (
    <Card data-task-items={kind}>
      <CardHeader>
        <CardTitle>{words.title}</CardTitle>
        <CardDescription>{items.length ? `${done} of ${items.length} done` : words.none}</CardDescription>
      </CardHeader>
      <CardContent className='flex flex-col gap-3'>
        {items.length ? (
          <ul className='flex flex-col gap-2'>
            {items.map(item => (
              <li key={item.id} className='flex items-start gap-2 text-sm'>
                <Checkbox
                  id={'item-' + item.id}
                  className='mt-0.5'
                  checked={Boolean(item.done_at)}
                  disabled={pending || !canTick}
                  onCheckedChange={checked => run(() => setTaskItemDone({ taskId, itemId: item.id, done: checked === true }))}
                />
                <label htmlFor={'item-' + item.id} className={'min-w-0 flex-1 break-words' + (item.done_at ? ' text-textSecondary line-through' : '')}>
                  {item.title}
                </label>
                {canEdit ? (
                  <button type='button' aria-label={'Remove ' + item.title} className='text-textSecondary p-1' disabled={pending} onClick={() => run(() => removeTaskItem({ taskId, itemId: item.id }))}>
                    <TbX />
                  </button>
                ) : null}
              </li>
            ))}
          </ul>
        ) : null}
        {canEdit ? (
          <form
            className='flex gap-2'
            onSubmit={event => {
              event.preventDefault()
              if (title.trim()) run(() => addTaskItem({ taskId, kind, title }), () => setTitle(''))
            }}
          >
            <Input aria-label={words.add} placeholder={words.add} maxLength={500} value={title} onChange={event => setTitle(event.target.value)} />
            <Button type='submit' variant='outline' disabled={pending || !title.trim()}>
              <TbPlus />
              Add
            </Button>
          </form>
        ) : null}
      </CardContent>
    </Card>
  )
}

export default TaskItems
