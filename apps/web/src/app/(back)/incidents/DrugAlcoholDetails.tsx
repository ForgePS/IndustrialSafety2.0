import Link from 'next/link'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@repo/ui/components/ui/card'

import { DRUG_ALCOHOL_CONSENT_TITLE, drugAlcoholConsentDetailRows } from '@/lib/forgeDrugAlcoholConsentRules'
import type { DrugAlcoholConsent } from '@/lib/forgeDrugAlcoholConsentRules'

/** Read-only consent forms on the incident page (1.0 incident-report-panel's drug & alcohol blocks). */
const DrugAlcoholDetails = ({ incidentId, consents }: { incidentId: string; consents: DrugAlcoholConsent[] }) => (
  <Card data-testid='drug-alcohol-details'>
    <CardHeader>
      <div className='flex flex-wrap items-start justify-between gap-3'>
        <div>
          <CardTitle>{DRUG_ALCOHOL_CONSENT_TITLE}</CardTitle>
          <CardDescription>One consent form per employee tested.</CardDescription>
        </div>
        <Link className='text-primary text-sm font-semibold hover:underline' href={`/incidents/${incidentId}/drug-alcohol/print`}>
          Print consent forms
        </Link>
      </div>
    </CardHeader>
    <CardContent className='flex flex-col gap-6 text-sm'>
      {consents.map((consent, index) => (
        <div key={consent.id} className='flex flex-col gap-3'>
          <div className='flex flex-wrap items-center justify-between gap-2'>
            <div className='font-semibold'>
              Consent form {index + 1} - {consent.employeeName}
            </div>
            <Link
              className='text-primary text-sm hover:underline'
              href={`/incidents/${incidentId}/drug-alcohol/print?consent=${encodeURIComponent(consent.id)}`}
              data-testid='drug-alcohol-consent-print-link'
            >
              Print this form
            </Link>
          </div>
          <dl className='grid gap-2 md:grid-cols-[200px_minmax(0,1fr)]'>
            {drugAlcoholConsentDetailRows(consent).map(row => (
              <div key={row.label} className='contents'>
                <dt className='text-textSecondary text-xs md:text-sm'>{row.label}</dt>
                <dd className='whitespace-pre-wrap'>{row.value}</dd>
              </div>
            ))}
          </dl>
          {consent.employeeSignature || consent.witnessSignature ? (
            <div className='grid gap-4 md:grid-cols-2'>
              {consent.employeeSignature ? (
                <div>
                  <div className='text-textSecondary mb-1 text-xs'>Employee signature</div>
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img src={consent.employeeSignature} alt='Employee signature' className='h-24 w-full rounded-md border bg-white object-contain' />
                </div>
              ) : null}
              {consent.witnessSignature ? (
                <div>
                  <div className='text-textSecondary mb-1 text-xs'>Witness signature</div>
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img src={consent.witnessSignature} alt='Witness signature' className='h-24 w-full rounded-md border bg-white object-contain' />
                </div>
              ) : null}
            </div>
          ) : null}
        </div>
      ))}
    </CardContent>
  </Card>
)

export default DrugAlcoholDetails
