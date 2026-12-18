'use client'

import { useRef, useState, useTransition } from 'react'

import { useRouter } from 'next/navigation'
import { Button } from '@repo/ui/components/ui/button'
import { toast } from '@repo/ui/utils/toast'
import { appPath } from '@/lib/appPath'

/** Company Settings: the logo shown in the sidebar and printed on records such as the medical refusal acknowledgment. */
const CompanyLogoCard = ({ logo, canManage }: { logo: string | null; canManage: boolean }) => {
  const router = useRouter()
  const input = useRef<HTMLInputElement>(null)
  const [pending, startTransition] = useTransition()
  const [file, setFile] = useState<File | null>(null)

  const send = (method: 'POST' | 'DELETE', body?: FormData, done = 'Saved.') =>
    startTransition(async () => {
      const response = await fetch(appPath('/company/settings/logo'), { method, body }).catch(() => null)
      const result = response ? await response.json().catch(() => ({})) : {}

      if (!response?.ok) return void toast('error', result.error || 'Unable to save the logo.')
      toast('success', done)
      setFile(null)
      if (input.current) input.current.value = ''
      router.refresh()
    })

  const upload = () => {
    if (!file) return
    const body = new FormData()

    body.append('file', file)
    send('POST', body, 'Logo saved.')
  }

  return (
    <section className='bg-card flex flex-col gap-4 rounded-lg border p-5' data-testid='company-logo'>
      <div>
        <h2 className='text-textPrimary text-lg font-semibold'>Company logo</h2>
        <p className='text-textSecondary text-sm'>
          Shown at the top of the sidebar for everyone in your company, and printed at the top of company records, such as the medical refusal acknowledgment and the PDF sent by email. PNG or JPEG, 1 MB or smaller. A wide logo works best.
        </p>
      </div>
      <div className='flex flex-wrap items-center gap-4'>
        <div className='flex h-20 w-48 items-center justify-center rounded-md border bg-white p-2'>
          {logo ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={logo} alt='Company logo' className='max-h-full max-w-full object-contain' data-testid='company-logo-image' />
          ) : (
            <span className='text-textSecondary text-sm'>No logo</span>
          )}
        </div>
        {canManage ? (
          <div className='flex flex-wrap items-center gap-2'>
            <input
              ref={input}
              type='file'
              accept='image/png,image/jpeg'
              aria-label='Logo image'
              className='text-sm'
              disabled={pending}
              onChange={event => setFile(event.target.files?.[0] || null)}
            />
            <Button type='button' disabled={pending || !file} onClick={upload}>
              {logo ? 'Replace logo' : 'Upload logo'}
            </Button>
            {logo ? (
              <Button type='button' variant='outline' disabled={pending} onClick={() => send('DELETE', undefined, 'Logo removed.')}>
                Remove
              </Button>
            ) : null}
          </div>
        ) : null}
      </div>
    </section>
  )
}

export default CompanyLogoCard
