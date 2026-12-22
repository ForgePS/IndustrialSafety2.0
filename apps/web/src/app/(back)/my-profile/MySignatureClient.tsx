'use client'

import { useState, useTransition } from 'react'

import { Button } from '@repo/ui/components/ui/button'

import SignaturePad from '@/components/common/SignaturePad'

import { saveMySignatureAction } from './signatureActions'

const MySignatureClient = ({ image, updatedAt, copied, company }: { image: string | null; updatedAt: string | null; copied: boolean; company: string }) => {
  const [drawing, setDrawing] = useState(!image)
  const [drawn, setDrawn] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, startTransition] = useTransition()

  const save = (value: string | null) => {
    setError(null)
    startTransition(async () => {
      const result = await saveMySignatureAction(value)

      if (!result.ok) setError(result.error)
      else {
        setDrawn(null)
        setDrawing(value === null)
      }
    })
  }

  return (
    <section className='flex flex-col gap-3 border-t pt-6' data-testid='my-signature'>
      <div>
        <h2 className='text-lg font-semibold'>My signature</h2>
        <p className='text-textSecondary text-sm'>
          Saved for {company}. Forms an EHS Director sets to sign automatically use the director&apos;s saved signature.
        </p>
      </div>

      {image && !drawing ? (
        <div className='flex flex-col items-start gap-2'>
          <img src={image} alt='Your saved signature' className='bg-white max-h-28 rounded border p-2' data-testid='my-signature-image' />
          <p className='text-textSecondary text-xs'>
            {copied ? 'Copied from Forge 1.0' : 'Saved'}
            {updatedAt ? ` on ${updatedAt.slice(0, 10)}` : ''}.
          </p>
          <div className='flex gap-2'>
            <Button type='button' variant='outline' disabled={busy} onClick={() => setDrawing(true)}>
              Draw a new one
            </Button>
            <Button type='button' variant='outline' disabled={busy} onClick={() => save(null)}>
              Remove
            </Button>
          </div>
        </div>
      ) : (
        <div className='flex max-w-md flex-col gap-2'>
          <SignaturePad label='Draw your signature' onChange={setDrawn} disabled={busy} />
          <div className='flex gap-2'>
            <Button type='button' disabled={busy || !drawn} onClick={() => save(drawn)} data-testid='my-signature-save'>
              {busy ? 'Saving…' : 'Save signature'}
            </Button>
            {image ? (
              <Button type='button' variant='outline' disabled={busy} onClick={() => setDrawing(false)}>
                Cancel
              </Button>
            ) : null}
          </div>
        </div>
      )}

      {error ? (
        <p role='alert' className='text-sm text-red-700'>
          {error}
        </p>
      ) : null}
    </section>
  )
}

export default MySignatureClient
