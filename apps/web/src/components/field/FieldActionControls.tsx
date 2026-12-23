'use client'

import { useState, useTransition } from 'react'

import { useRouter } from 'next/navigation'
import { TbCamera } from 'react-icons/tb'

import OnlineOnly from '@/components/field/offline/OnlineOnly'
import { addFieldActionUpdate, completeFieldAction } from '@/app/field/actions/capaActions'

const box = 'bg-backgroundPaper border-divider flex flex-col gap-3 rounded-lg border p-4'
const area = 'border-divider bg-background min-h-24 rounded-lg border px-3 py-2 text-base'

/** Field slice F3: add an update, add a photo, and mark complete, on a corrective action. */
const ActionControls = ({
  actionId,
  basePath,
  canUploadPhotos,
  canComplete,
  needsPlan
}: {
  actionId: string
  basePath: string
  canUploadPhotos: boolean
  canComplete: boolean
  needsPlan: boolean
}) => {
  const router = useRouter()
  const [update, setUpdate] = useState('')
  const [note, setNote] = useState('')
  const [completing, setCompleting] = useState(false)
  const [message, setMessage] = useState<{ tone: 'error' | 'ok'; text: string } | null>(null)
  const [uploading, setUploading] = useState(false)
  const [pending, start] = useTransition()

  const upload = async (file: File | undefined) => {
    if (!file) return
    setUploading(true)
    setMessage(null)

    const body = new FormData()

    body.set('file', file)
    body.set('resourceType', 'corrective_action')
    body.set('resourceId', actionId)
    body.set('evidenceType', 'photo')
    body.set('description', 'Photo from the Field app')

    try {
      const response = await fetch(`${basePath}/api/evidence/upload`, { method: 'POST', body })
      const json = await response.json().catch(() => ({}))

      setMessage(response.ok ? { tone: 'ok', text: 'Photo added.' } : { tone: 'error', text: json.error || 'Unable to add the photo.' })
      if (response.ok) router.refresh()
    } finally {
      setUploading(false)
    }
  }

  return (
    <div className='flex flex-col gap-4'>
      {message ? (
        <p role={message.tone === 'error' ? 'alert' : 'status'} className={'rounded-lg p-3 text-sm font-semibold ' + (message.tone === 'error' ? 'bg-red-50 text-red-700' : 'bg-green-50 text-green-800')}>
          {message.text}
        </p>
      ) : null}

      {canComplete && !completing ? (
        <button type='button' className='min-h-12 rounded-lg bg-green-700 px-4 font-bold text-white hover:bg-green-800' onClick={() => setCompleting(true)} data-testid='field-action-complete-open'>
          Mark complete
        </button>
      ) : null}

      {completing ? (
        <form
          className={box}
          data-testid='field-action-complete-form'
          onSubmit={event => {
            event.preventDefault()
            start(async () => {
              const result = await completeFieldAction({ actionId, note })

              if ('error' in result) setMessage({ tone: 'error', text: result.error || 'Unable to complete.' })
              else {
                setCompleting(false)
                setMessage({ tone: 'ok', text: 'Sent for verification.' })
                router.refresh()
              }
            })
          }}
        >
          <label className='flex flex-col gap-1 text-sm font-semibold'>
            What was done?
            <textarea className={area + ' font-normal'} value={note} maxLength={4000} required onChange={event => setNote(event.target.value)} data-testid='field-action-complete-note' />
          </label>
          {needsPlan ? <p className='text-textSecondary text-xs'>This is saved as the action plan, since none was written yet.</p> : null}
          <div className='flex gap-3'>
            <button type='button' className='border-divider min-h-12 flex-1 rounded-lg border font-semibold' onClick={() => setCompleting(false)} disabled={pending}>
              Cancel
            </button>
            <button type='submit' className='min-h-12 flex-[2] rounded-lg bg-green-700 font-bold text-white disabled:opacity-60' disabled={pending} data-testid='field-action-complete-submit'>
              {pending ? 'Sending…' : 'Send for verification'}
            </button>
          </div>
        </form>
      ) : null}

      <form
        className={box}
        onSubmit={event => {
          event.preventDefault()
          start(async () => {
            const result = await addFieldActionUpdate({ actionId, text: update })

            if ('error' in result) setMessage({ tone: 'error', text: result.error || 'Unable to add the update.' })
            else {
              setUpdate('')
              setMessage({ tone: 'ok', text: 'Update added.' })
              router.refresh()
            }
          })
        }}
      >
        <label className='flex flex-col gap-1 text-sm font-semibold'>
          Add an update
          <textarea className={area + ' font-normal'} value={update} maxLength={4000} onChange={event => setUpdate(event.target.value)} data-testid='field-action-update' />
        </label>
        <div className='flex flex-wrap gap-3'>
          <button type='submit' className='bg-primary min-h-12 flex-1 rounded-lg px-4 font-bold text-white disabled:opacity-60' disabled={pending || !update.trim()} data-testid='field-action-update-submit'>
            Post update
          </button>
          {canUploadPhotos ? (
            <label className='border-divider inline-flex min-h-12 flex-1 cursor-pointer items-center justify-center gap-2 rounded-lg border font-semibold'>
              <TbCamera className='text-lg' aria-hidden />
              {uploading ? 'Uploading…' : 'Add photo'}
              <input
                type='file'
                accept='image/*'
                capture='environment'
                className='sr-only'
                disabled={uploading}
                onChange={event => {
                  void upload(event.target.files?.[0])
                  event.target.value = ''
                }}
              />
            </label>
          ) : null}
        </div>
      </form>
    </div>
  )
}

const FieldActionControls = (props: Parameters<typeof ActionControls>[0]) => (
  <OnlineOnly reason='other'>
    <ActionControls {...props} />
  </OnlineOnly>
)

export default FieldActionControls
