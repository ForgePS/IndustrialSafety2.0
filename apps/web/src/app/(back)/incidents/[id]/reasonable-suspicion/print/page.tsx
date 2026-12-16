import Link from 'next/link'
import { notFound } from 'next/navigation'

import type { Metadata } from 'next'
import { createServiceRoleClient } from '@repo/supabase/server'

import { loadCompanyLogo } from '@/lib/forgeCompanyLogo'
import { companyLogoDataUrl } from '@/lib/forgeCompanyLogoRules'
import { formatDrugAlcoholDateTime, parseDrugAlcoholConsents } from '@/lib/forgeDrugAlcoholConsentRules'
import { incidentWithinScope } from '@/lib/forgeIncidents'
import {
  REASONABLE_SUSPICION_INDICATOR_GROUPS,
  REASONABLE_SUSPICION_INSTRUCTIONS,
  REASONABLE_SUSPICION_TITLE,
  REASONABLE_SUSPICION_TRANSPORT_OPTIONS,
  parseReasonableSuspicion,
  reasonableSuspicionHasContent,
  reasonableSuspicionTestDeadlines
} from '@/lib/forgeReasonableSuspicionRules'
import { requireTenantPermission } from '@/lib/forgeTenantAuth'
import PrintRcaButton from '../../rca/print/PrintRcaButton'
import { Box, Choices, Heading, Line, Signature } from '../../../IncidentPrintParts'

export const metadata: Metadata = { title: REASONABLE_SUSPICION_TITLE }

const PRINT_CSS = `@page { size: letter; margin: 0.6in; }
@media print {
  html, body { background: #fff !important; }
  body * { visibility: hidden !important; background-color: transparent !important; box-shadow: none !important; }
  [data-reasonable-suspicion-print], [data-reasonable-suspicion-print] * { visibility: visible !important; }
  [data-reasonable-suspicion-print] { position: absolute; inset: 0 auto auto 0; width: 100%; max-width: none; padding: 0; border-radius: 0; color: #111827; font-size: 10.5pt; }
  [data-print-hide] { display: none !important; }
  [data-reasonable-suspicion-print] section { break-inside: avoid; }
  [data-reasonable-suspicion-print] h2 { break-after: avoid; }
}`

