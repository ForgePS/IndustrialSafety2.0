import type { Metadata } from 'next'
import Link from 'next/link'
import { notFound } from 'next/navigation'

import { qualifyFormData } from '@/app/(back)/cranes/crew/data'
import CraneTabs from '@/components/cranes/CraneTabs'
import QualificationForm from '@/components/cranes/QualificationForm'
import { covers, craneRights, loadQualification } from '@/lib/forgeCraneAccess'
import { ROLE_LABELS } from '@/lib/forgeCraneRules'
import { requireTenantPermission } from '@/lib/forgeTenantAuth'

export const metadata: Metadata = { title: 'Renew a crane crew qualification' }

/** Port slice 20: renew a qualification (new certificate or evaluation). It restarts the clock and clears a suspension or revocation. */
const RenewQualificationPage = async ({ params }: { params: Promise<{ id: string }> }) => {
  const { id } = await params
  const context = await requireTenantPermission('cranes.qualify')
  const organizationId = context.activeOrganization.id
  const rights = await craneRights(organizationId, context.user.id, context.access)
  const qualification = await loadQualification(organizationId, rights, id)

  if (!qualification || !covers(rights.qualify, qualification.person.locationId)) notFound()

  const data = await qualifyFormData(organizationId, rights)
  const people = data.people.filter(person => person.id === qualification.personnel_id)

  if (!people.length) notFound()

  const certification = qualification.basis === 'certification'

  return (
    <div className='flex flex-col gap-6'>
      <div>
        <Link href={`/cranes/crew/${qualification.id}`} className='text-primary text-sm hover:underline'>
          ← {qualification.person.name}
        </Link>
        <h1 className='text-textPrimary mt-1 text-3xl font-bold'>Renew {ROLE_LABELS[qualification.role].toLowerCase()} qualification</h1>
        <p className='text-textSecondary mt-2'>
          Enter the new certificate or evaluation. It replaces the one on record, and reinstates a suspended or revoked qualification.
        </p>
      </div>
      <CraneTabs active='crew' canManage={Boolean(rights.manage)} />
      <QualificationForm
        fixedPerson
        people={people}
        evaluators={data.evaluators}
        settings={data.settings}
        today={data.today}
        initial={{
          personnelId: qualification.personnel_id,
          role: qualification.role,
          craneTypes: qualification.crane_types || [],
          basis: qualification.basis,
          certifyingBody: certification ? qualification.certifying_body || '' : '',
          certificateNumber: certification ? qualification.certificate_number || '' : '',
          issuedOn: '',
          expiresOn: '',
          evaluatedOn: data.today,
          evaluatorPersonnelId: '',
          evaluatorName: '',
          notes: '',
          restrictions: qualification.restrictions || ''
        }}
      />
    </div>
  )
}

export default RenewQualificationPage
