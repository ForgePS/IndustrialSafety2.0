'use client'

import { Fragment } from 'react'

import { formatDay, formatSize, formatTime } from '@/components/messaging/format'
import { appPath } from '@/lib/appPath'
import { linkParts, messagePreview } from '@/lib/forgeMessagingRules'
import type { ThreadMember, ThreadMessage, ThreadReply } from '@/lib/forgeMessagingServer'

const GROUP_MS = 5 * 60_000

/** Text with its web addresses as links. Built from parts, never from HTML. */
export const LinkedText = ({ text }: { text: string }) => (
  <>
    {linkParts(text).map((part, index) =>
      part.href ? (
        <a key={index} href={part.href} target='_blank' rel='noopener noreferrer nofollow' className='text-primary break-all underline'>
          {part.text}
        </a>
      ) : (
        <Fragment key={index}>{part.text}</Fragment>
      )
    )}
  </>
)

export const replyPreview = (reply: ThreadReply) =>
  messagePreview({ body: reply.body, removed_at: reply.removed ? 'removed' : null, links: Array(reply.links).fill(''), files: reply.files })

/**
 * Port slice 26: the messages, oldest first. Ones from the same person within five minutes are grouped under one name.
 * "Read by" shows under the person's newest message.
 */
const ThreadMessages = ({
  messages,
  members,
  userId,
  timeZone,
  onReply,
  onRemove
}: {
  messages: ThreadMessage[]
  members: ThreadMember[]
  userId: string
  timeZone: string
  onReply: (message: ThreadMessage) => void
  onRemove: (message: ThreadMessage) => void
}) => {
  const mine = [...messages].reverse().find(message => message.sender_id === userId && !message.removed)
  const readers = mine ? members.filter(member => member.id !== userId && member.last_read_seq >= mine.seq) : []

  return (
    <ol className='flex flex-col gap-1' data-messages={messages.length}>
      {messages.map((message, index) => {
        const before = messages[index - 1]
        const day = formatDay(message.created_at, timeZone)
        const newDay = !before || formatDay(before.created_at, timeZone) !== day
        const grouped = !newDay && before.sender_id === message.sender_id && before.sender_name === message.sender_name && Date.parse(message.created_at) - Date.parse(before.created_at) < GROUP_MS

        return (
          <li key={message.id} data-message={message.seq} data-message-removed={message.removed || undefined} data-message-grouped={grouped || undefined}>
            {newDay ? <p className='text-textSecondary my-3 text-center text-xs'>{day}</p> : null}
            <div className={'group rounded-md px-2 py-1 ' + (message.sender_id === userId ? 'bg-primary/5' : '') + (grouped ? '' : ' mt-2')}>
              {grouped ? null : (
                <p className='text-sm'>
                  <span className='font-semibold break-words'>{message.sender_id === userId ? 'You' : message.sender_name}</span>{' '}
                  <span className='text-textSecondary text-xs'>{formatTime(message.created_at, timeZone)}</span>
                </p>
              )}
              {message.removed ? (
                <p className='text-textSecondary text-sm italic'>Message removed</p>
              ) : (
                <>
                  {message.reply ? (
                    <blockquote className='text-textSecondary my-1 truncate border-l-2 pl-2 text-xs' data-message-reply>
                      {message.reply.sender_name}: {replyPreview(message.reply)}
                    </blockquote>
                  ) : null}
                  {message.body ? (
                    <p className='text-sm break-words whitespace-pre-wrap [overflow-wrap:anywhere]' data-message-body>
                      <LinkedText text={message.body} />
                    </p>
                  ) : null}
                  {message.links.map(link => (
                    <p key={link} className='text-sm' data-message-link>
                      <LinkedText text={link} />
                    </p>
                  ))}
                  {message.files.map(file => (
                    <p key={file.id} className='text-sm'>
                      <a href={appPath('/messaging/files/' + file.id)} target='_blank' rel='noopener noreferrer' className='text-primary break-all underline' data-message-file={file.name}>
                        {file.name}
                      </a>{' '}
                      <span className='text-textSecondary text-xs'>{formatSize(file.size)}</span>
                    </p>
                  ))}
                  <div className='text-textSecondary flex gap-3 text-xs'>
                    <button type='button' className='hover:underline' onClick={() => onReply(message)} data-message-action='reply'>
                      Reply
                    </button>
                    {message.sender_id === userId ? (
                      <button type='button' className='hover:underline' onClick={() => onRemove(message)} data-message-action='remove'>
                        Remove
                      </button>
                    ) : null}
                  </div>
                </>
              )}
            </div>
            {message.id === mine?.id ? (
              <p className='text-textSecondary px-2 text-xs' data-read-by={readers.length}>
                {readers.length
                  ? `Read by ${readers
                      .slice(0, 5)
                      .map(member => member.name)
                      .join(', ')}${readers.length > 5 ? ` and ${readers.length - 5} more` : ''}`
                  : 'Not read yet'}
              </p>
            ) : null}
          </li>
        )
      })}
    </ol>
  )
}

export default ThreadMessages
