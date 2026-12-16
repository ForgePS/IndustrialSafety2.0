import type { ReactNode } from 'react'

import Link from 'next/link'
import { notFound } from 'next/navigation'

import type { Metadata } from 'next'
import { createServiceRoleClient } from '@repo/supabase/server'

import { loadCompanyLogo } from '@/lib/forgeCompanyLogo'
import { companyLogoDataUrl } from '@/lib/forgeCompanyLogoRules'
import {
  DRUG_ALCOHOL_CONSENT_INTRO,
  DRUG_ALCOHOL_CONSENT_OPTIONS,
  DRUG_ALCOHOL_CONSENT_TITLE,
  DRUG_ALCOHOL_REASON_OPTIONS,
  DRUG_ALCOHOL_SUBSTANCE_OPTIONS,
  DRUG_ALCOHOL_TEST_STATUS_OPTIONS,
  formatDrugAlcoholDateTime,
  parseDrugAlcoholConsents
} from '@/lib/forgeDrugAlcoholConsentRules'
import type { DrugAlcoholConsent } from '@/lib/forgeDrugAlcoholConsentRules'
import { incidentWithinScope } from '@/lib/forgeIncidents'
import { requireTenantPermission } from '@/lib/forgeTenantAuth'
import PrintRcaButton from '../../rca/print/PrintRcaButton'

export const metadata: Metadata = { title: DRUG_ALCOHOL_CONSENT_TITLE }

// Printable consent forms, one per employee, each on its own letter page or pages.
const PRINT_CSS = `@page { size: letter; margin: 0.6in; }
@media print {
  html, body { background: #fff !important; }
  body * { visibility: hidden !important; background-color: transparent !important; box-shadow: none !important; }
  [data-drug-alcohol-print], [data-drug-alcohol-print] * { visibility: visible !important; }
  [data-drug-alcohol-print] { position: absolute; inset: 0 auto auto 0; width: 100%; max-width: none; padding: 0; border-radius: 0; color: #111827; font-size: 10.5pt; }
  [data-print-hide] { display: none !important; }
  [data-drug-alcohol-print] section { break-inside: avoid; }
  [data-drug-alcohol-print] h2 { break-after: avoid; }
  [data-drug-alcohol-print] article + article { break-before: page; }
}`

const Heading = ({ children }: { children: ReactNode }) => (
  <h2 className='mb-2 border-b pb-1 text-sm font-bold uppercase tracking-wide'>{children}</h2>
)

const Box = ({ checked }: { checked: boolean }) => (
  <span aria-hidden className='inline-flex h-4 w-4 shrink-0 items-center justify-center border border-gray-700 text-xs leading-none'>
    {checked ? '✓' : ''}
  </span>
)

const Choices = ({ options, checked, testId }: { options: ReadonlyArray<{ id: string; label: string }>; checked: (id: string) => boolean; testId?: string }) => (
  <ul className='flex flex-wrap gap-x-5 gap-y-1' data-testid={testId}>
    {options.map(option => (
      <li key={option.id} className='flex items-center gap-2'>
        <Box checked={checked(option.id)} />
        <span>{option.label}</span>
      </li>
    ))}
  </ul>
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
      <span>Date / time: {signedAt ? formatDrugAlcoholDateTime(signedAt) : '__________'}</span>
    </div>
  </div>
)

const Line = ({ label, value }: { label: string; value: string }) => (
  <div className='contents'>
    <dt className='font-semibold'>{label}</dt>
    <dd className='whitespace-pre-wrap'>{value || '—'}</dd>
  </div>
)

