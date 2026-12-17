import type { Metadata } from 'next'
import Link from 'next/link'
import { notFound } from 'next/navigation'
import { Button } from '@repo/ui/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@repo/ui/components/ui/card'

import { ArchiveButton, PrintButton } from '@/components/sanitation/SanitationButtons'
import { SanitationHeader, SanitationTabs, SeverityBadge } from '@/components/sanitation/SanitationBits'
import { loadTemplate } from '@/lib/forgeSanitation'
import { isUuid, questionCount, TEMPLATE_CATEGORIES } from '@/lib/forgeSanitationRules'
import type { TemplateCategory } from '@/lib/forgeSanitationRules'
import { sanitationPage } from '@/lib/forgeSanitationServer'

export const metadata: Metadata = { title: 'Sanitation checklist' }

const TemplatePage = async ({ params }: { params: Promise<{ id: string }> }) => {
  const { id } = await params
  const page = await sanitationPage()
  const template = isUuid(id) ? await loadTemplate(page.organizationId, id) : null

  if (!template) notFound()
  const builtIn = !template.organization_id

  return (
    <div className='flex flex-col gap-6'>
      <SanitationHeader
        title={template.name}
        description={`${TEMPLATE_CATEGORIES[template.category as TemplateCategory] || template.category} · ${questionCount(template.sections)} questions · version ${template.version}${builtIn ? ' · built-in' : ''}${template.archived_at ? ' · archived' : ''}`}
      >
        <PrintButton />
        {page.rights.inspect && !template.archived_at ? (
          <Button asChild variant='outline'>
            <Link href={'/sanitation/inspections/new?template=' + template.id}>Start an inspection</Link>
          </Button>
        ) : null}
        {page.canTemplates ? (
          <Button asChild variant='outline'>
            <Link href={'/sanitation/templates/new?from=' + template.id} data-copy-template>
              Copy
            </Link>
          </Button>
        ) : null}
        {page.canTemplates && !builtIn && !template.archived_at ? (
          <>
            <Button asChild>
              <Link href={`/sanitation/templates/${template.id}/edit`} data-edit-template>
                Edit
              </Link>
            </Button>
            <ArchiveButton kind='template' id={template.id} name={template.name} redirectTo='/sanitation/templates' />
          </>
        ) : null}
      </SanitationHeader>
      <SanitationTabs active='templates' />
      {template.description ? <p className='text-sm'>{template.description}</p> : null}
      {template.sections.map(section => (
        <Card key={section.id}>
          <CardHeader>
            <CardTitle className='text-lg'>{section.title}</CardTitle>
          </CardHeader>
          <CardContent className='flex flex-col gap-3 text-sm'>
            {section.questions.map(question => (
              <div key={question.id} className='flex flex-col gap-1 border-b pb-3 last:border-0' data-template-question={question.id}>
                <div className='flex flex-wrap items-center gap-2'>
                  <span className='font-medium'>{question.label}</span>
                  <SeverityBadge severity={question.autoFail ? 'critical' : question.riskLevel} />
                  {question.autoFail ? <span className='text-textSecondary text-xs'>Auto-fail</span> : null}
                  {question.photoRequired ? <span className='text-textSecondary text-xs'>Photo</span> : null}
                  {question.measurementRequired ? <span className='text-textSecondary text-xs'>Dust measurement</span> : null}
                </div>
                {question.description ? <p className='text-textSecondary'>{question.description}</p> : null}
                {question.regulationRef ? <p className='text-textSecondary text-xs'>{question.regulationRef}</p> : null}
              </div>
            ))}
          </CardContent>
        </Card>
      ))}
    </div>
  )
}

export default TemplatePage
