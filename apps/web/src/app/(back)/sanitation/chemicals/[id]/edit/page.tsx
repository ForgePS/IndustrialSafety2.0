import type { Metadata } from 'next'
import { notFound } from 'next/navigation'

import { ChemicalForm } from '@/components/sanitation/CleaningForms'
import { ArchiveButton } from '@/components/sanitation/SanitationButtons'
import { SanitationHeader, SanitationTabs } from '@/components/sanitation/SanitationBits'
import { listAreas } from '@/lib/forgeSanitation'
import { listSanitationChemicals } from '@/lib/forgeSanitationCleaning'
import { isUuid } from '@/lib/forgeSanitationRules'
import { sanitationPage } from '@/lib/forgeSanitationServer'

export const metadata: Metadata = { title: 'Edit sanitation chemical' }

/** Port slice 30b: change how a sanitation chemical is used, or take it off the list. */
const EditChemicalPage = async ({ params }: { params: Promise<{ id: string }> }) => {
  const { id } = await params
  const page = await sanitationPage()

  if (!page.rights.manage || !isUuid(id)) notFound()
  const [rows, areas] = await Promise.all([listSanitationChemicals(page.organizationId), listAreas(page.organizationId, page.grant)])
  const row = rows.find(item => item.id === id)

  if (!row) notFound()

  return (
    <div className='flex flex-col gap-6'>
      <SanitationHeader title={row.product_name} description='How it is used for sanitation.'>
        <ArchiveButton kind='chemical' id={row.id} name={row.product_name} redirectTo='/sanitation/chemicals' />
      </SanitationHeader>
      <SanitationTabs active='chemicals' />
      <ChemicalForm
        id={row.id}
        productName={row.product_name}
        initial={{
          chemical_id: row.chemical_id,
          purpose: row.purpose,
          concentration: row.concentration || '',
          application_method: row.application_method || '',
          contact_time: row.contact_time || '',
          food_contact_approved: row.food_contact_approved,
          restricted_area_ids: row.restricted_area_ids,
          notes: row.notes || ''
        }}
        catalog={[]}
        areas={areas.map(area => ({ id: area.id, name: area.name }))}
      />
    </div>
  )
}

export default EditChemicalPage