/** The supervisor's reasonable suspicion observation for printing (1.0 printed it in platform-api incident-print.ts). */
const ReasonableSuspicionPrintPage = async ({ params }: { params: Promise<{ id: string }> }) => {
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

  const observation = parseReasonableSuspicion(incident.reasonable_suspicion)

  if (!reasonableSuspicionHasContent(observation)) notFound()

  const logo = await loadCompanyLogo(organizationId)
  const companyName = context.activeOrganization.name
  const deadlines = reasonableSuspicionTestDeadlines(observation.observedAt)

  const employees = parseDrugAlcoholConsents(incident.drug_alcohol_consents)
    .map(consent => consent.employeeName)
    .filter(Boolean)
    .join(', ')

  const indicators = new Set<string>(observation.indicators)

  return (
    <div data-reasonable-suspicion-print className='bg-card mx-auto flex w-full max-w-4xl flex-col gap-5 rounded-lg p-6 text-sm'>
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
            <img src={companyLogoDataUrl(logo)} alt={`${companyName} logo`} className='max-h-16 max-w-48 object-contain' data-testid='reasonable-suspicion-print-logo' />
          ) : null}
          <div className='font-semibold'>{companyName}</div>
        </div>
        <h1 className='text-end text-xl font-bold'>{REASONABLE_SUSPICION_TITLE}</h1>
      </header>

      <dl className='grid grid-cols-[160px_minmax(0,1fr)] gap-x-3 gap-y-1'>
        <Line label='Employee' value={employees} />
        <Line label='Incident' value={`${incident.incident_number} · ${incident.summary}`} />
        <Line label='Location' value={[incident.locations?.name, incident.divisions?.name].filter(Boolean).join(' · ')} />
        <Line label='Observed' value={formatDrugAlcoholDateTime(observation.observedAt)} />
      </dl>

      <p>{REASONABLE_SUSPICION_INSTRUCTIONS}</p>

      <section>
        <Heading>DOT-covered driver</Heading>
        <Choices
          options={[
            { id: 'yes', label: 'Yes - DOT rules apply' },
            { id: 'no', label: 'No - company policy' }
          ]}
          checked={id => (id === 'yes' ? observation.dotCovered === true : observation.dotCovered === false)}
        />
        {deadlines ? (
          <p className='mt-2' data-testid='reasonable-suspicion-print-deadlines'>
            Testing windows: alcohol test by {formatDrugAlcoholDateTime(deadlines.alcoholBy)} (2 hours; stop trying after{' '}
            {formatDrugAlcoholDateTime(deadlines.alcoholCutoff)}) · drug test by {formatDrugAlcoholDateTime(deadlines.drugBy)} (32 hours).
          </p>
        ) : null}
      </section>

      <section>
        <Heading>Observed signs</Heading>
        <div className='grid grid-cols-2 gap-x-6 gap-y-3' data-testid='reasonable-suspicion-print-signs'>
          {REASONABLE_SUSPICION_INDICATOR_GROUPS.map(group => (
            <div key={group.id}>
              <div className='mb-1 text-xs font-semibold uppercase'>{group.label}</div>
              <ul className='flex flex-col gap-1'>
                {group.options.map(option => (
                  <li key={option.id} className='flex items-start gap-2'>
                    <Box checked={indicators.has(option.id)} />
                    <span>{option.label}</span>
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </div>
        <p className='mt-2'>
          <span className='font-semibold'>Other signs:</span> {observation.indicatorsOther || '—'}
        </p>
      </section>

      <section>
        <Heading>What was observed</Heading>
        <p className='whitespace-pre-wrap' data-testid='reasonable-suspicion-print-narrative'>
          {observation.observationNarrative.trim() || '—'}
        </p>
      </section>

      <section className='flex flex-col gap-3'>
        <Heading>Observers</Heading>
        <p>
          <span className='font-semibold'>Observing supervisor:</span> {observation.observerName || '—'}
          {observation.observerTitle ? ` (${observation.observerTitle})` : ''}
        </p>
        <p className='flex items-center gap-2'>
          <Box checked={observation.observerTrained} />
          <span>Supervisor has completed reasonable-suspicion training</span>
        </p>
        <Signature label='Supervisor signature' image={observation.observerSignature} signedAt={observation.observerSignedAt} />
        <p>
          <span className='font-semibold'>Second observer:</span> {observation.secondObserverName || '—'}
          {observation.secondObserverTitle ? ` (${observation.secondObserverTitle})` : ''}
        </p>
        <Signature label='Second observer signature' image={observation.secondObserverSignature} signedAt='' />
      </section>

      <section className='flex flex-col gap-2'>
        <Heading>Removal from duty and transportation</Heading>
        <p className='flex items-center gap-2'>
          <Box checked={observation.removedFromDuty} />
          <span>
            Employee removed from safety-sensitive duty
            {observation.removedFromDutyAt ? ` - ${formatDrugAlcoholDateTime(observation.removedFromDutyAt)}` : ''}
          </span>
        </p>
        <div className='font-semibold'>Transportation (employee must not drive)</div>
        <Choices options={REASONABLE_SUSPICION_TRANSPORT_OPTIONS} checked={id => observation.transportation === id} />
        {observation.transportation === 'other' && observation.transportationOther ? <p>Other: {observation.transportationOther}</p> : null}
      </section>

      <section>
        <Heading>Employee statement / explanation</Heading>
        <p className='whitespace-pre-wrap'>{observation.employeeStatement.trim() || '—'}</p>
      </section>

      <section>
        <Heading>Follow-up / outcome</Heading>
        <p className='whitespace-pre-wrap'>{observation.followUpNotes.trim() || '—'}</p>
      </section>

      <div className='text-textSecondary flex justify-between border-t pt-2 text-xs'>
        <span>
          {companyName} · {incident.incident_number}
        </span>
        <span>Generated {new Date().toLocaleDateString('en-US', { year: 'numeric', month: 'long', day: 'numeric' })}</span>
      </div>
    </div>
  )
}

export default ReasonableSuspicionPrintPage
