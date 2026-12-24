import { createServiceRoleClient } from '@repo/supabase/server'

import { writeForgeAudit } from '@/lib/forgeAudit'
import { isUuid } from '@/lib/forgeEmergencyRules'
import { fetchAllRows, inChunks } from '@/lib/forgeFetchAll'
import type { Grant } from '@/lib/forgeMessagingAccess'
import { announceScopeProblem, maskPhone, messagePreview, PAGE_SIZE, threadTitle } from '@/lib/forgeMessagingRules'
import type { SmsPurpose } from '@/lib/forgeMessagingRules'
import { getSmsAdapter } from '@/lib/forgeSms'

/**
 * Port slice 26: server-side reads and writes for Messaging (announcements are in forgeMessagingAnnounce). Everything
 * goes through the service role. Reading a conversation checks membership inside the database function; everything
 * else is checked by the caller. Every write goes through the forge_msg_* and forge_sms_* functions, whose errors are
 * plain language. Nothing here logs message text, phone numbers or signatures.
 */

const db = () => createServiceRoleClient() as any

/** The data of a query, or an error: a failed read must never look like "nothing there". */
export const must = <T>({ data, error }: { data: T; error: { message: string } | null }, what: string): T => {
  if (error) throw new Error(`Unable to load ${what}: ${error.message}`)

  return data
}

/** Run a messaging function and return its result, or its plain-language error and code. */
export const msgRpc = async <T = unknown>(name: string, params: Record<string, unknown>): Promise<{ data?: T; error?: string; code?: string }> => {
  const { data, error } = await db().rpc(name, params)

  if (!error) return { data: data as T }

  // The functions raise these codes with messages written for people. Anything else is a fault, so its text stays out
  // of the page.
  if (['22023', '42501', 'P0002', '40001'].includes(error.code)) return { error: error.message, code: error.code }
  if (error.code === '23505') return { error: 'That name is already used.', code: error.code }
  console.error('[messaging]', name, error.code || 'request failed')

  return { error: 'Something went wrong. Try again.', code: error.code }
}

/** Ids and facts only: never message or announcement text, phone numbers or signatures. */
export const msgAudit = (who: { userId: string | null; organizationId: string }, action: string, entityType: string, entityId: string, facts: Record<string, unknown> = {}) =>
  writeForgeAudit({ actorUserId: who.userId, organizationId: who.organizationId, action, entityType, entityId, afterValue: facts }).catch(() => {
    console.error('[messaging] audit entry not written', action, entityId)
  })

export const companyTimeZone = async (organizationId: string) => {
  const row: any = must(await db().from('organizations').select('timezone').eq('id', organizationId).maybeSingle(), 'the company')

  return (row?.timezone as string) || 'America/Chicago'
}

export type MsgSettings = { sms_enabled: boolean; allow_attachments: boolean; ack_reminder_hours: number }

export const loadMsgSettings = async (organizationId: string): Promise<MsgSettings> => {
  const row: any = must(await db().from('forge_msg_settings').select('sms_enabled, allow_attachments, ack_reminder_hours').eq('organization_id', organizationId).maybeSingle(), 'the settings')

  return { sms_enabled: Boolean(row?.sms_enabled), allow_attachments: row?.allow_attachments !== false, ack_reminder_hours: Number(row?.ack_reminder_hours || 24) }
}

/** Whether announcement texts can go out, and why not. */
export type SmsState = 'on' | 'off' | 'no_provider'

export const smsState = async (organizationId: string): Promise<SmsState> => {
  if (!(await loadMsgSettings(organizationId)).sms_enabled) return 'off'

  return getSmsAdapter() ? 'on' : 'no_provider'
}

// ---------------------------------------------------------------------------
// Conversations
// ---------------------------------------------------------------------------

export type ThreadReply = { id: string; sender_name: string; removed: boolean; body: string; links: number; files: number }
export type ThreadFile = { id: string; name: string; mime: string; size: number }

