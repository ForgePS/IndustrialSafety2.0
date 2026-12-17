import type { Metadata } from 'next'
import { redirect } from 'next/navigation'

import { PrintingHeader, PrintingTabs } from '@/components/printing/PrintingBits'
import TemplateMetaForm from '@/components/printing/TemplateMetaForm'
import { printingPage } from '@/lib/forgeLabels'

export const metadata: Metadata = { title: 'New label template' }

/** Port slice 32a: a new label template; it opens in the designer with a first draft. */
const NewLabelTemplatePage = async () => {
  const page = await printingPage()

  if (!page.canTemplates) redirect('/printing')

  return (
    <div className='flex flex-col gap-6'>
      <PrintingHeader title='New label template' />
      <PrintingTabs active='templates' />
      <TemplateMetaForm initial={{ name: '', code: '', category: 'Asset Labels', description: '', enabled: true, layout: 'ELEMENTS' }} />
    </div>
  )
}

export default NewLabelTemplatePage
