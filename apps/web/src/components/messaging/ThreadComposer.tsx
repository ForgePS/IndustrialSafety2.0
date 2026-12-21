'use client'

import { useState } from 'react'

import { Button } from '@repo/ui/components/ui/button'
import { toast } from '@repo/ui/utils/toast'

import { field } from '@/components/messaging/format'
import { FILE_ACCEPT, MAX_BODY, MAX_FILE_BYTES, MAX_FILES, MAX_LINKS, messagePreview, safeLink } from '@/lib/forgeMessagingRules'
import type { ThreadMessage } from '@/lib/forgeMessagingServer'
import { appPath } from '@/lib/appPath'

export type Draft = { body: string; links: string[]; files: { id: string; name: string }[]; replyTo: ThreadMessage | null }

export const EMPTY_DRAFT: Draft = { body: '', links: [], files: [], replyTo: null }

/** Port slice 26: write a message, with links, files and an optional reply. Files upload as soon as they are chosen. */
const ThreadComposer = ({
  threadId,
  draft,
  setDraft,
  allowFiles,
  onSend,
  onLost
}: {
  threadId: string
  draft: Draft
  setDraft: (change: (draft: Draft) => Draft) => void
  allowFiles: boolean
  onSend: () => void
  onLost: () => void
}) => {
  const [link, setLink] = useState('')
  const [uploading, setUploading] = useState(0)
  const empty = !draft.body.trim() && !draft.links.length && !draft.files.length

  const addLink = () => {
    const safe = safeLink(link)

    if (!safe) return void toast('error', 'Links must start with http:// or https://.')
    if (draft.links.length >= MAX_LINKS) return void toast('error', `Add at most ${MAX_LINKS} links.`)
    setDraft(current => ({ ...current, links: [...new Set([...current.links, safe])] }))
    setLink('')
  }

  const upload = async (files: File[]) => {
    if (draft.files.length + files.length > MAX_FILES) return void toast('error', `Add at most ${MAX_FILES} files.`)
    setUploading(files.length)

    for (const file of files) {
      try {
        if (file.size > MAX_FILE_BYTES) throw new Error('Each file must be 25 MB or less.')
        const body = new FormData()

        body.append('file', file)
        const response = await fetch(appPath(`/messaging/t/${threadId}/files`), { method: 'POST', body })

        if (response.status === 404) return onLost()
        const json = await response.json().catch(() => ({}))

        if (!response.ok || !json.id) throw new Error(json.error || 'Unable to upload the file. Try again.')
        setDraft(current => ({ ...current, files: [...current.files, { id: json.id, name: json.name }] }))
      } catch (failure) {
        toast('error', `${file.name}: ${failure instanceof TypeError ? 'Unable to upload the file. Try again.' : (failure as Error).message}`)
      } finally {
        setUploading(current => current - 1)
      }
    }
  }

  return (
    <form
      className='flex flex-col gap-2'
      onSubmit={event => {
        event.preventDefault()
        if (!uploading && !empty) onSend()
      }}
      data-thread-composer
    >
      {draft.replyTo ? (
        <p className='text-textSecondary flex items-center gap-2 border-l-2 pl-2 text-xs' data-replying-to>
          <span className='min-w-0 truncate'>
            Replying to {draft.replyTo.sender_name}:{' '}
            {messagePreview({ body: draft.replyTo.body, removed_at: draft.replyTo.removed ? 'removed' : null, links: draft.replyTo.links, files: draft.replyTo.files.length })}
          </span>
          <button type='button' aria-label='Stop replying' onClick={() => setDraft(current => ({ ...current, replyTo: null }))}>
            ×
          </button>
        </p>
      ) : null}
      <textarea
        name='body'
        aria-label='Message'
        placeholder='Write a message'
        rows={3}
        maxLength={MAX_BODY}
        value={draft.body}
        onChange={event => setDraft(current => ({ ...current, body: event.target.value }))}
        className={field}
      />
      {draft.links.length || draft.files.length ? (
        <ul className='flex flex-wrap gap-2'>
          {draft.files.map(file => (
            <li key={file.id} className='bg-muted flex max-w-full items-center gap-2 rounded px-2 py-1 text-xs' data-draft-file={file.name}>
              <span className='truncate'>{file.name}</span>
              <button type='button' aria-label={`Remove ${file.name}`} onClick={() => setDraft(current => ({ ...current, files: current.files.filter(item => item.id !== file.id) }))}>
                ×
              </button>
            </li>
          ))}
          {draft.links.map(item => (
            <li key={item} className='bg-muted flex max-w-full items-center gap-2 rounded px-2 py-1 text-xs' data-draft-link={item}>
              <span className='truncate'>{item}</span>
              <button type='button' aria-label='Remove link' onClick={() => setDraft(current => ({ ...current, links: current.links.filter(other => other !== item) }))}>
                ×
              </button>
            </li>
          ))}
        </ul>
      ) : null}
      <div className='flex flex-wrap items-center gap-2'>
        <input
          name='link'
          aria-label='Link to add'
          placeholder='https://'
          value={link}
          onChange={event => setLink(event.target.value)}
          className='bg-background min-w-0 flex-1 rounded-md border px-3 py-1.5 text-sm'
        />
        <Button type='button' size='sm' variant='outline' disabled={!link.trim()} onClick={addLink} data-add-link>
          Add link
        </Button>
        {allowFiles ? (
          <label className='hover:bg-muted cursor-pointer rounded-md border px-3 py-1.5 text-sm'>
            {uploading ? 'Uploading...' : 'Add files'}
            <input
              type='file'
              multiple
              accept={FILE_ACCEPT}
              disabled={uploading > 0}
              className='sr-only'
              data-thread-file
              onChange={event => {
                const files = [...(event.target.files || [])]

                // So the same file can be chosen again.
                event.target.value = ''
                if (files.length) void upload(files)
              }}
            />
          </label>
        ) : null}
        <Button type='submit' disabled={uploading > 0 || empty} data-send-message>
          Send
        </Button>
      </div>
      {allowFiles ? null : <p className='text-textSecondary text-xs'>Your company has turned off file sharing.</p>}
    </form>
  )
}

export default ThreadComposer
