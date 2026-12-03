import type { Metadata } from 'next'
import Link from 'next/link'

import { qualifyFormData } from '@/app/(back)/cranes/crew/data'
import CraneTabs from '@/components/cranes/CraneTabs'
import QualificationForm from '@/components/cranes/QualificationForm'
import { craneRights } from '@/lib/forgeCraneAccess'
import { isUuid, ROLE_LABELS } from '@/lib/forgeCraneRules'
import { requireTenantPermission } from '@/lib/forgeTenantAuth'

export const metadata: Metadata = { title: 'Qualify crane crew' }

/** Port slice 20: record a certification or an employer evaluation and qualify a person as a crane operator, rigger or signal person. */
const NewQualificationPage = async ({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) => {
  const context = await requireTenantPermission('cranes.qualify')
  const organizationId = context.activeOrganization.id
  const rights = await craneRights(organizationId, context.user.id, context.access)
  const data = await qualifyFormData(organizationId, rights)
  const query = await searchParams
  const preset = typeof query.person === 'string' && isUuid(query.person) && data.people.some(person => person.id === query.person) ? query.person : ''
  const role = typeof query.role === 'string' && query.role in ROLE_LABELS ? query.role : ''

  return (
    <div className='flex flex-col gap-6'>
      <div>
        <Link href='/cranes/crew' className='text-primary text-sm hover:underline'>
          ← Qualified crew
        </Link>
        <h1 className='text-textPrimary mt-1 text-3xl font-bold'>Qualify someone</h1>
        <p className='text-textSecondary mt-2'>
          OSHA 1926.1427, .1425 and .1428: crane operators are certified (mobile and tower cranes) and evaluated by the employer; riggers and signal persons are qualified by a
          third party or by the employer.
        </p>
      </div>
      <CraneTabs active='crew' canManage={Boolean(rights.manage)} />
      <QualificationForm
        people={data.people}
        evaluators={data.evaluators}
        settings={data.settings}
        today={data.today}
        initial={{
          personnelId: preset,
          role,
          craneTypes: [],
          basis: 'employer',
          certifyingBody: '',
          certificateNumber: '',
          issuedOn: '',
          expiresOn: '',
          evaluatedOn: data.today,
          evaluatorPersonnelId: '',
          evaluatorName: '',
          notes: '',
          restrictions: ''
        }}
      />
    </div>
  )
}

export default NewQualificationPage
