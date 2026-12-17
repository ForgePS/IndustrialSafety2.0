import type { Metadata } from 'next'
import { redirect } from 'next/navigation'

import TemplateEditor from '@/components/sanitation/TemplateEditor'
import { SanitationHeader, SanitationTabs } from '@/components/sanitation/SanitationBits'
import { loadTemplate } from '@/lib/forgeSanitation'
import { isUuid } from '@/lib/forgeSanitationRules'
import { sanitationPage } from '@/lib/forgeSanitationServer'

export const metadata: Metadata = { title: 'New sanitation checklist' }

/** Port slice 30a: a new company checklist, blank or copied from another (?from=). */
const NewTemplatePage = async ({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) => {
  const page = await sanitationPage()

  if (!page.canTemplates) redirect('/sanitation/templates')
  const params = await searchParams
  const from = isUuid(params.from) ? await loadTemplate(page.organizationId, params.from as string) : null

  return (
    <div className='flex flex-col gap-6'>
      <SanitationHeader title={from ? 'Copy ' + from.name : 'New checklist'} />
      <SanitationTabs active='templates' />
      <TemplateEditor
        initial={
          from
            ? {
                code: '',
                name: `${from.name} (copy)`.slice(0, 200),
                category: from.category,
                description: from.description || '',
                sections: from.sections,
                copied_from_id: from.id
              }
            : {
                code: '',
                name: '',
                category: 'custom',
                description: '',
                sections: [{ id: 'section-1', title: '', questions: [{ id: 'question', label: '', riskLevel: 'minor' }] }]
              }
        }
      />
    </div>
  )
}

export default NewTemplatePage