export type ThreadMessage = {
  id: string
  seq: number
  sender_id: string | null
  sender_name: string
  created_at: string
  removed: boolean
  body: string
  links: string[]
  files: ThreadFile[]
  reply: ThreadReply | null
}

export type ThreadMember = { id: string; name: string; last_read_seq: number; active: boolean }

export type ThreadView = {
  id: string
  thread_type: 'direct' | 'group'
  title: string | null
  description: string | null
  owner_user_id: string | null
  last_seq: number
  muted: boolean
  last_read_seq: number
  allow_attachments: boolean
  members: ThreadMember[]
  messages: ThreadMessage[]
  more: boolean
  removed_ids: string[]
}

/**
 * One conversation for one of its members, or null (not a member, closed, another company, or not an id). forge_msg_view
 * checks and reads in one snapshot and leaves out the content of removed messages.
 */
export const loadThread = async (organizationId: string, userId: string, threadId: string, range: { after?: number; before?: number; from?: number } = {}) => {
  if (!isUuid(threadId)) return null

  const view = must(
    await db().rpc('forge_msg_view', {
      p_organization_id: organizationId,
      p_user_id: userId,
      p_thread_id: threadId,
      p_after: range.after ?? null,
      p_before: range.before ?? null,
      p_from: range.from ?? null,
      p_limit: PAGE_SIZE
    }),
    'the conversation'
  )

  return view as ThreadView | null
}

/** Whether the person is in the conversation now, without reading its messages. */
export const threadAccess = async (organizationId: string, userId: string, threadId: string) => {
  if (!isUuid(threadId)) return null
  const row = must(await db().rpc('forge_msg_access', { p_organization_id: organizationId, p_user_id: userId, p_thread_id: threadId }), 'the conversation')

  return row as { thread_id: string; thread_type: string; owner_user_id: string | null; allow_attachments: boolean } | null
}

export type ThreadSummary = { id: string; type: string; title: string; preview: string; lastMessageAt: string | null; unread: number; muted: boolean; people: number }

/** The person's conversations, newest first, in one query. */
export const listThreads = async (organizationId: string, userId: string): Promise<ThreadSummary[]> => {
  const rows = must(await db().rpc('forge_msg_overview', { p_organization_id: organizationId, p_user_id: userId }), 'your conversations') as any[]

  return (rows || []).map(row => {
    const last = row.last
    const text = last ? messagePreview({ body: last.body, removed_at: last.removed ? 'removed' : null, links: Array(last.links).fill(''), files: last.files }) : ''

    return {
      id: row.thread_id,
      type: row.thread_type,
      title: threadTitle(row, row.others),
      preview: text ? `${last.mine ? 'You' : last.sender_name}: ${text}` : 'No messages yet',
      lastMessageAt: row.last_message_at,
      unread: Number(row.unread),
      muted: row.muted,
      people: Number(row.other_count) + 1
    }
  })
}

/** One file with what its route needs to decide whether to open it. */
export const loadAttachment = async (organizationId: string, id: string) => {
  if (!isUuid(id)) return null

  const row: any = must(
    await db()
      .from('forge_msg_attachments')
      .select('id, thread_id, message_id, storage_bucket, storage_path, file_name, mime_type, uploaded_by, forge_msg_messages(removed_at)')
      .eq('organization_id', organizationId)
      .eq('id', id)
      .maybeSingle(),
    'the file'
  )

  return row ? { ...row, removed: Boolean(row.forge_msg_messages?.removed_at) } : null
}

/** Unread count for the header: null when the person doesn't use conversations. A failure only loses the number. */
export const messagesHeaderState = async (organizationId: string, userId: string, canUse: boolean): Promise<number | null> => {
  if (!canUse) return null

  try {
    return Number(must(await db().rpc('forge_msg_unread', { p_organization_id: organizationId, p_user_id: userId }), 'unread messages')) || 0
  } catch (failure) {
    console.error('[messaging] header', (failure as Error).message)

    return 0
  }
}

