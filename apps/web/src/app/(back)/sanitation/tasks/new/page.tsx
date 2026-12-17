import type { Metadata } from 'next'
import { redirect } from 'next/navigation'

import { NewTaskForm } from '@/components/sanitation/CleaningForms'
import { SanitationHeader, SanitationTabs } from '@/components/sanitation/SanitationBits'
import { companyLocations, listAreas, locationsIn } from '@/lib/forgeSanitation'
import { personnelChoices } from '@/lib/forgeSanitationCleaning'
import { sanitationPage } from '@/lib/forgeSanitationServer'

export const metadata: Metadata = { title: 'New cleaning task' }

/** Port slice 30b: a one-off cleaning task (spills, extra cleaning), outside the master schedule. */
const NewTaskPage = async () => {
  const page = await sanitationPage()

  if (!page.rights.manage) redirect('/sanitation/tasks')
  const [all, areas, people] = await Promise.all([companyLocations(page.organizationId), listAreas(page.organizationId, page.rights.manage), personnelChoices(page.organizationId)])
  const locations = locationsIn(page.rights.manage, all)

  return (
    <div className='flex flex-col gap-6'>
      <SanitationHeader title='New cleaning task' description='A one-off cleaning job. Regular cleaning belongs on the master schedule.' />
      <SanitationTabs active='tasks' />
      <NewTaskForm
        initial={{
          schedule_id: '',
          location_id: locations.length === 1 ? locations[0].id : '',
          area_id: '',
          title: '',
          procedure: '',
          due_at: '',
          assigned_personnel_id: '',
          requires_loto: false,
          food_contact: false,
          verification_required: true,
          verification_method: 'visual'
        }}
        locations={locations}
        areas={areas.map(area => ({ id: area.id, name: area.name, location_id: area.location_id }))}
        people={people}
      />
    </div>
  )
}

export default NewTaskPage
