'use client'

import { Button } from '@repo/ui/components/ui/button'

/** Port slice 28: print the page (issue receipts). */
const PrintButton = () => (
  <Button type='button' variant='outline' onClick={() => window.print()} data-print>
    Print
  </Button>
)

export default PrintButton
