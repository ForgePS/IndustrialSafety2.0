'use client'

import { useTransition } from 'react'

import { useRouter } from 'next/navigation'
import { Button } from '@repo/ui/components/ui/button'
import { toast } from '@repo/ui/utils/toast'

import { cancelBatch } from '@/app/(back)/printing/record-label-actions'

/** Port slice 32c: cancels a batch's labels that haven't printed yet. */
const BatchCancelButton = ({ batchId, waiting }: { batchId: string; waiting: number }) => {
  const router = useRouter()
  const [pending, startTransition] = useTransition()

  return (
    <Button
      type='button'
      size='sm'
      variant='outline'
      disabled={pending}
      data-batch-cancel
      onClick={() => {
        if (!window.confirm(`Cancel the ${waiting} label${waiting === 1 ? '' : 's'} not printed yet?`)) return
        startTransition(async () => {
          const result = await cancelBatch(batchId)

          if (result.error) return void toast('error', result.error)
          toast('success', result.message || 'Cancelled.')
          router.refresh()
        })
      }}
    >
      Cancel the rest ({waiting})
    </Button>
  )
}

export default BatchCancelButton
