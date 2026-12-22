'use client'

import { useEffect } from 'react'

import { TbCloudOff } from 'react-icons/tb'

/** Field slice F7a: a screen that failed, most often because the connection dropped in the middle of an action. */
const FieldError = ({ error }: { error: Error & { digest?: string } }) => {
  useEffect(() => {
    console.error(error)
  }, [error])

  return (
    <div role='alert' className='flex flex-col items-center gap-4 py-8 text-center' data-testid='field-error'>
      <TbCloudOff className='text-6xl text-amber-600' aria-hidden />
      <h1 className='text-textPrimary text-2xl font-extrabold'>That didn’t go through</h1>
      <p className='text-textSecondary'>The connection may have dropped. Check whether your last action was saved before you do it again. Forms and answers you typed are kept on this phone.</p>
      <button
        type='button'
        className='bg-primary min-h-12 w-full rounded-lg px-4 font-bold text-white'
        onClick={() => window.location.reload()}
      >
        Reload
      </button>
    </div>
  )
}

export default FieldError
