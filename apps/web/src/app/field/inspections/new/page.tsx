import type { Metadata } from 'next'
import { redirect } from 'next/navigation'

import FieldStartInspection from '@/components/field/FieldStartInspection'
import { fieldPage } from '@/lib/forgeField'
import { listFieldInspectionTemplates } from '@/lib/forgeFieldInspections'

export const metadata: Metadata = { title: 'Start an inspection' }

/** Field slice F3: start an inspection from one of the company's active checklists. */
const FieldNewInspectionPage = async () => {
  const session = await fieldPage()

  if (!session.view.moduleRoutes.has('/inspections') || !session.view.permissions.has('inspections.create')) redirect('/field/inspections')

  const templates = await listFieldInspectionTemplates(session)

  return (
    <div className='flex flex-col gap-4'>
      <div>
        <h1 className='text-textPrimary text-2xl font-extrabold'>Start an inspection</h1>
        <p className='text-textSecondary text-sm'>Choose a checklist. It starts today{session.locationId ? ' at this location' : ''}.</p>
      </div>
      <FieldStartInspection templates={templates} locations={session.locations} locationId={session.locationId || (session.locations.length === 1 ? session.locations[0].id : null)} />
    </div>
  )
}

export default FieldNewInspectionPage
