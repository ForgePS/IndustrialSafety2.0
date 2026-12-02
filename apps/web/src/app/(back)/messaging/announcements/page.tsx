import type { Metadata } from 'next'
import Link from 'next/link'
import { Badge } from '@repo/ui/components/ui/badge'
import { Button } from '@repo/ui/components/ui/button'

import { count, formatWhen } from '@/components/messaging/format'
import MsgTabs from '@/components/messaging/MsgTabs'
import { msgPage } from '@/lib/forgeMessagingAccess'
import type { AnnouncementListItem, MyAnnouncement } from '@/lib/forgeMessagingAnnounce'
import { listAsSender, listForMe } from '@/lib/forgeMessagingAnnounce'
import { ANNOUNCEMENT_STATUS_LABELS } from '@/lib/forgeMessagingRules'
import { companyTimeZone } from '@/lib/forgeMessagingServer'

export const metadata: Metadata = { title: 'Announcements' }

const PER_PAGE = 50
const STATUSES = ['draft', 'scheduled', 'sent', 'canceled']

const isPast = (iso: string | null) => Boolean(iso && Date.parse(iso) <= Date.now())

const ForMe = ({ rows, timeZone }: { rows: MyAnnouncement[]; timeZone: string }) => (
  <ul className='divide-y rounded-md border' data-announcements-for-me={rows.length}>
    {rows.map(row => {
      const needsAck = row.require_ack && !row.acknowledged_at

      return (
        <li key={row.id}>
          <Link
            href={'/messaging/announcements/' + row.id}
            prefetch={false}
            className='hover:bg-muted/50 flex flex-wrap items-start gap-2 p-3'
            data-my-announcement={row.title}
            data-read={Boolean(row.read_at)}
            data-needs-ack={needsAck}
          >
            <div className='min-w-0 flex-1'>
              <div className={'break-words ' + (row.read_at ? 'font-medium' : 'font-bold')}>{row.title}</div>
              <div className='text-textSecondary text-xs'>
                {row.announcement_number} · {formatWhen(row.sent_at, timeZone)}
                {needsAck && row.ack_due_at ? ` · Acknowledge by ${formatWhen(row.ack_due_at, timeZone)}` : ''}
              </div>
            </div>
            <div className='flex flex-wrap gap-1'>
              {row.read_at ? null : <Badge size='sm'>Unread</Badge>}
              {row.priority === 'important' ? (
                <Badge size='sm' variant='destructive'>
                  Important
                </Badge>
              ) : null}
              {needsAck ? (
                <Badge size='sm' variant='destructive'>
                  Needs acknowledgment
                </Badge>
              ) : null}
              {row.require_ack && row.acknowledged_at ? (
                <Badge size='sm' variant='secondary'>
                  Acknowledged
                </Badge>
              ) : null}
              {isPast(row.expires_at) ? (
                <Badge size='sm' variant='secondary'>
                  Expired
                </Badge>
              ) : null}
            </div>
          </Link>
        </li>
      )
    })}
  </ul>
)

const SentByUs = ({ rows, timeZone }: { rows: AnnouncementListItem[]; timeZone: string }) => (
  <ul className='divide-y rounded-md border' data-announcements-sent={rows.length}>
    {rows.map(row => (
      <li key={row.id}>
        <Link href={'/messaging/announcements/' + row.id} prefetch={false} className='hover:bg-muted/50 flex flex-wrap items-start gap-2 p-3' data-our-announcement={row.title}>
          <div className='min-w-0 flex-1'>
            <div className='font-medium break-words'>{row.title}</div>
            <div className='text-textSecondary text-xs'>
              {row.announcement_number} ·{' '}
              {row.status === 'sent'
                ? `Sent ${formatWhen(row.sent_at, timeZone)} to ${count(row.recipient_count, 'person', 'people')}`
                : row.status === 'scheduled'
                  ? `Scheduled for ${formatWhen(row.scheduled_for, timeZone)}`
                  : `Created ${formatWhen(row.created_at, timeZone)}`}
            </div>
            {row.problem ? <div className='text-error text-xs'>{row.problem}</div> : null}
          </div>
          <div className='flex flex-wrap gap-1'>
            <Badge size='sm' variant={row.status === 'sent' ? 'default' : 'secondary'}>
              {ANNOUNCEMENT_STATUS_LABELS[row.status]}
            </Badge>
            {isPast(row.expires_at) ? (
              <Badge size='sm' variant='secondary'>
                Expired
              </Badge>
            ) : null}
          </div>
        </Link>
      </li>
    ))}
  </ul>
)

