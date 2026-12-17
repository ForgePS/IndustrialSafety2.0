import Link from 'next/link'
import { notFound } from 'next/navigation'

import type { Metadata } from 'next'
import { createServiceRoleClient } from '@repo/supabase/server'

import { loadCompanyLogo } from '@/lib/forgeCompanyLogo'
import { companyLogoDataUrl } from '@/lib/forgeCompanyLogoRules'
import { DRUG_ALCOHOL_CONSENT_TITLE, drugAlcoholConsentsToPrint, parseDrugAlcoholConsents } from '@/lib/forgeDrugAlcoholConsentRules'
import { incidentWithinScope } from '@/lib/forgeIncidents'
import { INCIDENT_PRINT_TITLE, incidentPrintDetailRows, incidentPrintForms, incidentPrintReference } from '@/lib/forgeIncidentPrintRules'
import { getEffectiveLookup } from '@/lib/forgeLookups'
import { MEDICAL_REFUSAL_TITLE, medicalRefusalDetailRows, medicalRefusalHasContent, parseMedicalRefusal } from '@/lib/forgeMedicalRefusalRules'
import {
  REASONABLE_SUSPICION_TITLE,
  parseReasonableSuspicion,
  reasonableSuspicionDetailRows,
  reasonableSuspicionHasContent
} from '@/lib/forgeReasonableSuspicionRules'
import { requireTenantPermission } from '@/lib/forgeTenantAuth'
import PrintRcaButton from '../rca/print/PrintRcaButton'
import DrugAlcoholConsentSheet from '../../DrugAlcoholConsentSheet'
import { Heading, Line, Signature } from '../../IncidentPrintParts'
import IncidentPrintFormChoice from './IncidentPrintFormChoice'

export const metadata: Metadata = { title: INCIDENT_PRINT_TITLE }

// The report on letter pages; each drug & alcohol consent form starts its own page, as it does in its own printout.
const PRINT_CSS = `@page { size: letter; margin: 0.6in; }
@media print {
  html, body { background: #fff !important; }
  body * { visibility: hidden !important; background-color: transparent !important; box-shadow: none !important; }
  [data-incident-print], [data-incident-print] * { visibility: visible !important; }
  [data-incident-print] { position: absolute; inset: 0 auto auto 0; width: 100%; max-width: none; padding: 0; border-radius: 0; color: #111827; font-size: 10.5pt; }
  [data-print-hide] { display: none !important; }
  [data-incident-print] section { break-inside: avoid; }
  [data-incident-print] h2 { break-after: avoid; }
  [data-incident-print] article { break-before: page; }
}`

const Rows = ({ rows, testId }: { rows: Array<{ label: string; value: string }>; testId?: string }) => (
  <dl className='grid grid-cols-[180px_minmax(0,1fr)] gap-x-3 gap-y-1' data-testid={testId}>
    {rows.map(row => (
      <Line key={row.label} label={row.label} value={row.value} />
    ))}
  </dl>
)

/**
 * The incident report for printing (1.0 incidents "Download PDF", platform-api industrial/incident-print.ts): the
 * details and narrative, the reasonable suspicion observation when recorded, then the medical refusal and every drug &
 * alcohol consent form in full (each on its own page), as the person printing picks: either form, both or neither
 * (`?forms=`, see incidentPrintForms).
 */