// ---------------------------------------------------------------------------
// People and places for pickers
// ---------------------------------------------------------------------------

export type PickerPerson = { id: string; name: string; detail: string }

/** Active members ('members', user ids) or active employee records ('employees'), by search or by id. */
export const findPeople = async (organizationId: string, kind: 'members' | 'employees', { query = '', ids = null, limit = 20 }: { query?: string; ids?: string[] | null; limit?: number }): Promise<PickerPerson[]> => {
  if (ids && !ids.length) return []
  const out: PickerPerson[] = []

  // Chosen people are looked up in pages under the API's row cap; a search is always one page.
  for (let start = 0; start === 0 || (ids && start < ids.length); start += 500) {
    const rows = must(
      await db().rpc('forge_msg_people', { p_organization_id: organizationId, p_kind: kind, p_query: query.slice(0, 100), p_ids: ids ? ids.slice(start, start + 500) : null, p_limit: ids ? 500 : limit }),
      'people'
    ) as any[]

    out.push(...(rows || []).map(row => ({ id: row.id, name: row.name, detail: [row.job_title, row.department, row.location].filter(Boolean).join(' · ') })))
  }

  return out
}

export type Place = { id: string; name: string }

export const locationNameMap = async (organizationId: string) => {
  const rows = await fetchAllRows(() => db().from('locations').select('id, name').eq('organization_id', organizationId).order('id'), 'Unable to load locations')

  return new Map<string, string>(rows.map((row: any) => [row.id, row.name]))
}

export const departmentNameMap = async (organizationId: string) => {
  const rows = await fetchAllRows(() => db().from('forge_departments').select('id, name').eq('organization_id', organizationId).order('id'), 'Unable to load departments')

  return new Map<string, string>(rows.map((row: any) => [row.id, row.name]))
}

// ---------------------------------------------------------------------------
// Groups, templates and preferences
// ---------------------------------------------------------------------------

export type MsgGroup = {
  id: string
  name: string
  description: string | null
  location_ids: string[]
  department_ids: string[]
  personnel_ids: string[]
  archived_at: string | null
}

const GROUP_COLUMNS = 'id, name, description, location_ids, department_ids, personnel_ids, archived_at'

export const listGroups = async (organizationId: string) =>
  (await fetchAllRows(
    () => db().from('forge_msg_groups').select(GROUP_COLUMNS).eq('organization_id', organizationId).is('archived_at', null).order('name').order('id'),
    'Unable to load groups'
  )) as MsgGroup[]

/** Groups by id, archived ones included, so a caller can say which one is gone. */
export const groupsById = async (organizationId: string, ids: string[]) => {
  const groups = new Map<string, MsgGroup>()

  for (const chunk of inChunks(ids)) {
    const rows = must(await db().from('forge_msg_groups').select(GROUP_COLUMNS).eq('organization_id', organizationId).in('id', chunk), 'groups') as MsgGroup[]

    for (const group of rows) groups.set(group.id, group)
  }

  return groups
}

/** The saved groups an announcer may use: for a location-scoped one, only those made up of their own locations. */
export const usableGroups = async (organizationId: string, grant: Grant) =>
  (await listGroups(organizationId)).filter(
    group => announceScopeProblem({ scope: 'targeted', locationIds: group.location_ids, departmentIds: group.department_ids, personnelIds: group.personnel_ids }, grant.locations) === null
  )

export type MsgTemplate = { id: string; name: string; title: string; body: string; require_ack: boolean }

export const listMsgTemplates = async (organizationId: string) =>
  (await fetchAllRows(
    () => db().from('forge_msg_templates').select('id, name, title, body, require_ack').eq('organization_id', organizationId).is('archived_at', null).order('name').order('id'),
    'Unable to load templates'
  )) as MsgTemplate[]

