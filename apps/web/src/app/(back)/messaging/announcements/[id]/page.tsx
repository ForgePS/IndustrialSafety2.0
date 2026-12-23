import type { Metadata } from 'next'
import Link from 'next/link'
import { notFound } from 'next/navigation'
import { Badge } from '@repo/ui/components/ui/badge'
import { Button } from '@repo/ui/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@repo/ui/components/ui/card'

import { AnnouncementControls, AnnouncementSeen } from '@/components/messaging/AnnouncementActions'
import { count, formatWhen } from '@/components/messaging/format'
import MsgTabs from '@/components/messaging/MsgTabs'
import { LinkedText } from '@/components/messaging/ThreadMessages'
import { appPath } from '@/lib/appPath'
import { msgPage } from '@/lib/forgeMessagingAccess'
import type { Announcement } from '@/lib/forgeMessagingAnnounce'
import { announcementRecipients, isSenderOf, loadAnnouncement, myRecipient } from '@/lib/forgeMessagingAnnounce'
import { ANNOUNCEMENT_STATUS_LABELS, readSummary } from '@/lib/forgeMessagingRules'
import { companyTimeZone, departmentNameMap, findPeople, groupsById, locationNameMap } from '@/lib/forgeMessagingServer'

export const metadata: Metadata = { title: 'Announcement' }

const PER_PAGE = 100

