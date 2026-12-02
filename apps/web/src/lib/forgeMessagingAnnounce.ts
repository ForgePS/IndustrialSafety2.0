import { createServiceRoleClient } from '@repo/supabase/server'

import { buildAudience } from '@/lib/forgeEmergency'
import type { Exclusion } from '@/lib/forgeEmergencyRules'
import { cleanAudience, isUuid, MAX_RECIPIENTS } from '@/lib/forgeEmergencyRules'
import { fetchAllRows, inChunks } from '@/lib/forgeFetchAll'
import type { Grant } from '@/lib/forgeMessagingAccess'
import type { MsgAudience } from '@/lib/forgeMessagingRules'
import { announceScopeProblem, maskPhone, publishRecipients, toE164, withGroups } from '@/lib/forgeMessagingRules'
import type { MsgGroup } from '@/lib/forgeMessagingServer'
import { groupsById, must, smsState } from '@/lib/forgeMessagingServer'
import { isoToLocalDateTime, localDateTimeToIso } from '@/lib/forgePermitRules'

/**
 * Port slice 26: announcements. The preview, "send now" and the scheduled job all go through resolveAnnouncement, and the
 * last two through publishAnnouncement, so what is previewed is what is sent. Callers check the person's rights first
 * and pass what they can reach now.
 */

const db = () => createServiceRoleClient() as any

const COLUMNS =
  'id, organization_id, announcement_number, title, body, sms_text, priority, audience, group_ids, send_email, send_sms, require_ack, ack_due_at, expires_at, status, scheduled_for, problem, recipient_count, sms_count, sent_by, sent_at, created_by, updated_by, created_at, updated_at'

const LIST_COLUMNS = COLUMNS.replace('body, sms_text, ', '')

export type Announcement = {
  id: string
  organization_id: string
  announcement_number: string
  title: string
  body: string
  sms_text: string | null
  priority: 'normal' | 'important'
  audience: MsgAudience
  group_ids: string[]
  send_email: boolean
  send_sms: boolean
  require_ack: boolean
  ack_due_at: string | null
  expires_at: string | null
  status: 'draft' | 'scheduled' | 'sent' | 'canceled'
  scheduled_for: string | null
  problem: string | null
  recipient_count: number
  sms_count: number
  sent_by: string | null
  sent_at: string | null
  created_by: string | null
  updated_by: string | null
  created_at: string

  /** The version, exactly as the database sends it: a Date would lose the microseconds. */
  updated_at: string
}

export const loadAnnouncement = async (organizationId: string, id: string) => {
  if (!isUuid(id)) return null

  return must(await db().from('forge_msg_announcements').select(COLUMNS).eq('organization_id', organizationId).eq('id', id).maybeSingle(), 'the announcement') as Announcement | null
}

// ---------------------------------------------------------------------------
// Times
// ---------------------------------------------------------------------------

/**
 * A datetime-local value in the company's time zone as an instant: null when blank, undefined when it isn't a real time
 * (including one skipped when the clocks go forward). A time that happens twice when they go back is the first one,
 * in time zones west of UTC.
 */
export const companyInstant = (value: unknown, timeZone: string): string | null | undefined => {
  if (value === undefined || value === null || value === '') return null
  const iso = typeof value === 'string' ? localDateTimeToIso(value, timeZone) : null

  return iso && isoToLocalDateTime(iso, timeZone) === value ? iso : undefined
}

// ---------------------------------------------------------------------------
// Audience
// ---------------------------------------------------------------------------

/** The audience from the form. The scope must be stated, and a saved group alone is enough for a targeted one. */
export const cleanAnnounceAudience = (raw: unknown, groupIds: string[]): { audience: MsgAudience; groupIds: string[] } | { error: string } => {
  const scope = (raw as any)?.scope

  if (scope === 'company') return { audience: { scope: 'company', locationIds: [], departmentIds: [], personnelIds: [] }, groupIds: [] }
  if (scope !== 'targeted') return { error: 'Choose who the announcement is for.' }
  const audience = cleanAudience(raw)

  if (!('error' in audience)) return { audience, groupIds }
  if (groupIds.length) return { audience: { scope: 'targeted', locationIds: [], departmentIds: [], personnelIds: [] }, groupIds }

  return { error: 'Pick at least one location, department, person or saved group, or send it to the whole company.' }
}

