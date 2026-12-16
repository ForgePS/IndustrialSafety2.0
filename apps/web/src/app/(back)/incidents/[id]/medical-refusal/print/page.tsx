import type { ReactNode } from 'react'

import Link from 'next/link'
import { notFound } from 'next/navigation'

import type { Metadata } from 'next'
import { createServiceRoleClient } from '@repo/supabase/server'

import { loadCompanyLogo } from '@/lib/forgeCompanyLogo'
import { companyLogoDataUrl } from '@/lib/forgeCompanyLogoRules'
import { incidentWithinScope } from '@/lib/forgeIncidents'
import {
  MEDICAL_REFUSAL_CONFIRMATION_OPTIONS,
  MEDICAL_REFUSAL_DECISION_OPTIONS,
  MEDICAL_REFUSAL_EMERGENCY_NOTICE,
  MEDICAL_REFUSAL_EMPLOYEE_STATEMENT,
  MEDICAL_REFUSAL_INTRO,
  MEDICAL_REFUSAL_PATIENT_STATEMENT_PROMPT,
  MEDICAL_REFUSAL_TITLE,
  MEDICAL_REFUSAL_WITNESS_STATEMENT,
  MEDICAL_SERVICES_OFFERED_OPTIONS,
  formatMedicalRefusalDateTime,
  medicalRefusalHasContent,
  parseMedicalRefusal
} from '@/lib/forgeMedicalRefusalRules'
import { requireTenantPermission } from '@/lib/forgeTenantAuth'
import PrintRcaButton from '../../rca/print/PrintRcaButton'

export const metadata: Metadata = { title: MEDICAL_REFUSAL_TITLE }

// Printable acknowledgment (1.0 printed it inside platform-api industrial/incident-print.ts), letter size.
const PRINT_CSS = `@page { size: letter; margin: 0.6in; }
@media print {
  html, body { background: #fff !important; }
  body * { visibility: hidden !important; background-color: transparent !important; box-shadow: none !important; }
  [data-refusal-print], [data-refusal-print] * { visibility: visible !important; }
  [data-refusal-print] { position: absolute; inset: 0 auto auto 0; width: 100%; max-width: none; padding: 0; border-radius: 0; color: #111827; font-size: 10.5pt; }
  [data-print-hide] { display: none !important; }
  [data-refusal-print] section { break-inside: avoid; }
  [data-refusal-print] h2 { break-after: avoid; }
}`

const Heading = ({ children }: { children: ReactNode }) => (
  <h2 className='mb-2 border-b pb-1 text-sm font-bold uppercase tracking-wide'>{children}</h2>
)

const Box = ({ checked }: { checked: boolean }) => (
  <span aria-hidden className='inline-flex h-4 w-4 shrink-0 items-center justify-center border border-gray-700 text-xs leading-none'>
    {checked ? '✓' : ''}
  </span>
)

const Signature = ({ label, image, signedAt }: { label: string; image: string; signedAt: string }) => (
  <div className='flex flex-col gap-1'>
    <div className='flex h-20 items-end border-b'>
      {image ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img src={image} alt={label} className='h-20 max-w-full object-contain' />
      ) : null}
    </div>
    <div className='flex justify-between text-xs'>
      <span>{label}</span>
      <span>Date / time: {signedAt ? formatMedicalRefusalDateTime(signedAt) : '__________'}</span>
    </div>
  </div>
)

