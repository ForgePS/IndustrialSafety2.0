import type { AnnouncementValues } from '@/components/messaging/AnnouncementForm'
import { companyDepartments, companyLocations } from '@/lib/forgeEmergency'
import type { Grant } from '@/lib/forgeMessagingAccess'
import type { Announcement } from '@/lib/forgeMessagingAnnounce'
import { companyTimeZone, findPeople, listMsgTemplates, smsState, usableGroups } from '@/lib/forgeMessagingServer'
import { isoToLocalDateTime } from '@/lib/forgePermitRules'

/** What the compose and edit pages pass to the form. Anything in a saved audience that can't be used now is left out and named in the warnings. */
export const announcementFormProps = async (organizationId: string, grant: Grant, row: Announcement | null) => {
  const companyWide = grant.locations === null

  const [allLocations, departments, groups, templates, sms, timeZone, people] = await Promise.all([
    companyLocations(organizationId),
    companyWide ? companyDepartments(organizationId) : Promise.resolve([]),
    usableGroups(organizationId, grant),
    listMsgTemplates(organizationId),
    smsState(organizationId),
    companyTimeZone(organizationId),
    row && companyWide ? findPeople(organizationId, 'employees', { ids: row.audience.personnelIds }) : Promise.resolve([])
  ])

  const locations = allLocations.filter(location => !grant.locations || grant.locations.includes(location.id))
  const warnings: string[] = []

  const keep = (ids: string[], options: { id: string }[], what: string) => {
    const kept = ids.filter(id => options.some(option => option.id === id))

    if (kept.length < ids.length) warnings.push(`${ids.length - kept.length} of the ${what} in the saved audience can't be used any more. Check who it is for before you save.`)

    return kept
  }

  const audience = {
    locationIds: keep(row?.audience.locationIds || [], locations, 'locations'),
    departmentIds: keep(row?.audience.departmentIds || [], departments, 'departments'),
    people
  }

  keep(row?.audience.personnelIds || [], people, 'people')
  if (row?.audience.scope === 'company' && !companyWide) warnings.push('This was for the whole company, which you can no longer send to. Pick your locations.')

  const initial: AnnouncementValues = {
    title: row?.title || '',
    body: row?.body || '',
    priority: row?.priority || 'normal',
    scope: companyWide && row?.audience.scope !== 'targeted' ? 'company' : 'targeted',
    audience,
    groupIds: keep(row?.group_ids || [], groups, 'saved groups'),
    sendEmail: row?.send_email ?? true,
    sendSms: row?.send_sms ?? false,
    smsText: row?.sms_text || '',
    requireAck: row?.require_ack ?? false,
    ackDueAt: isoToLocalDateTime(row?.ack_due_at, timeZone),
    expiresAt: isoToLocalDateTime(row?.expires_at, timeZone)
  }

  return {
    id: row?.id || null,
    initial,
    templates,
    locations: locations.map(({ id, name }) => ({ id, name })),
    departments: departments.map(({ id, name }) => ({ id, name })),
    groups: groups.map(({ id, name }) => ({ id, name })),
    companyWide,
    sms,
    timeZone,
    warnings
  }
}
