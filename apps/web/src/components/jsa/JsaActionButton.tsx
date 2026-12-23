'use client'

import { useState, useTransition } from 'react'

import { useRouter } from 'next/navigation'
import { Button } from '@repo/ui/components/ui/button'
import { Textarea } from '@repo/ui/components/ui/textarea'
import { toast } from '@repo/ui/utils/toast'

import { callJsaApi } from './jsaApi'

/**
 * A button that calls a JSA API endpoint and refreshes the page. With commentLabel it first asks for a comment
 * (sent as `comment`). With redirectKey the response field names the JSA to open next.
 */
const JsaActionButton = ({
  path,
  method = 'POST',
  body = {},
  label,
  variant = 'default',
  confirm,
  commentLabel,
  commentRequired = false,
  redirectTo,
  redirectKey,
  successMessage
}: {
  path: string
  method?: 'POST' | 'PATCH' | 'PUT' | 'DELETE'
  body?: Record<string, unknown>
  label: string
  variant?: 'default' | 'outline' | 'destructive' | 'secondary'
  confirm?: string
  commentLabel?: string
  commentRequired?: boolean
  redirectTo?: string
  redirectKey?: string
  successMessage?: string
}) => {
  const router = useRouter()
  const [pending, start] = useTransition()
  const [open, setOpen] = useState(false)
  const [comment, setComment] = useState('')

  const run = () =>
    start(async () => {
      if (confirm && !window.confirm(confirm)) return
      const result = await callJsaApi(path, method, commentLabel ? { ...body, comment } : body)

      if (!result.ok) {
        toast('error', result.error)
        
return
      }

      toast('success', successMessage || 'Saved.')
      setOpen(false)
      setComment('')
      const target = redirectKey && result.data?.[redirectKey] ? '/jsas/' + result.data[redirectKey] + '/manage' : redirectTo

      if (target) router.push(target)
      else router.refresh()
    })

  if (commentLabel && open) {
    return (
      <div className='flex w-full flex-col gap-2 rounded-md border p-3 sm:w-96'>
        <label className='text-sm font-medium'>{commentLabel}</label>
        <Textarea value={comment} onChange={e => setComment(e.target.value)} rows={3} />
        <div className='flex gap-2'>
          <Button size='sm' variant={variant} disabled={pending || (commentRequired && !comment.trim())} onClick={run}>
            {pending ? 'Working...' : label}
          </Button>
          <Button size='sm' variant='outline' onClick={() => setOpen(false)}>
            Cancel
          </Button>
        </div>
      </div>
    )
  }

  return (
    <Button variant={variant} disabled={pending} onClick={() => (commentLabel ? setOpen(true) : run())}>
      {pending ? 'Working...' : label}
    </Button>
  )
}

export default JsaActionButton