const IncidentPrintPage = async ({
  params,
  searchParams
}: {
  params: Promise<{ id: string }>
  searchParams: Promise<{ forms?: string | string[] }>
}) => {
  const context = await requireTenantPermission('incidents.view')
  const { id } = await params
  const { forms } = await searchParams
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

  const [statusLookup, typeLookup, severityLookup, reporter, logo] = await Promise.all([
    getEffectiveLookup({ organizationId, lookupKey: 'incidents.status' }),
    getEffectiveLookup({ organizationId, lookupKey: 'incidents.type' }),
    getEffectiveLookup({ organizationId, lookupKey: 'incidents.severity' }),
    incident.reported_by_personnel_id
      ? supabase
          .from('forge_personnel')
          .select('first_name, last_name')
          .eq('organization_id', organizationId)
          .eq('id', incident.reported_by_personnel_id)
          .maybeSingle()
          .then((result: { data: { first_name?: string; last_name?: string } | null }) => result.data)
      : Promise.resolve(null),
    loadCompanyLogo(organizationId)
  ])

  const label = (lookup: { options: Array<{ key: string; label: string }> } | null, key: string | null) =>
    lookup?.options.find(option => option.key === key)?.label ?? ''

  const companyName = context.activeOrganization.name
  const logoUrl = logo ? companyLogoDataUrl(logo) : null
  const reference = incidentPrintReference(incident)

  const details = incidentPrintDetailRows({
    incident,
    typeLabel: label(typeLookup, incident.incident_type),
    severityLabel: label(severityLookup, incident.severity),
    statusLabel: label(statusLookup, incident.status),
    reportedBy: reporter ? [reporter.first_name, reporter.last_name].filter(Boolean).join(' ') : ''
  })

  const parsedRefusal = parseMedicalRefusal(incident.medical_refusal)
  const recordedRefusal = medicalRefusalHasContent(parsedRefusal) ? parsedRefusal : null
  const parsedSuspicion = parseReasonableSuspicion(incident.reasonable_suspicion)
  const suspicion = reasonableSuspicionHasContent(parsedSuspicion) ? parsedSuspicion : null
  const recordedConsents = parseDrugAlcoholConsents(incident.drug_alcohol_consents)
  const recorded = { 'medical-refusal': Boolean(recordedRefusal), 'drug-alcohol': recordedConsents.length > 0 }
  const chosen = incidentPrintForms(forms, recorded)
  const refusal = chosen['medical-refusal'] ? recordedRefusal : null
  const consents = chosen['drug-alcohol'] ? recordedConsents : []

  return (
    <div data-incident-print className='bg-card mx-auto flex w-full max-w-4xl flex-col gap-8 rounded-lg p-6 text-sm' data-testid='incident-print'>
      <style>{PRINT_CSS}</style>
      <div data-print-hide className='flex flex-wrap items-center gap-3'>
        <PrintRcaButton />
        <IncidentPrintFormChoice recorded={recorded} chosen={chosen} />
        <Link className='text-primary underline' href={`/incidents/${incident.id}`}>
          Back to incident
        </Link>
        {consents.length ? (
          <span className='text-textSecondary'>
            Includes {consents.length === 1 ? 'the drug & alcohol consent form' : `${consents.length} drug & alcohol consent forms`}, each on its own page.
          </span>
        ) : null}
      </div>

      <header className='flex flex-wrap items-center justify-between gap-3 border-b-2 pb-3'>
        <div className='flex items-center gap-3'>
          {logoUrl ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={logoUrl} alt={`${companyName} logo`} className='max-h-16 max-w-48 object-contain' />
          ) : null}
          <div className='font-semibold'>{companyName}</div>
        </div>
        <h1 className='text-end text-xl font-bold'>
          {INCIDENT_PRINT_TITLE}
          <div className='text-base font-semibold'>{incident.incident_number}</div>
        </h1>
      </header>

      <section>
        <Heading>Details</Heading>
        <Rows rows={details.map(([rowLabel, value]) => ({ label: rowLabel, value }))} testId='incident-print-details' />
      </section>

      <section>
        <Heading>Description</Heading>
        {incident.description ? <p className='whitespace-pre-wrap'>{incident.description}</p> : <p className='text-textSecondary italic'>None recorded.</p>}
      </section>

      <section>
        <Heading>Immediate corrective action(s)</Heading>
        {incident.immediate_actions ? (
          <p className='whitespace-pre-wrap'>{incident.immediate_actions}</p>
        ) : (
          <p className='text-textSecondary italic'>None recorded.</p>
        )}
      </section>

      {suspicion ? (
        <section className='flex flex-col gap-3' data-testid='incident-print-reasonable-suspicion'>
          <Heading>{REASONABLE_SUSPICION_TITLE}</Heading>
          <Rows rows={reasonableSuspicionDetailRows(suspicion)} />
          <div className='grid gap-4 md:grid-cols-2'>
            <Signature label='Supervisor signature' image={suspicion.observerSignature} signedAt={suspicion.observerSignedAt} />
            {suspicion.secondObserverSignature ? <Signature label='Second observer signature' image={suspicion.secondObserverSignature} signedAt='' /> : null}
          </div>
        </section>
      ) : null}

      {refusal ? (
        <section className='flex flex-col gap-3' data-testid='incident-print-medical-refusal'>
          <Heading>{MEDICAL_REFUSAL_TITLE}</Heading>
          <Rows rows={medicalRefusalDetailRows(refusal)} />
          <div className='grid gap-4 md:grid-cols-2'>
            <Signature label='Employee signature' image={refusal.employeeSignature} signedAt={refusal.employeeSignedAt} />
            <Signature label='Witness signature' image={refusal.witnessSignature} signedAt={refusal.witnessSignedAt} />
          </div>
        </section>
      ) : null}

      {consents.length ? (
        <section data-testid='incident-print-consent-summary'>
          <Heading>{DRUG_ALCOHOL_CONSENT_TITLE}</Heading>
          <p>
            {consents.length === 1 ? 'One consent form follows' : `${consents.length} consent forms follow`}, one page per employee:{' '}
            {consents.map(consent => consent.employeeName || 'Unnamed employee').join(', ')}.
          </p>
        </section>
      ) : null}

      <div className='text-textSecondary flex justify-between border-t pt-2 text-xs'>
        <span>
          {companyName} · {incident.incident_number}
        </span>
        <span>Generated {new Date().toLocaleDateString('en-US', { year: 'numeric', month: 'long', day: 'numeric' })}</span>
      </div>

      {drugAlcoholConsentsToPrint(consents).map(({ consent, number }) => (
        <DrugAlcoholConsentSheet
          key={consent.id}
          consent={consent}
          companyName={companyName}
          logo={logoUrl}
          reference={reference}
          footer={`${companyName} · ${incident.incident_number} · Consent form ${number} of ${consents.length}`}
        />
      ))}
    </div>
  )
}

export default IncidentPrintPage
