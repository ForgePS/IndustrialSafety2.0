'use client'

import { useState } from 'react'

import { TbLock } from 'react-icons/tb'
import { Button } from '@repo/ui/components/ui/button'

import OnlineOnly from '@/components/field/offline/OnlineOnly'
import LotoIssueLockoutForm, { type LockHolderOption } from '@/app/(back)/loto/LotoIssueLockoutForm'

/**
 * Field slice F4: start a lockout on this procedure. The S4 issue form, opening the Field lockout runner afterwards.
 * The S4 database function enforces the rules (approved procedure, one open lockout, holders, training).
 */
type Props = { procedureId: string; personnel: LockHolderOption[]; trainingRequired: string | null; reviewOverdue: boolean }

const FieldLotoStart = (props: Props) => (
  <OnlineOnly reason='loto'>
    <LotoStart {...props} />
  </OnlineOnly>
)

const LotoStart = ({ procedureId, personnel, trainingRequired, reviewOverdue }: Props) => {
  const [open, setOpen] = useState(false)

  if (!open) {
    return (
      <Button type='button' size='lg' className='min-h-14 w-full text-base font-bold' onClick={() => setOpen(true)} data-testid='field-loto-start'>
        <TbLock aria-hidden className='text-xl' />
        Start a lockout
      </Button>
    )
  }

  return (
    <LotoIssueLockoutForm
      procedureId={procedureId}
      personnel={personnel}
      trainingRequired={trainingRequired}
      reviewOverdue={reviewOverdue}
      onCancel={() => setOpen(false)}
      lockoutHref={id => '/field/loto/lockouts/' + id}
    />
  )
}

export default FieldLotoStart
