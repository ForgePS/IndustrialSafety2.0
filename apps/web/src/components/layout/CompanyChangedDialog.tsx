'use client'

import type { ReactNode } from 'react'

import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle
} from '@repo/ui/components/ui/alert-dialog'

/** Another company is open than the page shows: go there, or go back to the page's own. */
const CompanyChangedDialog = ({
  open,
  openName,
  children,
  backLabel,
  onBack,
  onGo,
  busy = false
}: {
  open: boolean
  openName: string
  children: ReactNode
  backLabel?: string
  onBack?: () => void
  onGo: () => void
  busy?: boolean
}) => (
  <AlertDialog open={open}>
    <AlertDialogContent>
      <AlertDialogHeader>
        <AlertDialogTitle>{openName} is open now</AlertDialogTitle>
        <AlertDialogDescription>{children}</AlertDialogDescription>
      </AlertDialogHeader>
      <AlertDialogFooter>
        {onBack ? (
          <AlertDialogCancel disabled={busy} onClick={onBack}>
            {backLabel}
          </AlertDialogCancel>
        ) : null}
        <AlertDialogAction disabled={busy} onClick={onGo}>
          Go to {openName}
        </AlertDialogAction>
      </AlertDialogFooter>
    </AlertDialogContent>
  </AlertDialog>
)

export default CompanyChangedDialog
