'use server'

import { after } from 'next/server'

import { EXCLUSION_LABELS, isUuid } from '@/lib/forgeEmergencyRules'
import type { MsgSession } from '@/lib/forgeMessagingAccess'
import { msgSession } from '@/lib/forgeMessagingAccess'
import type { Announcement } from '@/lib/forgeMessagingAnnounce'
import { audienceIsCompanys, cleanAnnounceAudience, companyInstant, loadAsSender, publishAnnouncement, resolveAnnouncement } from '@/lib/forgeMessagingAnnounce'
import { markNoticesRead } from '@/lib/forgeMessagingNotify'
import { announceScopeProblem, cleanAnnouncement, withGroups } from '@/lib/forgeMessagingRules'
import type { PickerPerson, SmsState } from '@/lib/forgeMessagingServer'
import { companyTimeZone, findPeople, msgAudit, msgRpc, smsState, usableGroups } from '@/lib/forgeMessagingServer'
import { pushNow } from '@/lib/forgePush'
import { dispatchSms } from '@/lib/forgeSms'

/**
 * Port slice 26: announcement actions. Writing, scheduling and sending need messaging.announce, and a location-scoped
 * person reaches only their own locations. Opening and acknowledging need only to have been sent it.
 */

type Result = { error?: string; message?: string; id?: string }
type Sender = MsgSession & { rights: { announce: NonNullable<MsgSession['rights']['announce']> } }

const NO_RIGHT = "You don't have permission to send announcements."
const NOT_FOUND = 'Announcement not found.'
const CHANGED = 'The announcement changed. Check it and try again.'
const FAILED = 'That did not work. Check the announcement before trying again.'

const senderSession = async () => {
  const who = await msgSession()

  return who?.rights.announce ? (who as Sender) : null
}

/** Logs a failure and answers with something plain. The error is a database message, never an announcement's text. */
const failed = (what: string, failure: unknown): Result => {
  console.error('[messaging]', what, (failure as Error).message)

  return { error: FAILED }
}

/** Employees for an audience or a saved group. People can be at any site, so this needs company-wide rights. */
export const searchEmployees = async (query: string): Promise<PickerPerson[]> => {
  const who = await msgSession()

  if (!who || (!who.rights.manage && who.rights.announce?.locations !== null)) return []

  return findPeople(who.organizationId, 'employees', { query: typeof query === 'string' ? query.trim() : '' })
}

