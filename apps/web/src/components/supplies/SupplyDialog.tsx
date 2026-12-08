'use client'

import { useState } from 'react'

import { Button } from '@repo/ui/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@repo/ui/components/ui/dialog'

import { useRun } from './SupplyActionButtons'

type Result = { error?: string; message?: string; id?: string }

export const label = 'flex flex-col gap-1 text-sm font-medium'

/**
 * Port slice 28c: a button that opens a dialog with a form and runs one server action. The dialog closes when the action
 * works and stays open (with the error shown) when it doesn't.
 */
export const ActionDialog = ({
  trigger,
  title,
  description,
  saveLabel,
  name,
  variant = 'outline',
  size = 'sm',
  wide = false,
  disabled = false,
  onOpen,
  action,
  children
}: {
  trigger: string
  title: string
  description?: string
  saveLabel: string
  name: string
  variant?: 'outline' | 'default' | 'destructive'
  size?: 'sm' | 'default'
  wide?: boolean
  disabled?: boolean
  onOpen?: () => void
  action: () => Promise<Result>
  children: React.ReactNode
}) => {
  const [open, setOpen] = useState(false)
  const { pending, run } = useRun(() => setOpen(false))

  return (
    <>
      <Button
        type='button'
        size={size}
        variant={variant}
        disabled={disabled}
        onClick={() => {
          onOpen?.()
          setOpen(true)
        }}
        data-action={name}
      >
        {trigger}
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className={wide ? 'max-h-[90vh] max-w-4xl overflow-y-auto' : 'max-h-[90vh] overflow-y-auto'}>
          <DialogHeader>
            <DialogTitle>{title}</DialogTitle>
            {description ? <DialogDescription>{description}</DialogDescription> : null}
          </DialogHeader>
          <div className='flex flex-col gap-3'>{children}</div>
          <DialogFooter>
            <Button type='button' variant='ghost' onClick={() => setOpen(false)}>
              Close
            </Button>
            <Button
              type='button'
              variant={variant === 'destructive' ? 'destructive' : 'default'}
              disabled={pending}
              onClick={() => run(action)}
              data-action-confirm={name}
            >
              {pending ? 'Saving…' : saveLabel}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  )
}

/** A button that asks for confirmation, then runs the action. */
export const ConfirmButton = ({
  label: text,
  question,
  name,
  variant = 'outline',
  action
}: {
  label: string
  question: string
  name: string
  variant?: 'outline' | 'destructive' | 'default'
  action: () => Promise<Result>
}) => {
  const { pending, run } = useRun()

  return (
    <Button
      type='button'
      size='sm'
      variant={variant}
      disabled={pending}
      data-action={name}
      onClick={() => {
        if (window.confirm(question)) run(action)
      }}
    >
      {text}
    </Button>
  )
}
