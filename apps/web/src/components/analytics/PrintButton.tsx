'use client'

import { TbPrinter } from 'react-icons/tb'
import { Button } from '@repo/ui/components/ui/button'

/** Prints the page; the browser's print dialog also saves it as a PDF. */
const PrintButton = ({ label = 'Print or save as PDF' }: { label?: string }) => (
  <Button type='button' variant='outline' size='sm' onClick={() => window.print()} className='print:hidden'>
    <TbPrinter />
    {label}
  </Button>
)

export default PrintButton