/** What its senders see: the audience as written, how it was sent, and who it went to. */
const SenderDetails = async ({ row, timeZone, page }: { row: Announcement; timeZone: string; page: number }) => {
  const { audience } = row

  const [locations, departments, groups, people, recipients] = await Promise.all([
    locationNameMap(row.organization_id),
    audience.departmentIds.length ? departmentNameMap(row.organization_id) : new Map<string, string>(),
    groupsById(row.organization_id, row.group_ids),
    findPeople(row.organization_id, 'employees', { ids: audience.personnelIds }),
    row.status === 'sent' ? announcementRecipients(row) : null
  ])

  const parts = [
    audience.locationIds.length ? 'Locations: ' + audience.locationIds.map(id => locations.get(id) || 'Deleted location').join(', ') : '',
    audience.departmentIds.length ? 'Departments: ' + audience.departmentIds.map(id => departments.get(id) || 'Deleted department').join(', ') : '',
    row.group_ids.length ? 'Groups: ' + row.group_ids.map(id => (groups.get(id) ? groups.get(id)!.name + (groups.get(id)!.archived_at ? ' (archived)' : '') : 'Deleted group')).join(', ') : '',
    audience.personnelIds.length
      ? 'Employees: ' +
        people
          .slice(0, 20)
          .map(person => person.name)
          .join(', ') +
        (audience.personnelIds.length > Math.min(people.length, 20) ? ` and ${audience.personnelIds.length - Math.min(people.length, 20)} more` : '')
      : ''
  ].filter(Boolean)

  const summary = recipients ? readSummary(recipients) : null
  const pages = Math.max(1, Math.ceil((recipients?.length || 0) / PER_PAGE))
  const current = Math.min(page, pages)

  return (
    <>
      <Card data-announcement-sender>
        <CardHeader>
          <CardTitle className='text-lg'>For senders</CardTitle>
        </CardHeader>
        <CardContent className='flex flex-col gap-2 text-sm'>
          <p className='break-words'>
            <strong>Audience:</strong> {audience.scope === 'company' ? 'Everyone in the company' : parts.join('. ') || 'Nobody chosen'}
          </p>
          <p>
            <strong>Sent by:</strong> Forge{row.send_email ? ', email' : ''}
            {row.send_sms ? ', text' : ''}
          </p>
          {row.sms_text ? (
            <p className='break-words'>
              <strong>Text:</strong> {row.sms_text}
            </p>
          ) : null}
          {summary ? (
            <p
              data-announcement-summary
              data-total={summary.total}
              data-online={summary.online}
              data-text-only={summary.textOnly}
              data-read={summary.read}
              data-acknowledged={summary.acknowledged}
            >
              {count(summary.total, 'person', 'people')}. {summary.read} of {summary.online} with an account read it.
              {row.require_ack ? ` ${summary.acknowledged} (${summary.ackPercent}%) acknowledged it.` : ''}
              {summary.textOnly ? ` ${summary.textOnly} reached by text only, so reading isn't tracked.` : ''}
            </p>
          ) : null}
        </CardContent>
      </Card>
      {recipients ? (
        <Card>
          <CardHeader className='flex flex-row flex-wrap items-center justify-between gap-3'>
            <CardTitle className='text-lg'>Recipients</CardTitle>
            <Button asChild size='sm' variant='outline'>
              <a href={appPath(`/messaging/announcements/${row.id}/export`)} data-announcement-export>
                Export CSV
              </a>
            </Button>
          </CardHeader>
          <CardContent className='flex flex-col gap-3'>
            <p className='text-textSecondary text-xs'>&quot;Handed to the provider&quot; means the email or text service accepted it. It doesn&apos;t mean it was delivered.</p>
            <div className='overflow-x-auto'>
              <table className='w-full text-left text-sm'>
                <thead className='text-textSecondary text-xs'>
                  <tr>
                    <th className='p-2'>Name</th>
                    <th className='p-2'>Location</th>
                    <th className='p-2'>Read</th>
                    {row.require_ack ? <th className='p-2'>Acknowledged</th> : null}
                    <th className='p-2'>Email</th>
                    {row.send_sms ? <th className='p-2'>Text</th> : null}
                  </tr>
                </thead>
                <tbody className='divide-y'>
                  {recipients.slice((current - 1) * PER_PAGE, current * PER_PAGE).map(person => (
                    <tr key={person.id} data-recipient={person.name}>
                      <td className='p-2 font-medium'>{person.name}</td>
                      <td className='p-2'>{(person.location_id && locations.get(person.location_id)) || ''}</td>
                      <td className='p-2' data-recipient-read={Boolean(person.read_at)}>
                        {person.user_id ? formatWhen(person.read_at, timeZone) || 'Not yet' : 'Text only'}
                      </td>
                      {row.require_ack ? (
                        <td className='p-2' data-recipient-acknowledged={Boolean(person.acknowledged_at)}>
                          {person.user_id ? formatWhen(person.acknowledged_at, timeZone) || (person.reminded_at ? 'Not yet (reminded)' : 'Not yet') : 'Text only'}
                        </td>
                      ) : null}
                      <td className='p-2' data-recipient-email>
                        {person.email}
                      </td>
                      {row.send_sms ? (
                        <td className='p-2' data-recipient-text>
                          {person.text} {person.phone}
                        </td>
                      ) : null}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {pages > 1 ? (
              <div className='flex items-center gap-3 text-sm'>
                {current > 1 ? <Link href={`/messaging/announcements/${row.id}?page=${current - 1}`}>Previous</Link> : null}
                <span>
                  Page {current} of {pages}
                </span>
                {current < pages ? <Link href={`/messaging/announcements/${row.id}?page=${current + 1}`}>Next</Link> : null}
              </div>
            ) : null}
          </CardContent>
        </Card>
      ) : null}
    </>
  )
}

/**
 * Port slice 26: one announcement. Someone it was sent to can open it whatever their permissions, and sees only the
 * announcement. Its senders also see the audience, recipients and delivery. Anyone else gets a 404.
 */
const AnnouncementPage = async ({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> }) => {
  const [who, { id }, query] = await Promise.all([msgPage(), params, searchParams])
  const [row, mine] = await Promise.all([loadAnnouncement(who.organizationId, id), myRecipient(who.organizationId, who.userId, id)])

  if (!row) notFound()
  const groups = who.rights.announce ? await groupsById(who.organizationId, row.group_ids) : new Map()
  const sender = isSenderOf(who.rights.announce, who.userId, row, groups)
  const recipient = row.status === 'sent' ? mine : null

  if (!sender && !recipient) notFound()
  const timeZone = await companyTimeZone(who.organizationId)
  const expired = Boolean(row.expires_at && Date.parse(row.expires_at) <= Date.now())

  return (
    <div className='flex min-w-0 flex-col gap-6'>
      <div>
        <Link href={recipient ? '/messaging/announcements' : '/messaging/announcements?view=sent'} className='text-textSecondary text-sm hover:underline'>
          ← Announcements
        </Link>
        <h1 className='text-textPrimary mt-2 text-3xl font-bold break-words' data-announcement-title>
          {row.title}
        </h1>
        <p className='text-textSecondary mt-2 text-sm'>
          {row.announcement_number}
          {row.sent_at ? ` · ${formatWhen(row.sent_at, timeZone)}` : ''}
          {row.status === 'scheduled' ? ` · Scheduled for ${formatWhen(row.scheduled_for, timeZone)}` : ''}
        </p>
        <div className='mt-2 flex flex-wrap gap-2'>
          {row.status !== 'sent' ? (
            <Badge variant='secondary' data-announcement-status={row.status}>
              {ANNOUNCEMENT_STATUS_LABELS[row.status]}
            </Badge>
          ) : null}
          {row.priority === 'important' ? <Badge variant='destructive'>Important</Badge> : null}
          {expired ? (
            <Badge variant='secondary' data-announcement-expired>
              Expired {formatWhen(row.expires_at, timeZone)}
            </Badge>
          ) : null}
        </div>
      </div>
      <MsgTabs active='announcements' rights={who.rights} />
      {sender && row.problem ? (
        <p className='border-error text-error rounded-md border p-3 text-sm' data-announcement-row-problem>
          It wasn&apos;t sent: {row.problem}
        </p>
      ) : null}
      <Card>
        <CardContent className='flex flex-col gap-4 pt-6'>
          <div className='text-sm break-words whitespace-pre-wrap [overflow-wrap:anywhere]' data-announcement-body>
            <LinkedText text={row.body} />
          </div>
          {row.require_ack ? (
            <p className='text-textSecondary text-sm' data-my-acknowledgment={Boolean(recipient?.acknowledged_at)}>
              {recipient?.acknowledged_at
                ? `You acknowledged this on ${formatWhen(recipient.acknowledged_at, timeZone)}.`
                : `Needs an acknowledgment${row.ack_due_at ? ` by ${formatWhen(row.ack_due_at, timeZone)}` : ''}.`}
            </p>
          ) : null}
          {recipient ? <AnnouncementSeen id={row.id} unread={!recipient.read_at} needsAck={row.require_ack && !recipient.acknowledged_at} /> : null}
        </CardContent>
      </Card>
      {sender && (row.status === 'draft' || row.status === 'scheduled') ? (
        <AnnouncementControls key={row.updated_at} id={row.id} status={row.status} version={row.updated_at} timeZone={timeZone} />
      ) : null}
      {sender ? <SenderDetails row={row} timeZone={timeZone} page={Math.max(1, Math.trunc(Number(query.page)) || 1)} /> : null}
    </div>
  )
}

export default AnnouncementPage
