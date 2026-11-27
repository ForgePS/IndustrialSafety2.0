'use client'

import { useTransition } from 'react'

import { useRouter } from 'next/navigation'
import { Button } from '@repo/ui/components/ui/button'
import { toast } from '@repo/ui/utils/toast'

import { removeImportMapping } from '../actions'

/** Port slice 23: remove a saved mapping. */
const RemoveMappingButton = ({ profileId }: { profileId: string }) => {
  const router = useRouter()
  const [pending, startTransition] = useTransition()

  return (
    <Button
      type='button'
      variant='outline'
      size='sm'
      disabled={pending}
      onClick={() =>
        startTransition(async () => {
          const result = await removeImportMapping(profileId)

          if (result.error) return void toast('error', result.error)
          toast('success', result.message || 'Removed.')
          router.refresh()
        })
      }
    >
      Remove
    </Button>
  )
}

export default RemoveMappingButton
