'use server'

import { revalidatePath } from 'next/cache'
import { createServiceRoleClient } from '@repo/supabase/server'

import { taskListsOpen, taskWithinScope } from '@/lib/forgeTasks'
import { requireTenantPermission } from '@/lib/forgeTenantAuth'

type Kind = 'subtask' | 'checklist'

const MAX_ITEMS = 200
const NAMES: Record<Kind, string> = { subtask: 'Subtask', checklist: 'Checklist item' }

/**
 * The task, when this person may change its lists. Whoever may edit the task adds and removes items; whoever may
 * complete it can tick them too.
 */
const openTask = async (taskId: string, need: 'edit' | 'tick') => {
  const context = await requireTenantPermission('tasks.view')
  const organizationId = context.activeOrganization.id
  const userId = context.user.id
  const supabase = createServiceRoleClient() as any
  const { data: task } = await supabase.from('forge_tasks').select('*').eq('organization_id', organizationId).eq('id', taskId).maybeSingle()

  if (!task || !(await taskWithinScope({ organizationId, userId, scope: context.permission.scope, task }))) return { error: 'Task not found.' }

  const keys = need === 'edit' ? ['tasks.edit'] : ['tasks.edit', 'tasks.complete']
  const granted = context.access.effective.filter(item => item.allowed && keys.includes(item.permissionKey))
  const within = await Promise.all(granted.map(item => taskWithinScope({ organizationId, userId, scope: item.scope, task })))

  if (!within.some(Boolean)) return { error: "You can't change this Task." }
  if (!taskListsOpen(task)) return { error: "This Task is finished or managed by its Corrective Action, so its lists can't change." }

  return { supabase, organizationId, userId }
}

type Opened = Exclude<Awaited<ReturnType<typeof openTask>>, { error: string }>

const record = ({ supabase, organizationId, userId }: Opened, taskId: string, type: string, message: string) =>
  supabase.from('forge_task_activity').insert({ organization_id: organizationId, task_id: taskId, activity_type: type, message, actor_user_id: userId })

const refresh = (taskId: string) => {
  revalidatePath('/tasks')
  revalidatePath('/tasks/' + taskId)
}

export const addTaskItem = async ({ taskId, kind, title }: { taskId: string; kind: Kind; title: string }) => {
  const opened = await openTask(taskId, 'edit')

  if ('error' in opened) return { error: opened.error }
  if (!Object.hasOwn(NAMES, kind)) return { error: 'Choose a list.' }
  const text = String(title ?? '').trim()

  if (!text) return { error: 'Enter what needs doing.' }
  if (text.length > 500) return { error: 'Use at most 500 characters.' }
  const { supabase, organizationId, userId } = opened
  const { data: items, error: readError } = await supabase.from('forge_task_items').select('sort_order').eq('organization_id', organizationId).eq('task_id', taskId).eq('kind', kind)

  if (readError) return { error: 'Unable to add it. Try again.' }
  if (items.length >= MAX_ITEMS) return { error: `A list holds at most ${MAX_ITEMS} items.` }

  const { error } = await supabase
    .from('forge_task_items')
    .insert({ organization_id: organizationId, task_id: taskId, kind, title: text, sort_order: Math.max(-1, ...items.map((item: any) => item.sort_order)) + 1, created_by: userId })

  if (error) return { error: 'Unable to add it. Try again.' }
  await record(opened, taskId, `${kind}_added`, `${NAMES[kind]} added: ${text}.`)
  refresh(taskId)

  return { ok: true }
}

export const setTaskItemDone = async ({ taskId, itemId, done }: { taskId: string; itemId: string; done: boolean }) => {
  const opened = await openTask(taskId, 'tick')

  if ('error' in opened) return { error: opened.error }
  const { supabase, organizationId, userId } = opened
  const now = new Date().toISOString()

  const change = supabase
    .from('forge_task_items')
    .update({ done_at: done ? now : null, done_by: done ? userId : null, updated_at: now })
    .eq('organization_id', organizationId)
    .eq('task_id', taskId)
    .eq('id', itemId)


  // Only a real change: when two people tick the same item, the first keeps it.
  const { data: item, error } = await (done ? change.is('done_at', null) : change.not('done_at', 'is', null)).select('kind, title').maybeSingle()

  if (error) return { error: 'Unable to save it. Try again.' }
  if (item) await record(opened, taskId, `${item.kind}_${done ? 'done' : 'reopened'}`, `${NAMES[item.kind as Kind]} ${done ? 'done' : 'no longer done'}: ${item.title}.`)
  refresh(taskId)

  return { ok: true }
}

export const removeTaskItem = async ({ taskId, itemId }: { taskId: string; itemId: string }) => {
  const opened = await openTask(taskId, 'edit')

  if ('error' in opened) return { error: opened.error }
  const { supabase, organizationId } = opened
  const { data: item, error } = await supabase.from('forge_task_items').delete().eq('organization_id', organizationId).eq('task_id', taskId).eq('id', itemId).select('kind, title').maybeSingle()

  if (error) return { error: 'Unable to remove it. Try again.' }
  if (item) await record(opened, taskId, `${item.kind}_removed`, `${NAMES[item.kind as Kind]} removed: ${item.title}.`)
  refresh(taskId)

  return { ok: true }
}
