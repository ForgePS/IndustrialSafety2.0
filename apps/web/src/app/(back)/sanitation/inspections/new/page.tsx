import type { Metadata } from 'next'
import { redirect } from 'next/navigation'

import { StartInspectionForm } from '@/components/sanitation/FieldForms'
import { SanitationHeader, SanitationTabs } from '@/components/sanitation/SanitationBits'
import { companyLocations, listAreas, listTemplates, locationsIn } from '@/lib/forgeSanitation'
import { isUuid, questionCount } from '@/lib/forgeSanitationRules'
import { sanitationPage } from '@/lib/forgeSanitationServer'

export const metadata: Metadata = { title: 'Start a sanitation inspection' }

/** Port slice 30a: choose the area and checklist and start an inspection (inspect at the location). */
const NewInspectionPage = async ({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) => {
  const page = await sanitationPage()

  if (!page.rights.inspect) redirect('/sanitation/inspections')
  const params = await searchParams
  const [all, areas, templates] = await Promise.all([companyLocations(page.organizationId), listAreas(page.organizationId, page.rights.inspect), listTemplates(page.organizationId)])
  const locations = locationsIn(page.rights.inspect, all)
  const area = areas.find(item => item.id === params.area)
  const template = templates.find(item => item.id === params.template)

  return (
    <div className='flex flex-col gap-6'>
      <SanitationHeader title='Start an inspection' />
      <SanitationTabs active='inspections' />
      <StartInspectionForm
        initial={{
          location_id: area?.location_id || (locations.length === 1 ? locations[0].id : ''),
          area_id: area?.id || '',
          template_id: template?.id || '',
          title: '',
          shift: '',
          product_line: '',
          production_order: '',
          offline_client_id: isUuid(params.client) ? (params.client as string) : ''
        }}
        locations={locations}
        areas={areas.map(item => ({ id: item.id, name: item.name, location_id: item.location_id, is_priority: item.is_priority }))}
        templates={templates.map(item => ({ id: item.id, name: item.name, category: item.category, questions: questionCount(item.sections), builtIn: !item.organization_id }))}
      />
    </div>
  )
}

export default NewInspectionPage