/** Port slice 26: announcements sent to the person and, for people who can send them, the ones they are a sender of. */
const AnnouncementsPage = async ({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) => {
  const [who, params] = await Promise.all([msgPage(), searchParams])
  const { announce } = who.rights
  const sent = announce && params.view === 'sent' ? announce : null
  const status = sent && STATUSES.includes(String(params.status)) ? String(params.status) : ''

  const [mine, ours, timeZone] = await Promise.all([
    sent ? [] : listForMe(who.organizationId, who.userId),
    sent ? listAsSender(who.organizationId, who.userId, sent) : [],
    companyTimeZone(who.organizationId)
  ])

  const filtered = status ? ours.filter(row => row.status === status) : ours
  const total = sent ? filtered.length : mine.length
  const pages = Math.max(1, Math.ceil(total / PER_PAGE))
  const page = Math.min(Math.max(1, Math.trunc(Number(params.page)) || 1), pages)
  const slice = <T,>(rows: T[]) => rows.slice((page - 1) * PER_PAGE, page * PER_PAGE)

  const link = (change: Record<string, string>) =>
    '/messaging/announcements?' + new URLSearchParams(Object.entries({ view: sent ? 'sent' : '', status, ...change }).filter(([, value]) => value)).toString()

  return (
    <div className='flex flex-col gap-6'>
      <div className='flex flex-wrap items-start justify-between gap-3'>
        <div>
          <h1 className='text-textPrimary text-3xl font-bold'>Announcements</h1>
          <p className='text-textSecondary mt-2'>Company news and notices. Emergencies use emergency alerts instead.</p>
        </div>
        {announce ? (
          <Button asChild>
            <Link href='/messaging/announcements/new'>New announcement</Link>
          </Button>
        ) : null}
      </div>
      <MsgTabs active='announcements' rights={who.rights} />
      {announce ? (
        <div className='flex flex-wrap gap-2'>
          <Button asChild size='sm' variant={sent ? 'outline' : 'default'}>
            <Link href='/messaging/announcements'>For me</Link>
          </Button>
          <Button asChild size='sm' variant={sent ? 'default' : 'outline'}>
            <Link href='/messaging/announcements?view=sent'>Sent by us</Link>
          </Button>
        </div>
      ) : null}
      {sent ? (
        <div className='flex flex-wrap gap-3 text-sm'>
          {['', ...STATUSES].map(key => (
            <Link key={key} href={link({ status: key })} className={key === status ? 'font-semibold underline' : 'text-textSecondary hover:underline'}>
              {key ? ANNOUNCEMENT_STATUS_LABELS[key] : 'All'}
            </Link>
          ))}
        </div>
      ) : null}
      {total ? (
        sent ? (
          <SentByUs rows={slice(filtered)} timeZone={timeZone} />
        ) : (
          <ForMe rows={slice(mine)} timeZone={timeZone} />
        )
      ) : (
        <p className='text-textSecondary text-sm'>{sent ? 'No announcements here yet.' : 'No announcements have been sent to you.'}</p>
      )}
      {pages > 1 ? (
        <div className='flex items-center gap-3 text-sm'>
          {page > 1 ? <Link href={link({ page: String(page - 1) })}>Previous</Link> : null}
          <span>
            Page {page} of {pages}
          </span>
          {page < pages ? <Link href={link({ page: String(page + 1) })}>Next</Link> : null}
        </div>
      ) : null}
    </div>
  )
}

export default AnnouncementsPage