const MedicalRefusalPrintPage = async ({ params }: { params: Promise<{ id: string }> }) => {
  const context = await requireTenantPermission('incidents.view')
  const { id } = await params
  const organizationId = context.activeOrganization.id
  const supabase = createServiceRoleClient() as any

  const { data: incident } = await supabase
    .from('forge_incidents')
    .select('*, locations(name, code), divisions(name, code)')
    .eq('organization_id', organizationId)
    .eq('id', id)
    .maybeSingle()

  if (!incident) notFound()

  const mayView = await incidentWithinScope({ organizationId, userId: context.user.id, scope: context.permission.scope, incident })

  if (!mayView) notFound()

  const refusal = parseMedicalRefusal(incident.medical_refusal)

  if (!medicalRefusalHasContent(refusal)) notFound()

  const logo = await loadCompanyLogo(organizationId)

  const reference: Array<[string, string]> = [
    ['Incident', `${incident.incident_number} · ${incident.summary}`],
    ['Occurred', new Date(incident.occurred_at).toLocaleString('en-US')],
    ['Location', [incident.locations?.name, incident.divisions?.name].filter(Boolean).join(' · ')]
  ]

  return (
    <div data-refusal-print className='bg-card mx-auto flex w-full max-w-4xl flex-col gap-5 rounded-lg p-6 text-sm'>
      <style>{PRINT_CSS}</style>
      <div data-print-hide className='flex flex-wrap items-center gap-3'>
        <PrintRcaButton />
        <Link className='text-primary underline' href={`/incidents/${incident.id}`}>
          Back to incident
        </Link>
      </div>

      <header className='flex flex-wrap items-center justify-between gap-3 border-b-2 pb-3'>
        <div className='flex items-center gap-3'>
          {logo ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={companyLogoDataUrl(logo)} alt={`${context.activeOrganization.name} logo`} className='max-h-16 max-w-48 object-contain' data-testid='medical-refusal-print-logo' />
          ) : null}
          <div className='font-semibold'>{context.activeOrganization.name}</div>
        </div>
        <h1 className='text-end text-xl font-bold'>{MEDICAL_REFUSAL_TITLE}</h1>
      </header>

      <dl className='grid grid-cols-[120px_minmax(0,1fr)] gap-x-3 gap-y-1'>
        {reference.map(([label, value]) => (
          <div key={label} className='contents'>
            <dt className='font-semibold'>{label}</dt>
            <dd>{value || '—'}</dd>
          </div>
        ))}
      </dl>

      <section className='flex flex-col gap-2'>
        {MEDICAL_REFUSAL_INTRO.map(paragraph => <p key={paragraph.slice(0, 48)}>{paragraph}</p>)}
      </section>

      <section>
        <Heading>By signing below, I confirm that</Heading>
        <ul className='flex flex-col gap-1'>
          {MEDICAL_REFUSAL_CONFIRMATION_OPTIONS.map(option => (
            <li key={option.id} className='flex items-start gap-2'>
              <Box checked={refusal.confirmations[option.id]} />
              <span>{option.label}</span>
            </li>
          ))}
        </ul>
      </section>

      <section>
        <Heading>Medical services offered</Heading>
        <ul className='grid gap-1 md:grid-cols-2 print:grid-cols-2'>
          {MEDICAL_SERVICES_OFFERED_OPTIONS.map(option => (
            <li key={option.id} className='flex items-start gap-2'>
              <Box checked={refusal.servicesOffered.includes(option.id)} />
              <span>
                {option.label}
                {option.id === 'other' && refusal.servicesOther ? `: ${refusal.servicesOther}` : ''}
              </span>
            </li>
          ))}
        </ul>
      </section>

      <section>
        <Heading>Employee decision</Heading>
        <ul className='flex flex-col gap-1' data-testid='medical-refusal-print-decisions'>
          {MEDICAL_REFUSAL_DECISION_OPTIONS.map(option => (
            <li key={option.id} className='flex items-start gap-2'>
              <Box checked={refusal.employeeDecision === option.id} />
              <span>
                {option.label}
                {option.id === 'other' && refusal.employeeDecisionOther ? `: ${refusal.employeeDecisionOther}` : ''}
              </span>
            </li>
          ))}
        </ul>
      </section>

      <section>
        <Heading>Patient statement</Heading>
        <p className='text-textSecondary mb-2 italic'>{MEDICAL_REFUSAL_PATIENT_STATEMENT_PROMPT}</p>
        {refusal.patientStatement ? (
          <p className='whitespace-pre-wrap' data-testid='medical-refusal-print-statement'>{refusal.patientStatement}</p>
        ) : (
          <p className='text-textSecondary italic'>The employee did not write a statement.</p>
        )}
      </section>

      <section className='flex flex-col gap-3'>
        <Heading>Employee statement</Heading>
        <p>{MEDICAL_REFUSAL_EMPLOYEE_STATEMENT}</p>
        <p className='flex items-start gap-2'>
          <Box checked={refusal.employeeStatementAck} />
          <span>Employee acknowledges and agrees with the statement above.</span>
        </p>
        <Signature label='Employee signature' image={refusal.employeeSignature} signedAt={refusal.employeeSignedAt} />
      </section>

      <section className='flex flex-col gap-3'>
        <Heading>Company representative / witness</Heading>
        <p>{MEDICAL_REFUSAL_WITNESS_STATEMENT}</p>
        <p>
          <span className='font-semibold'>Name:</span> {refusal.witnessName || '—'}
          {refusal.witnessTitle ? <><span className='ms-4 font-semibold'>Title:</span> {refusal.witnessTitle}</> : null}
        </p>
        <Signature label='Representative / witness signature' image={refusal.witnessSignature} signedAt={refusal.witnessSignedAt} />
      </section>

      <section>
        <Heading>Additional comments / observations</Heading>
        {refusal.additionalComments ? (
          <p className='whitespace-pre-wrap'>{refusal.additionalComments}</p>
        ) : (
          <p className='text-textSecondary italic'>None.</p>
        )}
      </section>

      <p className='break-inside-avoid rounded-md border border-gray-400 p-3 font-semibold'>{MEDICAL_REFUSAL_EMERGENCY_NOTICE}</p>

      <div className='text-textSecondary flex justify-between border-t pt-2 text-xs'>
        <span>
          {context.activeOrganization.name} · {incident.incident_number}
        </span>
        <span>Generated {new Date().toLocaleDateString('en-US', { year: 'numeric', month: 'long', day: 'numeric' })}</span>
      </div>
    </div>
  )
}

export default MedicalRefusalPrintPage
