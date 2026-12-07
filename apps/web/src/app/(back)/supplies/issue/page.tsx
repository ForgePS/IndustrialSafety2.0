import type { Metadata } from 'next'
import { redirect } from 'next/navigation'

import { SupplyHeader } from '@/components/supplies/SupplyBadges'
import { IssueForm } from '@/components/supplies/StockForms'
import { departmentChoices, loadSupplySettings, personnelChoices } from '@/lib/forgeSupplyAccess'
import { supplyPage } from '@/lib/forgeSupplyServer'

import { stockFormData } from '../formData'

export const metadata: Metadata = { title: 'Issue supplies' }

const one = (value: unknown) => (typeof value === 'string' ? value : undefined)

/**
 * Port slice 28: issue supplies and PPE from a supply room to a person, who signs for them. Items that need training
 * are checked against the person's current training as they are added.
 */
const IssuePage = async ({
  searchParams
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>
}) => {
  const params = await searchParams
  const page = await supplyPage()

  if (!page.rights.issue) redirect('/supplies')

  const [data, people, departments, settings] = await Promise.all([
    stockFormData(page.organizationId, page.rights, 'issue'),
    personnelChoices(page.organizationId),
    departmentChoices(page.organizationId),
    loadSupplySettings(page.organizationId)
  ])

  return (
    <div className='flex flex-col gap-6'>
      <SupplyHeader
        title='Issue supplies'
        description='Hand out supplies and PPE. The person receiving them signs; PPE they keep is assigned to them until it is returned.'
      />
      <IssueForm
        data={data}
        people={people.map(person => ({
          id: person.id,
          name: person.name,
          employee_number: person.employee_number,
          department_id: person.department_id
        }))}
        departments={departments}
        requireSignature={settings.require_signature}
        canOverride={settings.allow_training_override && Boolean(page.rights.manage)}
        initialRoomId={one(params.room)}
        initialPersonId={one(params.person)}
      />
    </div>
  )
}

export default IssuePage
