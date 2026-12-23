'use client'

import { useState, useTransition } from 'react'

import { useRouter } from 'next/navigation'
import { TbSignature } from 'react-icons/tb'
import { Button } from '@repo/ui/components/ui/button'

import SignaturePad from '@/components/common/SignaturePad'
import OnlineOnly from '@/components/field/offline/OnlineOnly'
import { signJsaRun, signLotoProcedure, signPermit } from '@/app/field/safety-actions'

const ACTIONS = { loto: signLotoProcedure, jsa: signJsaRun, permit: signPermit }

/**
 * Field slice F4: sign a record with a drawn signature. The statement says what signing means; the pad is the app's
 * shared SignaturePad (components/common), and the image is kept with the acknowledgment as evidence.
 */
type Props = { kind: keyof typeof ACTIONS; id: string; statement: string; buttonLabel?: string }

const FieldSignBlock = (props: Props) => (
  <OnlineOnly reason='sign'>
    <SignBlock {...props} />
  </OnlineOnly>
)

const SignBlock = ({ kind, id, statement, buttonLabel = 'Sign' }: Props) => {
  const router = useRouter()
  const [signature, setSignature] = useState<string | null>(null)
  const [pending, startTransition] = useTransition()
  const [error, setError] = useState<string | null>(null)
  const [done, setDone] = useState<string | null>(null)

  const submit = () =>
    startTransition(async () => {
      setError(null)
      const result = await ACTIONS[kind](id, signature || '')

      if (result.error) {
        setError(result.error)

        return
      }

      setDone(result.message || 'Signed.')
      router.refresh()
    })

  if (done) {
    return (
      <p role='status' className='rounded-lg border border-green-600/40 bg-green-50 p-4 text-sm font-semibold text-green-800' data-testid='field-signed'>
        {done}
      </p>
    )
  }

  return (
    <div className='flex flex-col gap-3' data-field-sign={kind}>
      <p className='text-textPrimary text-sm'>{statement}</p>
      <SignaturePad onChange={setSignature} disabled={pending} label='Your signature' height={170} />
      {error ? (
        <p role='alert' className='text-sm font-semibold text-red-700'>
          {error}
        </p>
      ) : null}
      <Button type='button' size='lg' className='min-h-12 w-full text-base' onClick={submit} disabled={pending || !signature}>
        <TbSignature aria-hidden />
        {pending ? 'Saving…' : buttonLabel}
      </Button>
    </div>
  )
}

export default FieldSignBlock
