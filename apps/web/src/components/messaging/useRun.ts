'use client'

import { useTransition } from 'react'

import { useRouter } from 'next/navigation'
import { toast } from '@repo/ui/utils/toast'

export type ActionResult = { error?: string; message?: string; id?: string }

/** Port slice 26: runs an action, says what happened, and refreshes the page when it worked. */
export const useRun = () => {
  const router = useRouter()
  const [pending, startTransition] = useTransition()

  const run = <T extends ActionResult>(work: () => Promise<T>, after: (result: T) => void = () => {}) =>
    startTransition(async () => {
      let result: T

      try {
        result = await work()
      } catch {
        return void toast('error', 'That did not work. Check the page before trying again.')
      }

      if (result.error) return void toast('error', result.error)
      if (result.message) toast('success', result.message)
      after(result)
      router.refresh()
    })

  return { pending, run }
}
