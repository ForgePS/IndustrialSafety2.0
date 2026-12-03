'use client'

import { useTransition } from 'react'

import { useRouter } from 'next/navigation'
import { Button } from '@repo/ui/components/ui/button'
import { toast } from '@repo/ui/utils/toast'

type Result = { error?: string; message?: string; redirect?: string }

/** Slice 16: a one-click Food Safety action (submit, approve, close...) with an optional confirmation. */
const ActionButton = ({
  action,
  label,
  confirm,
  variant = 'default',
  size = 'default'
}: {
  action: () => Promise<Result>
  label: string
  confirm?: string
  variant?: 'default' | 'outline' | 'destructive' | 'secondary'
  size?: 'default' | 'sm'
}) => {
  const router = useRouter()
  const [pending, startTransition] = useTransition()

  return (
    <Button
      type='button'
      variant={variant}
      size={size}
      disabled={pending}
      data-food-action={label}
      onClick={() => {
        if (confirm && !window.confirm(confirm)) return
        startTransition(async () => {
          const result = await action()

          if (result?.error) return void toast('error', result.error)
          toast('success', result?.message || 'Done.')
          if (result?.redirect) router.push(result.redirect)
          else router.refresh()
        })
      }}
    >
      {pending ? 'Working...' : label}
    </Button>
  )
}

export default ActionButton
