import { NextResponse } from 'next/server'

import { formatWhen } from '@/components/messaging/format'
import { csvResponse } from '@/lib/forgeCsv'
import { msgSession } from '@/lib/forgeMessagingAccess'
import { announcementRecipients, loadAsSender } from '@/lib/forgeMessagingAnnounce'
import { companyTimeZone, locationNameMap, msgAudit } from '@/lib/forgeMessagingServer'

export const dynamic = 'force-dynamic'

const notFound = () => NextResponse.json({ error: 'Not found.' }, { status: 404, headers: { 'Cache-Control': 'private, no-store' } })

/** Port slice 26: a sent announcement's recipients as a CSV, for its senders. csvResponse makes formulas harmless. */
export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const who = await msgSession()
    const row = who ? await loadAsSender(who.organizationId, who.userId, who.rights.announce, (await params).id) : null

    if (!who || !row || row.status !== 'sent') return notFound()

    const [recipients, locations, timeZone] = await Promise.all([
      announcementRecipients(row),
      locationNameMap(who.organizationId),
      companyTimeZone(who.organizationId)
    ])

    await msgAudit(who, 'announcement.exported', 'forge_msg_announcement', row.id, { announcement_number: row.announcement_number, recipients: recipients.length })

    return csvResponse(
      `${row.announcement_number}-recipients.csv`,
      ['Name', 'Location', 'Read', 'Acknowledged', 'Reminded', 'Email', 'Text', 'Phone'],
      recipients.map(person => [
        person.name,
        (person.location_id && locations.get(person.location_id)) || '',
        person.user_id ? formatWhen(person.read_at, timeZone) : 'Text only',
        person.user_id ? formatWhen(person.acknowledged_at, timeZone) : 'Text only',
        formatWhen(person.reminded_at, timeZone),
        person.email,
        person.text,
        person.phone
      ])
    )
  } catch (failure) {
    console.error('[messaging] export', (failure as Error).message)

    return NextResponse.json({ error: 'Unable to export the recipients.' }, { status: 500 })
  }
}
