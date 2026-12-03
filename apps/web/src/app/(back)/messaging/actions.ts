'use server'

import { after } from 'next/server'

import { isUuid } from '@/lib/forgeEmergencyRules'
import type { MsgSession } from '@/lib/forgeMessagingAccess'
import { conversationSession } from '@/lib/forgeMessagingAccess'
import { markNoticesRead, queueMessageNotices } from '@/lib/forgeMessagingNotify'
import { cleanMessage, MAX_GROUP } from '@/lib/forgeMessagingRules'
import type { PickerPerson } from '@/lib/forgeMessagingServer'
import { findPeople, msgRpc, threadAccess } from '@/lib/forgeMessagingServer'

/**
 * Port slice 26: conversation actions. Membership is checked by each forge_msg_* function under a lock, so there is no
 * gap between the check and the change. Conversations and messages are private, so nothing here is audited or logged.
 */

type Result = { error?: string; message?: string; id?: string; gone?: boolean }

const NO_RIGHT = "You don't have permission to use conversations."
const GONE: Result = { error: 'You can no longer open this conversation.', gone: true }

const actor = (who: MsgSession, threadId: string) => ({ p_organization_id: who.organizationId, p_actor_user_id: who.userId, p_thread_id: threadId })
const text = (value: unknown) => (typeof value === 'string' ? value.trim() : '')
const userIds = (value: unknown) => [...new Set((Array.isArray(value) ? value : []).filter(isUuid))]

/** Runs a change to one conversation. Someone who isn't in it gets the same answer as for one that doesn't exist. */
const change = async (threadId: string, run: (who: MsgSession) => Promise<{ error?: string; code?: string }>, message: string): Promise<Result> => {
  const who = await conversationSession()

  if (!who || !isUuid(threadId)) return GONE
  const result = await run(who)

  if (result.code === 'P0002') return GONE

  return result.error ? { error: result.error } : { message }
}

/** Active members to start a conversation with. Anyone who can use conversations can look people up. */
export const searchMembers = async (query: string): Promise<PickerPerson[]> => {
  const who = await conversationSession()

  if (!who) return []

  return (await findPeople(who.organizationId, 'members', { query: text(query) })).filter(person => person.id !== who.userId)
}

const groupProblem = (title: string, description: string) => {
  if (!title) return 'Name the group.'
  if (title.length > 120) return 'Keep the name to 120 characters.'

  return description.length > 1000 ? 'Keep the description to 1,000 characters.' : null
}

export const startThread = async (input: { type?: unknown; title?: unknown; description?: unknown; userIds?: unknown }): Promise<Result> => {
  const who = await conversationSession()

  if (!who) return { error: NO_RIGHT }
  const type = input?.type === 'group' ? 'group' : 'direct'
  const title = text(input?.title)
  const description = text(input?.description)
  const people = userIds(input?.userIds).filter(id => id !== who.userId)
  const problem = type === 'group' ? groupProblem(title, description) : null

  if (problem) return { error: problem }
  if (!people.length) return { error: 'Choose who to message.' }
  if (people.length > MAX_GROUP - 1) return { error: `A conversation can have at most ${MAX_GROUP} people. Use an announcement instead.` }

  const result = await msgRpc<string>('forge_msg_start_thread', {
    p_organization_id: who.organizationId,
    p_actor_user_id: who.userId,
    p_type: type,
    p_title: type === 'group' ? title : null,
    p_description: type === 'group' ? description : null,
    p_user_ids: people
  })

  return result.data ? { id: result.data } : { error: result.error || 'The conversation could not be started.' }
}

export const updateThreadGroup = async (threadId: string, input: { title?: unknown; description?: unknown; userIds?: unknown }): Promise<Result> => {
  const title = text(input?.title)
  const description = text(input?.description)
  const problem = groupProblem(title, description)

  if (problem) return { error: problem }

  return change(threadId, who => msgRpc('forge_msg_update_group', { ...actor(who, threadId), p_title: title, p_description: description, p_user_ids: userIds(input?.userIds) }), 'Group saved.')
}

export const leaveThread = async (threadId: string) => change(threadId, who => msgRpc('forge_msg_leave', actor(who, threadId)), 'You left the group.')

export const closeThread = async (threadId: string) => change(threadId, who => msgRpc('forge_msg_archive_group', actor(who, threadId)), 'The group is closed.')

export const muteThread = async (threadId: string, muted: boolean) =>
  change(threadId, who => msgRpc('forge_msg_set_muted', { ...actor(who, threadId), p_muted: muted === true }), muted === true ? 'Muted. You will not get notices for this conversation.' : 'Notices are on again.')

/** The database checks that the person is in the conversation and sent the message. */
export const removeMessage = async (messageId: string): Promise<Result> => {
  const who = await conversationSession()

  if (!who || !isUuid(messageId)) return { error: 'Message not found.' }
  const result = await msgRpc('forge_msg_remove', { p_organization_id: who.organizationId, p_actor_user_id: who.userId, p_message_id: messageId })

  return result.error ? { error: result.error } : { message: 'Message removed.' }
}

/**
 * Sends a message. The browser makes one key per message and uses it again when a send is retried, so a retry after a
 * lost answer returns the first message and tells nobody twice.
 */
export const sendMessage = async (threadId: string, input: Record<string, unknown>): Promise<Result & { seq?: number; rejected?: boolean }> => {
  const who = await conversationSession()

  if (!who || !isUuid(threadId)) return GONE
  const message = cleanMessage(input && typeof input === 'object' ? input : {})

  if ('error' in message) return { error: message.error, rejected: true }

  const result = await msgRpc<{ message_id: string; seq: number; created: boolean }[]>('forge_msg_send', {
    ...actor(who, threadId),
    p_data: { client_key: message.clientKey, body: message.body, links: message.links, reply_to_id: message.replyToId, attachment_ids: message.attachmentIds }
  })

  if (result.code === 'P0002') return GONE
  const sent = result.data?.[0]

  // Rejected means it certainly wasn't sent, so it can be edited and sent as a new message.
  if (!sent) return { error: result.error || 'The message was not sent. Try again.', rejected: result.code === '22023' || result.code === '42501' }
  if (sent.created) after(() => queueMessageNotices(who.organizationId, sent.message_id))

  return { id: sent.message_id, seq: Number(sent.seq) }
}

/** Marks a conversation read up to the newest message shown, and its notices read. */
export const markThreadRead = async (threadId: string, seq: number): Promise<Result> => {
  const who = await conversationSession()

  if (!who || !isUuid(threadId) || !Number.isSafeInteger(seq) || seq < 0) return GONE
  const result = await msgRpc('forge_msg_mark_read', { ...actor(who, threadId), p_seq: seq })

  if (result.code === 'P0002') return GONE
  if (result.error) return { error: result.error }
  await markNoticesRead(who.organizationId, who.userId, '/messaging/t/' + threadId)

  return {}
}

/** Opening a conversation clears its notices, even when there is nothing new to mark read. */
export const threadOpened = async (threadId: string): Promise<Result> => {
  const who = await conversationSession()

  if (!who || !(await threadAccess(who.organizationId, who.userId, threadId))) return GONE
  await markNoticesRead(who.organizationId, who.userId, '/messaging/t/' + threadId)

  return {}
}