const ConsentSheet = ({
  consent,
  companyName,
  logo,
  reference,
  footer
}: {
  consent: DrugAlcoholConsent
  companyName: string
  logo: string | null
  reference: Array<[string, string]>
  footer: string
}) => (
  <article className='flex flex-col gap-5' data-testid='drug-alcohol-print-consent'>
    <header className='flex flex-wrap items-center justify-between gap-3 border-b-2 pb-3'>
      <div className='flex items-center gap-3'>
        {logo ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={logo} alt={`${companyName} logo`} className='max-h-16 max-w-48 object-contain' data-testid='drug-alcohol-print-logo' />
        ) : null}
        <div className='font-semibold'>{companyName}</div>
      </div>
      <h1 className='text-end text-xl font-bold'>{DRUG_ALCOHOL_CONSENT_TITLE}</h1>
    </header>

    <dl className='grid grid-cols-[140px_minmax(0,1fr)] gap-x-3 gap-y-1'>
      <Line label='Employee' value={consent.employeeName} />
      {reference.map(([label, value]) => (
        <Line key={label} label={label} value={value} />
      ))}
    </dl>

    <section>
      <Heading>Reason for testing</Heading>
      <p className='mb-2 flex items-center gap-2'>
        <Box checked={consent.testingRequired} />
        <span>Drug and/or alcohol testing required for this employee</span>
      </p>
      <Choices options={DRUG_ALCOHOL_REASON_OPTIONS} checked={id => consent.reason === id} testId='drug-alcohol-print-reasons' />
      {consent.reason === 'other' && consent.reasonOther ? <p className='mt-1'>Other reason: {consent.reasonOther}</p> : null}
    </section>

    <section className='flex flex-col gap-2'>
      {DRUG_ALCOHOL_CONSENT_INTRO.map(paragraph => (
        <p key={paragraph.slice(0, 40)}>{paragraph}</p>
      ))}
    </section>

    <section>
      <Heading>Employee consent acknowledgments</Heading>
      <ul className='flex flex-col gap-1' data-testid='drug-alcohol-print-acknowledgments'>
        {DRUG_ALCOHOL_CONSENT_OPTIONS.map(option => (
          <li key={option.id} className='flex items-start gap-2'>
            <Box checked={consent.consent[option.id]} />
            <span>{option.label}</span>
          </li>
        ))}
      </ul>
    </section>

    <section className='flex flex-col gap-3'>
      <Heading>Signatures</Heading>
      <Signature label='Employee signature' image={consent.employeeSignature} signedAt={consent.employeeSignedAt} />
      <p>
        <span className='font-semibold'>Witness name:</span> {consent.witnessName || '—'}
      </p>
      <Signature label='Witness signature' image={consent.witnessSignature} signedAt={consent.witnessSignedAt} />
    </section>

    <section className='flex flex-col gap-3'>
      <Heading>Test details</Heading>
      <div>
        <div className='mb-1 font-semibold'>Substances</div>
        <Choices options={DRUG_ALCOHOL_SUBSTANCE_OPTIONS} checked={id => (consent.substances as string[]).includes(id)} />
      </div>
      <div>
        <div className='mb-1 font-semibold'>Test status</div>
        <Choices options={DRUG_ALCOHOL_TEST_STATUS_OPTIONS} checked={id => consent.testStatus === id} />
      </div>
      <dl className='grid grid-cols-[160px_minmax(0,1fr)] gap-x-3 gap-y-1'>
        <Line label='Collection site' value={consent.collectionSite} />
        <Line label='Ordered / scheduled' value={formatDrugAlcoholDateTime(consent.orderedAt)} />
        <Line label='Collection completed' value={formatDrugAlcoholDateTime(consent.completedAt)} />
        <Line label='Result / MRO notes' value={consent.resultNotes} />
      </dl>
    </section>

    <section>
      <Heading>Additional comments</Heading>
      {consent.additionalComments ? <p className='whitespace-pre-wrap'>{consent.additionalComments}</p> : <p className='text-textSecondary italic'>None.</p>}
    </section>

    <div className='text-textSecondary flex justify-between border-t pt-2 text-xs'>
      <span>{footer}</span>
      <span>Generated {new Date().toLocaleDateString('en-US', { year: 'numeric', month: 'long', day: 'numeric' })}</span>
    </div>
  </article>
)

/** The incident's drug & alcohol consent forms for printing (1.0 printed them in platform-api incident-print.ts). */
const DrugAlcoholPrintPage = async ({ params }: { params: Promise<{ id: string }> }) => {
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

  const consents = parseDrugAlcoholConsents(incident.drug_alcohol_consents)

  if (!consents.length) notFound()

  const logo = await loadCompanyLogo(organizationId)
  const companyName = context.activeOrganization.name

  const reference: Array<[string, string]> = [
    ['Incident', `${incident.incident_number} · ${incident.summary}`],
    ['Occurred', new Date(incident.occurred_at).toLocaleString('en-US')],
    ['Location', [incident.locations?.name, incident.divisions?.name].filter(Boolean).join(' · ')]
  ]

  return (
    <div data-drug-alcohol-print className='bg-card mx-auto flex w-full max-w-4xl flex-col gap-10 rounded-lg p-6 text-sm'>
      <style>{PRINT_CSS}</style>
      <div data-print-hide className='flex flex-wrap items-center gap-3'>
        <PrintRcaButton />
        <Link className='text-primary underline' href={`/incidents/${incident.id}`}>
          Back to incident
        </Link>
        <span className='text-textSecondary'>
          {consents.length === 1 ? '1 consent form' : `${consents.length} consent forms, each on its own page`}
        </span>
      </div>
      {consents.map((consent, index) => (
        <ConsentSheet
          key={consent.id}
          consent={consent}
          companyName={companyName}
          logo={logo ? companyLogoDataUrl(logo) : null}
          reference={reference}
          footer={`${companyName} · ${incident.incident_number} · Consent form ${index + 1} of ${consents.length}`}
        />
      ))}
    </div>
  )
}

export default DrugAlcoholPrintPage