/** Whether everything in an audience belongs to the company. */
export const audienceIsCompanys = async (organizationId: string, audience: MsgAudience) => {
  const checks: [string, string[]][] = [
    ['locations', audience.locationIds],
    ['forge_departments', audience.departmentIds],
    ['forge_personnel', audience.personnelIds]
  ]

  for (const [table, ids] of checks) {
    for (const chunk of inChunks(ids)) {
      const rows = must(await db().from(table).select('id').eq('organization_id', organizationId).in('id', chunk), 'the audience') as any[]

      if (rows.length !== chunk.length) return false
    }
  }

  return true
}

/** The audience with its saved groups added, or why that isn't possible. */
const fullAudience = (row: Pick<Announcement, 'audience' | 'group_ids'>, groups: Map<string, MsgGroup>): { audience: MsgAudience } | { problem: string } => {
  // A company-wide audience already includes everyone.
  if (row.audience.scope === 'company') return { audience: row.audience }
  const used: MsgGroup[] = []

  for (const id of row.group_ids) {
    const group = groups.get(id)

    if (!group) return { problem: 'A saved group in the audience no longer exists. Edit the announcement and choose who it is for.' }
    if (group.archived_at) return { problem: `The saved group "${group.name}" was archived. Edit the announcement and choose who it is for.` }
    used.push(group)
  }

  return { audience: withGroups(row.audience, used) }
}

/**
 * Whether the person sees an announcement as a sender (its audience, recipients and delivery), and may edit and send it.
 * A location-scoped announcer has the ones they created and the ones wholly within their locations. Groups can change
 * after an announcement is sent, so a sent one that used a group can't be shown to be within them.
 */
export const isSenderOf = (grant: Grant | null, userId: string, row: Pick<Announcement, 'audience' | 'group_ids' | 'created_by' | 'status'>, groups: Map<string, MsgGroup>) => {
  if (!grant) return false
  if (grant.locations === null || row.created_by === userId) return true
  if (row.group_ids.length && (row.status === 'sent' || row.status === 'canceled')) return false
  const full = fullAudience(row, groups)

  return 'audience' in full && announceScopeProblem(full.audience, grant.locations) === null
}

/** One announcement the person is a sender of, or null. */
export const loadAsSender = async (organizationId: string, userId: string, grant: Grant | null, id: string) => {
  if (!grant) return null
  const row = await loadAnnouncement(organizationId, id)

  return row && isSenderOf(grant, userId, row, await groupsById(organizationId, row.group_ids)) ? row : null
}

export type AnnouncementListItem = Omit<Announcement, 'body' | 'sms_text'>

/** Every announcement the person is a sender of, newest first. */
export const listAsSender = async (organizationId: string, userId: string, grant: Grant) => {
  const rows = (await fetchAllRows(
    () => db().from('forge_msg_announcements').select(LIST_COLUMNS).eq('organization_id', organizationId).order('created_at', { ascending: false }).order('id'),
    'Unable to load announcements'
  )) as AnnouncementListItem[]

  const groups = grant.locations === null ? new Map<string, MsgGroup>() : await groupsById(organizationId, [...new Set(rows.flatMap(row => row.group_ids))])

  return rows.filter(row => isSenderOf(grant, userId, row, groups))
}

// ---------------------------------------------------------------------------
// Preview and publish
// ---------------------------------------------------------------------------

export type Resolved = {
  recipients: Awaited<ReturnType<typeof buildAudience>>['recipients']
  exclusions: Exclusion[]
  byReason: Record<string, number>
  list: ReturnType<typeof publishRecipients>
  texts: number
}

