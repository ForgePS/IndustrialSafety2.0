import type { Metadata } from 'next'
import { notFound } from 'next/navigation'

import { ScheduleForm, scheduleInput } from '@/components/sanitation/CleaningForms'
import { ArchiveButton } from '@/components/sanitation/SanitationButtons'
import { SanitationHeader, SanitationTabs } from '@/components/sanitation/SanitationBits'
import { covers } from '@/lib/forgeSanitation'
import { loadSchedule } from '@/lib/forgeSanitationCleaning'
import { isUuid } from '@/lib/forgeSanitationRules'
import { scheduleChoices } from '@/lib/forgeSanitationSchedulePage'
import { sanitationPage } from '@/lib/forgeSanitationServer'

export const metadata: Metadata = { title: 'Edit schedule entry' }

/** Port slice 30b: change or archive a master schedule entry (managers at its location). */
const EditSchedulePage = async ({ params }: { params: Promise<{ id: string }> }) => {
  const { id } = await params
  const page = await sanitationPage()
  const row = isUuid(id) ? await loadSchedule(page.organizationId, id) : null

  if (!row || row.archived_at || !covers(page.rights.manage, row.location_id)) notFound()
  const choices = await scheduleChoices(page.organizationId, page.rights.manage)

  return (
    <div className='flex flex-col gap-6'>
      <SanitationHeader title={row.title} description={`Revision ${row.revision}`}>
        <ArchiveButton kind='schedule' id={row.id} name={row.title} redirectTo='/sanitation/schedule' />
      </SanitationHeader>
      <SanitationTabs active='schedule' />
      <ScheduleForm
        id={row.id}
        initial={{
          location_id: row.location_id,
          zone_id: row.zone_id || '',
          area_id: row.area_id || '',
          asset_id: row.asset_id || '',
          loto_procedure_id: row.loto_procedure_id || '',
          title: row.title,
          procedure: row.procedure || '',
          frequency: row.frequency,
          cleaning_method: row.cleaning_method || '',
          assigned_personnel_id: row.assigned_personnel_id || '',
          estimated_minutes: row.estimated_minutes ? String(row.estimated_minutes) : '',
          requires_shutdown: row.requires_shutdown,
          requires_loto: row.requires_loto,
          confined_space: row.confined_space,
          ppe: row.ppe.join(', '),
          tools: row.tools.join(', '),
          chemical_ids: row.chemical_ids,
          food_contact: row.food_contact,
          allergen_concern: row.allergen_concern,
          dust_hazard: row.dust_hazard,
          verification_required: row.verification_required,
          verification_method: row.verification_method,
          next_due_at: scheduleInput(row.next_due_at),
          status: row.status
        }}
        {...choices}
      />
    </div>
  )
}

export default EditSchedulePage
