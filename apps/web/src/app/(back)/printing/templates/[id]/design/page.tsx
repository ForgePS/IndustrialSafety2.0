import type { Metadata } from 'next'
import { notFound, redirect } from 'next/navigation'

import LabelDesigner from '@/components/printing/LabelDesigner'
import { PrintingHeader } from '@/components/printing/PrintingBits'
import { isUuid } from '@/lib/forgeLabelRules'
import { listMedia, loadTemplate, printingPage } from '@/lib/forgeLabels'

export const metadata: Metadata = { title: 'Label designer' }

/** Port slice 32a: design a template's draft. Without a draft, back to the template to start one. */
const LabelDesignPage = async ({ params }: { params: Promise<{ id: string }> }) => {
  const { id } = await params
  const page = await printingPage()

  if (!isUuid(id)) notFound()
  if (!page.canTemplates) redirect('/printing/templates/' + id)
  const [loaded, media] = await Promise.all([loadTemplate(page.organizationId, id), listMedia(page.organizationId)])

  if (!loaded) notFound()
  if (!loaded.draft || loaded.template.archived_at) redirect('/printing/templates/' + id)
  const { draft, template } = loaded

  return (
    <div className='flex flex-col gap-4'>
      <PrintingHeader title={'Design ' + template.name} />
      <LabelDesigner
        key={draft.id}
        templateId={template.id}
        templateName={template.name}
        version={draft.version}
        media={media.map(item => ({ id: item.id, name: item.name, width_in: item.width_in, height_in: item.height_in }))}
        initial={{ widthIn: draft.width_in, heightIn: draft.height_in, dpi: draft.dpi, layout: draft.layout, fields: draft.fields }}
      />
    </div>
  )
}

export default LabelDesignPage
