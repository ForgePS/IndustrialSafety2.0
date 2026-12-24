'use client'

import {
  AlertDialog,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogHeader,
  AlertDialogTitle
} from '@repo/ui/components/ui/alert-dialog'

/** Covers the page while a new one is loaded for another company, so that nothing is typed or saved here any more. */
const CompanyOpeningDialog = () => (
  <AlertDialog open>
    <AlertDialogContent data-company-changing>
      <AlertDialogHeader>
        <AlertDialogTitle>Changing company…</AlertDialogTitle>
        <AlertDialogDescription>This page can’t be used until the other company has opened.</AlertDialogDescription>
      </AlertDialogHeader>
    </AlertDialogContent>
  </AlertDialog>
)

export default CompanyOpeningDialog
