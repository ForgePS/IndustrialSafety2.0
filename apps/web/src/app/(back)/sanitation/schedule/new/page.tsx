import type { Metadata } from 'next'
import { redirect } from 'next/navigation'

import { ScheduleForm } from '@/components/sanitation/CleaningForms'
import { SanitationHeader, SanitationTabs } from '@/components/sanitation/SanitationBits'
import { scheduleChoices } from '@/lib/forgeSanitationSchedulePage'
import { sanitationPage } from '@/lib/forgeSanitationServer'

export const metadata: Metadata = { title: 'Add to the sanitation schedule' }

/** Port slice 30b: add an entry to the master sanitation schedule. */
const NewSchedulePage = async ({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) => {
  const page = await sanitationPage()

  if (!page.rights.manage) redirect('/sanitation/schedule')
  const params = await searchParams
  const choices = await scheduleChoices(page.organizationId, page.rights.manage)
  const area = choices.areas.find(item => item.id === params.area)

  return (
    <div className='flex flex-col gap-6'>
      <SanitationHeader title='Add to the schedule' description='What is cleaned, how, how often and by whom.' />
      <SanitationTabs active='schedule' />
      <ScheduleForm
        id={null}
        initial={{
          location_id: area?.location_id || (choices.locations.length === 1 ? choices.locations[0].id : ''),
          zone_id: area?.zone_id || '',
          area_id: area?.id || '',
          asset_id: '',
          loto_procedure_id: '',
          title: '',
          procedure: '',
          frequency: 'daily',
          cleaning_method: '',
          assigned_personnel_id: '',
          estimated_minutes: '',
          requires_shutdown: false,
          requires_loto: false,
          confined_space: false,
          ppe: '',
          tools: '',
          chemical_ids: [],
          food_contact: false,
          allergen_concern: false,
          dust_hazard: false,
          verification_required: true,
          verification_method: 'visual',
          next_due_at: '',
          status: 'active'
        }}
        {...choices}
      />
    </div>
  )
}

export default NewSchedulePage