/** Who an announcement would reach now, or why it can't be sent. Throws when that can't be checked. */
export const resolveAnnouncement = async (row: Announcement, locations: string[] | null): Promise<Resolved | { problem: string }> => {
  const full = fullAudience(row, await groupsById(row.organization_id, row.audience.scope === 'company' ? [] : row.group_ids))

  if ('problem' in full) return full
  const outOfScope = announceScopeProblem(full.audience, locations)

  if (outOfScope) return { problem: outOfScope }
  const [found, state] = await Promise.all([buildAudience(row.organization_id, full.audience), row.send_sms ? smsState(row.organization_id) : Promise.resolve('off' as const)])
  const texting = row.send_sms && state === 'on'
  const list = publishRecipients(found.recipients, found.exclusions, texting)
  const personnelIds = list.map(person => person.personnel_id).filter((id): id is string => Boolean(id))

  const texts =
    texting && personnelIds.length
      ? Number(must(await db().rpc('forge_sms_count_eligible', { p_organization_id: row.organization_id, p_personnel_ids: personnelIds, p_purpose: 'announcements' }), 'who can be texted'))
      : 0

  if (!found.recipients.length && !texts) return { problem: 'Nobody in that audience can be reached. Pick a wider audience.' }
  if (found.tooMany || list.length > MAX_RECIPIENTS) return { problem: `That audience is over ${MAX_RECIPIENTS.toLocaleString('en-US')} people. Narrow it down.` }

  return { recipients: found.recipients, exclusions: found.exclusions, byReason: found.byReason, list, texts }
}

export type Published = { recipients: number; texts: number } | { problem: string } | { changed: true }

/**
 * Publishes the version that was loaded, with what its sender can reach now. "changed" means someone else saved,
 * canceled or sent it first. Throws on anything that might work later, like a database outage.
 */
export const publishAnnouncement = async (row: Announcement, actorUserId: string, locations: string[] | null): Promise<Published> => {
  const resolved = await resolveAnnouncement(row, locations)

  if ('problem' in resolved) return resolved

  const { data, error } = await db().rpc('forge_msg_announcement_publish', {
    p_organization_id: row.organization_id,
    p_actor_user_id: actorUserId,
    p_id: row.id,
    p_recipients: resolved.list,
    p_updated_at: row.updated_at
  })

  if (!error) return { recipients: Number(data.recipients), texts: Number(data.sms?.queued || 0) }
  if (error.code === '40001' || error.code === 'P0002') return { changed: true }

  if (error.code === '22023') {
    // The same code covers "already sent" and a real problem with the announcement.
    const now = await loadAnnouncement(row.organization_id, row.id)

    return now?.updated_at === row.updated_at ? { problem: error.message } : { changed: true }
  }

  throw new Error('Unable to publish an announcement: ' + (error.code || error.message))
}

// ---------------------------------------------------------------------------
// Recipients
// ---------------------------------------------------------------------------

/** The person's own recipient row, or null when it wasn't sent to them. */
export const myRecipient = async (organizationId: string, userId: string, announcementId: string) => {
  if (!isUuid(announcementId)) return null

  return must(
    await db()
      .from('forge_msg_recipients')
      .select('read_at, acknowledged_at')
      .eq('organization_id', organizationId)
      .eq('announcement_id', announcementId)
      .eq('user_id', userId)
      .maybeSingle(),
    'the announcement'
  ) as { read_at: string | null; acknowledged_at: string | null } | null
}

export type MyAnnouncement = {
  id: string
  announcement_number: string
  title: string
  priority: 'normal' | 'important'
  require_ack: boolean
  ack_due_at: string | null
  expires_at: string | null
  sent_at: string
  read_at: string | null
  acknowledged_at: string | null
}

/** Announcements sent to the person, newest first. */
export const listForMe = async (organizationId: string, userId: string): Promise<MyAnnouncement[]> => {
  const rows = await fetchAllRows(
    () =>
      db()
        .from('forge_msg_recipients')
        .select('id, read_at, acknowledged_at, forge_msg_announcements!inner(id, announcement_number, title, priority, require_ack, ack_due_at, expires_at, sent_at, status)')
        .eq('organization_id', organizationId)
        .eq('user_id', userId)
        .eq('forge_msg_announcements.status', 'sent')
        .order('id'),
    'Unable to load your announcements'
  )

  return rows
    .map((row: any) => ({ ...row.forge_msg_announcements, read_at: row.read_at, acknowledged_at: row.acknowledged_at }) as MyAnnouncement)
    .sort((a, b) => b.sent_at.localeCompare(a.sent_at))
}

const EMAIL_STATUS: Record<string, string> = { pending: 'Waiting to be sent', sent: 'Handed to the email provider', failed: 'Failed' }

