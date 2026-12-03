import type { Metadata } from 'next'
import Link from 'next/link'
import { notFound } from 'next/navigation'

import PrintButton from '@/components/common/PrintButton'
import { craneRights, loadQualification } from '@/lib/forgeCraneAccess'
import { crewStandings } from '@/lib/forgeCraneCrew'
import { canActAs, CRANE_TYPES, formatDate, QUALIFICATION_STANDING_LABELS, ROLE_LABELS } from '@/lib/forgeCraneRules'
import { requireTenantPermission } from '@/lib/forgeTenantAuth'

export const metadata: Metadata = { title: 'Crane crew card' }

// A CR80 wallet card (3.375 x 2.125 in), front and back, printed at actual size.
const PRINT_CSS = `@page { size: letter; margin: 0.5in; }
@media print {
  body * { visibility: hidden !important; }
  [data-wallet-print], [data-wallet-print] * { visibility: visible !important; }
  [data-wallet-print] { position: absolute; inset: 0 auto auto 0; gap: 0.25in; }
  [data-print-hide] { display: none !important; }
}
[data-wallet-print] .wallet { width: 3.375in; height: 2.125in; box-sizing: border-box; border: 1px solid #374151; border-radius: 0.125in; padding: 0.12in 0.15in;
  background: #fff; color: #111827; font-size: 7.5pt; line-height: 1.25; overflow: hidden; display: flex; flex-direction: column; break-inside: avoid; }
[data-wallet-print] .wallet h2 { font-size: 10pt; font-weight: 700; margin: 0; }
[data-wallet-print] .wallet .label { font-size: 6pt; text-transform: uppercase; color: #4b5563; }
[data-wallet-print] .wallet .void { border: 1px solid #b91c1c; color: #b91c1c; font-weight: 700; text-align: center; padding: 1px; margin-top: 2px; }`

const STANDARD: Record<string, string> = {
  operator: 'Qualified per OSHA 29 CFR 1926.1427 / 1910.179(b)(8). Carry while operating.',
  rigger: 'Qualified rigger per OSHA 29 CFR 1926.1425 / 1910.184. Carry while rigging.',
  signal_person: 'Qualified signal person per OSHA 29 CFR 1926.1428. Carry while signaling.'
}

/** Port slice 20: a printable wallet card for a crane operator, rigger or signal person. */
const QualificationCardPage = async ({ params }: { params: Promise<{ id: string }> }) => {
  const { id } = await params
  const context = await requireTenantPermission('cranes.view')
  const organizationId = context.activeOrganization.id
  const rights = await craneRights(organizationId, context.user.id, context.access)
  const qualification = await loadQualification(organizationId, rights, id)

  if (!qualification) notFound()

  const { standings } = await crewStandings(organizationId, [qualification])
  const standing = standings.get(qualification.id) || 'none'
  const valid = canActAs(standing)
  const certification = qualification.basis === 'certification'

  return (
    <div className='flex flex-col gap-4'>
      <style>{PRINT_CSS}</style>
      <div className='flex flex-wrap items-center gap-3' data-print-hide>
        <Link href={`/cranes/crew/${qualification.id}`} className='text-primary text-sm hover:underline'>
          ← Back to {qualification.person.name}
        </Link>
        <PrintButton />
        {!valid ? (
          <span className='text-error text-sm font-semibold' data-card-invalid>
            This qualification is not valid today ({QUALIFICATION_STANDING_LABELS[standing]}). The card prints marked NOT VALID.
          </span>
        ) : null}
      </div>
      <div className='flex flex-wrap gap-4' data-wallet-print>
        <section className='wallet' data-wallet-front>
          <p className='label'>{context.activeOrganization.name}</p>
          <h2 data-card-role>{ROLE_LABELS[qualification.role]}</h2>
          <p className='mt-1 text-[9pt] font-semibold' data-card-name>
            {qualification.person.name}
          </p>
          {qualification.person.employeeNumber ? <p data-card-employee>Employee # {qualification.person.employeeNumber}</p> : null}
          {certification ? (
            <p className='mt-1' data-card-certificate>
              <span className='label'>Certified </span>
              {qualification.certifying_body} {qualification.certificate_number}
            </p>
          ) : (
            <p className='mt-1'>
              <span className='label'>Qualified by </span>
              {context.activeOrganization.name}
            </p>
          )}
          <div className='mt-auto flex justify-between gap-2'>
            <p>
              <span className='label block'>{certification ? 'Issued' : 'Evaluated'}</span>
              <span data-card-issued>{formatDate(certification ? qualification.issued_on : qualification.evaluated_on)}</span>
            </p>
            <p className='text-right'>
              <span className='label block'>Expires</span>
              <span className='font-semibold' data-card-expires>
                {formatDate(qualification.expires_on)}
              </span>
            </p>
          </div>
          {!valid ? <p className='void'>NOT VALID: {QUALIFICATION_STANDING_LABELS[standing].toUpperCase()}</p> : null}
        </section>
        <section className='wallet' data-wallet-back>
          {qualification.role === 'operator' ? (
            <>
              <p className='label'>May operate</p>
              <p data-card-types>{(qualification.crane_types || []).map(type => CRANE_TYPES[type] || type).join(', ')}</p>
            </>
          ) : null}
          <p className='mt-1'>
            <span className='label'>Restrictions </span>
            <span data-card-restrictions>{qualification.restrictions || 'None'}</span>
          </p>
          {qualification.evaluator_name ? (
            <p className='mt-auto'>
              <span className='label'>Evaluator </span>
              <span data-card-evaluator>{qualification.evaluator_name}</span>
            </p>
          ) : null}
          <p className={'label' + (qualification.evaluator_name ? '' : ' mt-auto')}>{STANDARD[qualification.role]}</p>
        </section>
      </div>
    </div>
  )
}

export default QualificationCardPage