export const loadPreferences = async (organizationId: string, userId: string) => {
  const row: any = must(await db().from('forge_msg_preferences').select('message_email, announcement_email').eq('organization_id', organizationId).eq('user_id', userId).maybeSingle(), 'your preferences')

  return { messageEmail: Boolean(row?.message_email), announcementEmail: row?.announcement_email !== false }
}

// ---------------------------------------------------------------------------
// Text message consent
// ---------------------------------------------------------------------------

/** self: signed in Forge. admin: from a signed form. carrier_stop: replied STOP. qr_self: on the sign-up sticker. forge_1x: copied from 1.0. */
export type ConsentMethod = 'self' | 'admin' | 'carrier_stop' | 'qr_self' | 'forge_1x'

export type ConsentState = { reason: string | null; action: 'authorized' | 'revoked' | null; method: ConsentMethod | null; at: string | null; stopped: boolean }

export type ConsentPerson = {
  id: string
  name: string
  employee_number: string | null
  job_title: string | null
  location_id: string | null
  user_id: string | null
  active: boolean
  last4: string | null
  purposes: Record<SmsPurpose, ConsentState>
}

/** Employees with their consent state, all in one query. Only the number's last four digits come back. */
export const consentPeople = async (organizationId: string, personnelIds: string[] | null = null) =>
  (must(await db().rpc('forge_sms_people', { p_organization_id: organizationId, p_personnel_ids: personnelIds }), 'text message consents') || []) as ConsentPerson[]

/** The person's own employee records (not archived), with their full number: shown only to themselves. */
export const myConsentRecords = async (organizationId: string, userId: string) => {
  const rows = must(
    await db().from('forge_personnel').select('id').eq('organization_id', organizationId).eq('auth_user_id', userId).is('archived_at', null).order('created_at').order('id'),
    'your employee record'
  ) as any[]

  if (!rows.length) return []
  const people = await consentPeople(organizationId, rows.map(row => row.id))

  return Promise.all(
    people.map(async person => {
      const status = must(await db().rpc('forge_sms_status', { p_organization_id: organizationId, p_personnel_id: person.id, p_purpose: 'emergency' }), 'your number') as any[]

      return { ...person, phone: (status?.[0]?.phone as string | null) || null }
    })
  )
}

export type ConsentEntry = {
  id: string
  purpose: SmsPurpose
  action: 'authorized' | 'revoked'
  method: ConsentMethod
  phone: string
  version: string | null
  text: string | null
  signature: string | null
  evidence: string | null
  actorId: string | null
  at: string
}

/** One person's consent records, newest first, with the number masked. */
export const consentHistory = async (organizationId: string, personnelId: string): Promise<ConsentEntry[]> => {
  const rows = await fetchAllRows(
    () =>
      db()
        .from('forge_sms_consents')
        .select('id, seq, purpose, action, method, phone, consent_text, consent_version, signature_name, evidence_note, actor_user_id, created_at')
        .eq('organization_id', organizationId)
        .eq('personnel_id', personnelId)
        .order('seq', { ascending: false }),
    'Unable to load the consent history'
  )

  return rows.map((row: any) => ({
    id: row.id,
    purpose: row.purpose,
    action: row.action,
    method: row.method,
    phone: maskPhone(row.phone),
    version: row.consent_version,
    text: row.consent_text,
    signature: row.signature_name,
    evidence: row.evidence_note,
    actorId: row.actor_user_id,
    at: row.created_at
  }))
}

/** Names for the people who recorded consents, including ones who have left. */
export const userNames = async (ids: string[]) => {
  const names = new Map<string, string>()

  for (const chunk of inChunks(ids)) {
    const rows = must(await db().from('users').select('user_id, name').in('user_id', chunk), 'names') as any[]

    for (const row of rows) names.set(row.user_id, row.name)
  }

  return names
}