/** Saves a draft. Saving a scheduled announcement makes it a draft again. */
export const saveAnnouncement = async (id: string | null, raw: Record<string, unknown>): Promise<Result> => {
  const who = await senderSession()

  if (!who) return { error: NO_RIGHT }
  if (!raw || typeof raw !== 'object') return { error: 'Reload the page and try again.' }

  try {
    const { organizationId, userId } = who
    const { announce } = who.rights
    const existing = id ? await loadAsSender(organizationId, userId, announce, id) : null

    if (id && !existing) return { error: NOT_FOUND }
    const timeZone = await companyTimeZone(organizationId)
    const ackDueAt = raw.requireAck === true ? companyInstant(raw.ackDueAt, timeZone) : null
    const expiresAt = companyInstant(raw.expiresAt, timeZone)

    if (ackDueAt === undefined || expiresAt === undefined) return { error: "Enter a valid date and time. A time skipped when the clocks change doesn't exist." }
    const input = cleanAnnouncement({ ...raw, ackDueAt, expiresAt })

    if ('error' in input) return { error: input.error }
    const chosen = cleanAnnounceAudience(raw.audience, input.groupIds)

    if ('error' in chosen) return { error: chosen.error }
    const usable = new Map((await usableGroups(organizationId, announce)).map(group => [group.id, group]))

    if (chosen.groupIds.some(groupId => !usable.has(groupId))) return { error: "A saved group in the audience is gone, or you can't send to it. Remove it and save again." }

    const problem = announceScopeProblem(
      withGroups(
        chosen.audience,
        chosen.groupIds.map(groupId => usable.get(groupId)!)
      ),
      announce.locations
    )

    if (problem) return { error: problem }
    if (!(await audienceIsCompanys(organizationId, chosen.audience))) return { error: 'Everyone and everything in the audience must belong to the company.' }
    if (input.sendSms && (await smsState(organizationId)) !== 'on') return { error: "Texts can't be sent right now. Turn off the text message and save again." }

    const saved = await msgRpc<string>('forge_msg_announcement_save', {
      p_organization_id: organizationId,
      p_actor_user_id: userId,
      p_id: existing?.id || null,
      p_data: {
        title: input.title,
        body: input.body,
        sms_text: input.smsText,
        priority: input.priority,
        audience: chosen.audience,
        group_ids: chosen.groupIds,
        send_email: input.sendEmail,
        send_sms: input.sendSms,
        require_ack: input.requireAck,
        ack_due_at: input.ackDueAt,
        expires_at: input.expiresAt
      }
    })

    if (!saved.data) return { error: saved.error || 'Unable to save the announcement.' }

    await msgAudit(who, existing ? 'announcement.updated' : 'announcement.created', 'forge_msg_announcement', saved.data, {
      scope: chosen.audience.scope,
      locations: chosen.audience.locationIds.length,
      departments: chosen.audience.departmentIds.length,
      people: chosen.audience.personnelIds.length,
      groups: chosen.groupIds.length,
      send_email: input.sendEmail,
      send_sms: input.sendSms,
      require_ack: input.requireAck
    })

    return { id: saved.data, message: 'Draft saved.' }
  } catch (failure) {
    return failed('saving an announcement', failure)
  }
}

export type AnnouncePreview = {
  error?: string

  /** The version that was checked. Sending or scheduling refuses any other. */
  version?: string
  people?: number
  sample?: string[]
  texts?: number
  smsState?: SmsState
  excluded?: { reason: string; label: string; count: number; names: string[] }[]
}

/** Who a saved announcement would reach now. Uses the same code as sending. */
export const previewAnnouncement = async (id: string): Promise<AnnouncePreview> => {
  const who = await senderSession()

  if (!who) return { error: NO_RIGHT }

  try {
    const row = await loadAsSender(who.organizationId, who.userId, who.rights.announce, id)

    if (!row) return { error: NOT_FOUND }
    if (row.status !== 'draft' && row.status !== 'scheduled') return { error: CHANGED }
    const resolved = await resolveAnnouncement(row, who.rights.announce.locations)

    if ('problem' in resolved) return { error: resolved.problem }

    return {
      version: row.updated_at,
      people: resolved.recipients.length,
      sample: resolved.recipients.slice(0, 5).map(person => person.name),
      texts: resolved.texts,
      smsState: row.send_sms ? await smsState(who.organizationId) : undefined,
      excluded: Object.entries(resolved.byReason)
        .filter(([, total]) => total > 0)
        .map(([reason, total]) => ({
          reason,
          label: EXCLUSION_LABELS[reason as keyof typeof EXCLUSION_LABELS] || reason,
          count: total,
          names: resolved.exclusions
            .filter(person => person.reason === reason)
            .slice(0, 5)
            .map(person => person.name)
        }))
    }
  } catch (failure) {
    return { error: failed('previewing an announcement', failure).error }
  }
}

/**
 * Loads the announcement for someone who can send it and checks that it is still the version they saw. The version is
 * only compared: later steps use the database's own value.
 */
const withVersion = async (id: string, version: string, run: (who: Sender, row: Announcement) => Promise<Result>): Promise<Result> => {
  const who = await senderSession()

  if (!who) return { error: NO_RIGHT }

  try {
    const row = await loadAsSender(who.organizationId, who.userId, who.rights.announce, id)

    if (!row) return { error: NOT_FOUND }
    if (row.updated_at !== version) return { error: CHANGED }

    return await run(who, row)
  } catch (failure) {
    return failed('changing an announcement', failure)
  }
}

