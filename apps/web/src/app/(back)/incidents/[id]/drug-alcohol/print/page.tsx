import Link from 'next/link'
import { notFound } from 'next/navigation'

import type { Metadata } from 'next'
import { createServiceRoleClient } from '@repo/supabase/server'

import { loadCompanyLogo } from '@/lib/forgeCompanyLogo'
import { companyLogoDataUrl } from '@/lib/forgeCompanyLogoRules'
import { DRUG_ALCOHOL_CONSENT_TITLE, drugAlcoholConsentsToPrint, parseDrugAlcoholConsents } from '@/lib/forgeDrugAlcoholConsentRules'
import { incidentWithinScope } from '@/lib/forgeIncidents'
import { incidentPrintReference } from '@/lib/forgeIncidentPrintRules'
import { requireTenantPermission } from '@/lib/forgeTenantAuth'
import PrintRcaButton from '../../rca/print/PrintRcaButton'
import DrugAlcoholConsentSheet from '../../../DrugAlcoholConsentSheet'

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

/**
 * The incident's drug & alcohol consent forms for printing (1.0 printed them in platform-api incident-print.ts):
 * all of them, or with ?consent=<form id> only that employee's form.
 */
const DrugAlcoholPrintPage = async ({
  params,
  searchParams
}: {
  params: Promise<{ id: string }>
  searchParams: Promise<{ consent?: string | string[] }>
}) => {
  const context = await requireTenantPermission('incidents.view')
  const { id } = await params
  const { consent: consentParam } = await searchParams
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
  const sheets = drugAlcoholConsentsToPrint(consents, Array.isArray(consentParam) ? consentParam[0] : consentParam)

  if (!sheets.length) notFound()

  const logo = await loadCompanyLogo(organizationId)
  const companyName = context.activeOrganization.name

  const reference = incidentPrintReference(incident)

  return (
    <div data-drug-alcohol-print className='bg-card mx-auto flex w-full max-w-4xl flex-col gap-10 rounded-lg p-6 text-sm'>
      <style>{PRINT_CSS}</style>
      <div data-print-hide className='flex flex-wrap items-center gap-3'>
        <PrintRcaButton />
        <Link className='text-primary underline' href={`/incidents/${incident.id}`}>
          Back to incident
        </Link>
        <span className='text-textSecondary'>
          {sheets.length === 1 ? '1 consent form' : `${sheets.length} consent forms, each on its own page`}
        </span>
        {sheets.length < consents.length ? (
          <Link className='text-primary underline' href={`/incidents/${incident.id}/drug-alcohol/print`}>
            Print all {consents.length} consent forms
          </Link>
        ) : null}
      </div>
      {sheets.map(({ consent, number }) => (
        <DrugAlcoholConsentSheet
          key={consent.id}
          consent={consent}
          companyName={companyName}
          logo={logo ? companyLogoDataUrl(logo) : null}
          reference={reference}
          footer={`${companyName} · ${incident.incident_number} · Consent form ${number} of ${consents.length}`}
        />
      ))}
    </div>
  )
}

export default DrugAlcoholPrintPage
