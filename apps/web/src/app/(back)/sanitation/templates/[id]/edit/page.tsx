import type { Metadata } from 'next'
import { notFound } from 'next/navigation'

import TemplateEditor from '@/components/sanitation/TemplateEditor'
import { SanitationHeader, SanitationTabs } from '@/components/sanitation/SanitationBits'
import { loadTemplate } from '@/lib/forgeSanitation'
import { isUuid } from '@/lib/forgeSanitationRules'
import { sanitationPage } from '@/lib/forgeSanitationServer'

export const metadata: Metadata = { title: 'Edit sanitation checklist' }

const EditTemplatePage = async ({ params }: { params: Promise<{ id: string }> }) => {
  const { id } = await params
  const page = await sanitationPage()
  const template = isUuid(id) ? await loadTemplate(page.organizationId, id) : null

  if (!template || !template.organization_id || template.archived_at || !page.canTemplates) notFound()

  return (
    <div className='flex flex-col gap-6'>
      <SanitationHeader title={'Edit ' + template.name} description='Changing the questions makes a new version. Inspections already started keep the version they started with.' />
      <SanitationTabs active='templates' />
      <TemplateEditor
        templateId={template.id}
        initial={{ code: template.code || '', name: template.name, category: template.category, description: template.description || '', sections: template.sections }}
      />
    </div>
  )
}

export default EditTemplatePage