const setStatus = async (who: Sender, row: Announcement, action: 'schedule' | 'unschedule' | 'cancel', at: string | null = null) =>
  msgRpc('forge_msg_announcement_status', {
    p_organization_id: who.organizationId,
    p_actor_user_id: who.userId,
    p_id: row.id,
    p_action: action,
    p_at: at,
    p_problem: null,
    p_updated_at: row.updated_at
  })

export const sendAnnouncement = async (id: string, version: string) =>
  withVersion(id, version, async (who, row) => {
    const result = await publishAnnouncement(row, who.userId, who.rights.announce.locations)

    if ('changed' in result) return { error: CHANGED }
    if ('problem' in result) return { error: result.problem }

    await msgAudit(who, 'announcement.sent', 'forge_msg_announcement', row.id, {
      announcement_number: row.announcement_number,
      recipients: result.recipients,
      texts: result.texts,
      scheduled: false
    })

    // The scheduled jobs send anything these don't.
    after(() => pushNow())

    if (result.texts) {
      after(() =>
        dispatchSms({ organizationId: who.organizationId }).catch(failure => {
          console.error('[messaging] sending texts', (failure as Error).message)
        })
      )
    }

    return { message: `Sent to ${result.recipients.toLocaleString('en-US')} ${result.recipients === 1 ? 'person' : 'people'}.` }
  })

/** Schedules it for a time in the company's time zone, after the same checks as sending. */
export const scheduleAnnouncement = async (id: string, version: string, localTime: string) =>
  withVersion(id, version, async (who, row) => {
    const at = companyInstant(localTime, await companyTimeZone(who.organizationId))

    if (!at) return { error: 'Choose a valid date and time.' }
    const resolved = await resolveAnnouncement(row, who.rights.announce.locations)

    if ('problem' in resolved) return { error: resolved.problem }
    const result = await setStatus(who, row, 'schedule', at)

    if (result.error) return { error: result.error }
    await msgAudit(who, 'announcement.scheduled', 'forge_msg_announcement', row.id, { announcement_number: row.announcement_number, scheduled_for: at })

    return { message: 'Scheduled.' }
  })

/** Makes a scheduled announcement a draft again. */
export const unscheduleAnnouncement = async (id: string, version: string) =>
  withVersion(id, version, async (who, row) => {
    const result = await setStatus(who, row, 'unschedule')

    if (result.error) return { error: result.error }
    await msgAudit(who, 'announcement.unscheduled', 'forge_msg_announcement', row.id, { announcement_number: row.announcement_number })

    return { message: 'It is a draft again.' }
  })

export const cancelAnnouncement = async (id: string, version: string) =>
  withVersion(id, version, async (who, row) => {
    const result = await setStatus(who, row, 'cancel')

    if (result.error) return { error: result.error }
    await msgAudit(who, 'announcement.canceled', 'forge_msg_announcement', row.id, { announcement_number: row.announcement_number })

    return { message: 'Canceled. It will not be sent.' }
  })

/** A recipient opened it, or acknowledged it. Called by the open page, never while it is rendering. */
export const announcementSeen = async (id: string, acknowledge: boolean): Promise<Result> => {
  const who = await msgSession()

  if (!who || !isUuid(id)) return { error: NOT_FOUND }

  const result = await msgRpc('forge_msg_announcement_seen', {
    p_organization_id: who.organizationId,
    p_user_id: who.userId,
    p_id: id,
    p_acknowledge: acknowledge === true
  })

  if (result.error) return { error: result.error }
  await markNoticesRead(who.organizationId, who.userId, '/messaging/announcements/' + id)

  return acknowledge === true ? { message: 'Acknowledged. Thank you.' } : {}
}