const SMS_STATUS: Record<string, string> = {
  pending: 'Waiting to be sent',
  sending: 'Being sent',
  sent: 'Handed to the text provider',
  failed: 'Failed',
  expired: 'Not sent in time',
  canceled: 'Canceled',
  uncertain: 'May or may not have been sent; not sent again'
}

/** A stored reason, without any phone number a provider put in it. */
const safeReason = (value: string | null) => (value || '').replace(/\+?\d[\d\s().-]{5,}\d/g, '[number]').slice(0, 300)

export type RecipientRow = {
  id: string
  user_id: string | null
  name: string
  location_id: string | null
  read_at: string | null
  acknowledged_at: string | null
  reminded_at: string | null
  email: string
  text: string
  phone: string
}

/** Everyone a sent announcement went to, with what happened to their email and text. Only for its senders. */
export const announcementRecipients = async (row: Announcement): Promise<RecipientRow[]> => {
  const [recipients, deliveries, texts] = await Promise.all([
    fetchAllRows(
      () =>
        db()
          .from('forge_msg_recipients')
          .select('id, user_id, personnel_id, name, location_id, email_queued, read_at, acknowledged_at, reminded_at')
          .eq('organization_id', row.organization_id)
          .eq('announcement_id', row.id)
          .order('name')
          .order('id'),
      'Unable to load the recipients'
    ),
    fetchAllRows(
      () =>
        db()
          .from('forge_notification_deliveries')
          .select('id, recipient_user_id, status, last_error, forge_notification_events!inner(id)')
          .eq('channel', 'email')
          .eq('forge_notification_events.source_module', 'messaging')
          .eq('forge_notification_events.event_type', 'announcement_sent')
          .eq('forge_notification_events.resource_id', row.id)
          .order('id'),
      'Unable to load the emails'
    ),
    row.send_sms
      ? fetchAllRows(
          () =>
            db()
              .from('forge_sms_outbox')
              .select('id, personnel_id, phone, status, last_error')
              .eq('organization_id', row.organization_id)
              .eq('purpose', 'announcements')
              .eq('source_id', row.id)
              .order('id'),
          'Unable to load the texts'
        )
      : Promise.resolve([])
  ])

  const emails = new Map<string, any>(deliveries.map((item: any) => [item.recipient_user_id, item]))
  const byPerson = new Map<string, any>(texts.filter((item: any) => item.personnel_id).map((item: any) => [item.personnel_id, item]))
  const byPhone = new Map<string, any>(texts.map((item: any) => [item.phone, item]))

  // Two people can share a phone, and it gets one text. Look up the numbers of people without their own.
  const sharing = new Map<string, any>()
  const missing = texts.length ? recipients.map((item: any) => item.personnel_id).filter((id: string | null) => id && !byPerson.has(id)) : []

  for (const chunk of inChunks(missing as string[])) {
    const people = must(await db().from('forge_personnel').select('id, phone').eq('organization_id', row.organization_id).in('id', chunk), 'the numbers') as any[]

    for (const person of people) {
      const shared = byPhone.get(toE164(person.phone) || '')

      if (shared) sharing.set(person.id, shared)
    }
  }

  const describe = (item: any, labels: Record<string, string>) => {
    const reason = safeReason(item.last_error)

    if (item.status === 'skipped') return /provider/i.test(reason) ? 'Skipped: no provider' : `Skipped: ${reason || 'no reason recorded'}`
    if (item.status === 'failed' && reason) return `${labels.failed}: ${reason}`

    return labels[item.status] || item.status
  }

  return recipients.map((person: any) => {
    const email = person.user_id ? emails.get(person.user_id) : null
    const own = byPerson.get(person.personnel_id)
    const shared = own ? null : sharing.get(person.personnel_id)
    const text = own || shared

    return {
      id: person.id,
      user_id: person.user_id,
      name: person.name,
      location_id: person.location_id,
      read_at: person.read_at,
      acknowledged_at: person.acknowledged_at,
      reminded_at: person.reminded_at,
      email: email ? describe(email, EMAIL_STATUS) : !person.user_id ? 'No account' : row.send_email ? 'Not emailed (their preference)' : 'Not emailed',
      text: text ? describe(text, SMS_STATUS) + (shared ? ' (shared phone)' : '') : row.send_sms ? 'Not texted' : '',
      phone: text ? maskPhone(text.phone) : ''
    }
  })
}
