'use client'

import { useState, useTransition } from 'react'

import { useRouter } from 'next/navigation'

import { unlockShare } from './actions'

/** Port slice 33: asks for a shared walkthrough's PIN. */
const PinForm = ({ token }: { token: string }) => {
  const router = useRouter()
  const [pending, startTransition] = useTransition()
  const [pin, setPin] = useState('')
  const [error, setError] = useState<string | null>(null)

  return (
    <form
      className='flex flex-col gap-3 rounded-lg border p-5'
      data-walkthrough-pin
      onSubmit={event => {
        event.preventDefault()
        setError(null)
        startTransition(async () => {
          const result = await unlockShare(token, pin)

          if (result.error) return void setError(result.error)
          router.refresh()
        })
      }}
    >
      <p className='text-textSecondary text-sm'>This walkthrough link has a PIN. Enter the PIN you were given.</p>
      {error ? (
        <p className='text-sm text-red-700' role='alert' data-walkthrough-pin-error>
          {error}
        </p>
      ) : null}
      <input
        className='bg-background rounded-md border px-3 py-2'
        type='password'
        inputMode='numeric'
        autoComplete='one-time-code'
        name='pin'
        aria-label='PIN'
        value={pin}
        onChange={event => setPin(event.target.value)}
        required
      />
      <button type='submit' className='bg-primary rounded-md px-4 py-2 font-semibold text-white disabled:opacity-50' disabled={pending}>
        {pending ? 'Checking…' : 'Open walkthrough'}
      </button>
    </form>
  )
}

export default PinForm
