import type { Metadata } from 'next'

import { stockFormData } from '@/app/(back)/supplies/formData'
import { FieldNotAllowed, FieldScreenHeader } from '@/components/field/ops/FieldBits'
import OnlineOnly from '@/components/field/offline/OnlineOnly'
import { IssueForm } from '@/components/supplies/StockForms'
import { fieldPlace } from '@/lib/forgeFieldOpsRules'
import { fieldPage } from '@/lib/forgeField'
import { departmentChoices, loadSupplySettings, personnelChoices } from '@/lib/forgeSupplyAccess'
import { supplySession } from '@/lib/forgeSupplyServer'

export const metadata: Metadata = { title: 'Issue supplies' }

/**
 * Field slice F6: hand out supplies and PPE from a supply room. The person receiving them signs on the phone (slice 28:
 * the signature is required when the company says so; items needing training are checked as they're added).
 */
const FieldSupplyIssue = async () => {
  const session = await fieldPage()
  const who = session.view.moduleRoutes.has('/supplies') ? await supplySession() : null

  if (!who?.rights.issue) return <FieldNotAllowed title='Issue supplies'>You don&apos;t have permission to issue supplies.</FieldNotAllowed>

  const [data, people, departments, settings] = await Promise.all([
    stockFormData(who.organizationId, who.rights, 'issue'),
    personnelChoices(who.organizationId),
    departmentChoices(who.organizationId),
    loadSupplySettings(who.organizationId)
  ])

  // The Field app's chosen location picks the room when it has exactly one there.
  const place = fieldPlace(session.locationId, session.locations)
  const roomsHere = place ? data.rooms.filter((room: any) => room.location_id === place) : []

  return (
    <div className='flex flex-col gap-4'>
      <FieldScreenHeader title='Issue supplies' back={{ href: '/field/supplies', label: 'Safety supplies' }} description='The person receiving them signs. PPE they keep stays assigned to them until it is returned.' />
      <OnlineOnly reason='supplies'>
        <IssueForm
          data={data}
          people={people.map(person => ({ id: person.id, name: person.name, employee_number: person.employee_number, department_id: person.department_id }))}
          departments={departments}
          requireSignature={settings.require_signature}
          canOverride={settings.allow_training_override && Boolean(who.rights.manage)}
          initialRoomId={roomsHere.length === 1 ? roomsHere[0].id : undefined}
          doneHref='/field/supplies?issued='
        />
      </OnlineOnly>
    </div>
  )
}

export default FieldSupplyIssue
