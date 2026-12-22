'use client'

import { useState, useTransition } from 'react'

import { useRouter } from 'next/navigation'
import { Button } from '@repo/ui/components/ui/button'
import { toast } from '@repo/ui/utils/toast'

import { reportRackDamage } from '@/app/(back)/warehouse/actions'
import { scanReportRackDamage } from '@/app/scan/[token]/warehouse/actions'
import DamageFields, { emptyDamage, rowProblems } from '@/components/warehouse/DamageFields'
import type { DamageRow, ForkliftOption } from '@/components/warehouse/DamageFields'

/** Port slice 24: report damage on one rack, from the rack page or its QR code (scanToken). The QR form has no forklift list (24d). */
const ReportDamageForm = ({
  rackId,
  uploadUrl,
  doneHref,
  scanToken,
  forklifts,
  submit
}: {
  rackId: string
  uploadUrl: string | null
  doneHref: string
  scanToken?: string
  forklifts?: ForkliftOption[] | null

  /** Field slice F8a: the Field app sends through its own connection check; same server action. */
  submit?: (row: DamageRow) => Promise<{ error?: string; message?: string; id?: string; result?: string }>
}) => {
  const router = useRouter()
  const [pending, startTransition] = useTransition()
  const [row, setRow] = useState(emptyDamage())

  return (
    <form
      className='flex max-w-3xl flex-col gap-4'
      data-report-damage-form
      onSubmit={event => {
        event.preventDefault()
        const problems = rowProblems(row)

        if (problems.length) return void toast('error', problems[0])
        startTransition(async () => {
          const result = submit ? await submit(row) : scanToken ? await scanReportRackDamage(scanToken, row) : await reportRackDamage(rackId, row)

          if (result.error) return void toast('error', result.error)
          toast('success', result.message || 'Damage reported.')
          router.push(doneHref.replace('{id}', result.id || ''))
          router.refresh()
        })
      }}
    >
      <p className='text-textSecondary text-sm'>
        Not sure of the grade? Choose red if an upright is visibly bent, torn or a beam is unseated: the rack is taken out of service until a manager checks it.
      </p>
      <DamageFields index={0} row={row} onChange={setRow} uploadUrl={uploadUrl} forklifts={scanToken ? null : forklifts} />
      <div>
        <Button type='submit' disabled={pending} data-report-damage-save>
          {pending ? 'Sending...' : 'Report damage'}
        </Button>
      </div>
    </form>
  )
}

export default ReportDamageForm
