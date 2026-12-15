import Link from 'next/link'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@repo/ui/components/ui/card'

import {
  MEDICAL_REFUSAL_EMERGENCY_NOTICE,
  MEDICAL_REFUSAL_TITLE,
  medicalRefusalDetailRows
} from '@/lib/forgeMedicalRefusalRules'
import type { MedicalRefusal } from '@/lib/forgeMedicalRefusalRules'

/** Read-only acknowledgment on the incident page (1.0 incident-report-panel's refusal block, plus the patient statement). */
const MedicalRefusalDetails = ({ incidentId, refusal }: { incidentId: string; refusal: MedicalRefusal }) => {
  const rows = medicalRefusalDetailRows(refusal)

  return (
    <Card data-testid='medical-refusal-details'>
      <CardHeader>
        <div className='flex flex-wrap items-start justify-between gap-3'>
          <div>
            <CardTitle>{MEDICAL_REFUSAL_TITLE}</CardTitle>
            <CardDescription>Recorded with the employee who declined the medical services offered.</CardDescription>
          </div>
          <Link className='text-primary text-sm font-semibold hover:underline' href={`/incidents/${incidentId}/medical-refusal/print`}>
            Print acknowledgment
          </Link>
        </div>
      </CardHeader>
      <CardContent className='flex flex-col gap-4 text-sm'>
        <dl className='grid gap-3 md:grid-cols-[200px_minmax(0,1fr)]'>
          {rows.map(row => (
            <div key={row.label} className='contents'>
              <dt className='text-textSecondary text-xs md:text-sm'>{row.label}</dt>
              <dd className='whitespace-pre-wrap' data-testid={row.label === 'Patient statement' ? 'medical-refusal-patient-statement' : undefined}>
                {row.value}
              </dd>
            </div>
          ))}
        </dl>
        {refusal.employeeSignature || refusal.witnessSignature ? (
          <div className='grid gap-4 md:grid-cols-2'>
            {refusal.employeeSignature ? (
              <div>
                <div className='text-textSecondary mb-1 text-xs'>Employee signature</div>
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src={refusal.employeeSignature} alt='Employee signature' className='h-24 w-full rounded-md border bg-white object-contain' />
              </div>
            ) : null}
            {refusal.witnessSignature ? (
              <div>
                <div className='text-textSecondary mb-1 text-xs'>Representative / witness signature</div>
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src={refusal.witnessSignature} alt='Representative / witness signature' className='h-24 w-full rounded-md border bg-white object-contain' />
              </div>
            ) : null}
          </div>
        ) : null}
        <div role='note' className='rounded-md border border-amber-300 bg-amber-50 p-3 text-amber-900'>
          {MEDICAL_REFUSAL_EMERGENCY_NOTICE}
        </div>
      </CardContent>
    </Card>
  )
}

export default MedicalRefusalDetails
