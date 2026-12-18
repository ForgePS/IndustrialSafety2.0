import type { Metadata } from 'next'
import Link from 'next/link'
import { notFound, redirect } from 'next/navigation'

import LabelPrintSheet from '@/components/printing/LabelPrintSheet'
import { PrintingHeader } from '@/components/printing/PrintingBits'
import { isUuid, sizeLabel } from '@/lib/forgeLabelRules'
import { loadTemplate, pickVersion, printingPage } from '@/lib/forgeLabels'
import { listPrinters, printGrant, printingRights } from '@/lib/forgePrinting'
import { printerAvailable } from '@/lib/forgePrintingRules'

export const metadata: Metadata = { title: 'Print label' }

/**
 * Port slice 32a: print a template's published version (or ?version=, for people who manage templates) from the browser;
 * slice 32b: or send it to a published printer.
 */
const PrintLabelPage = async ({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> }) => {
  const { id } = await params
  const query = await searchParams
  const page = await printingPage()

  if (!isUuid(id)) notFound()
  if (!page.canPrint) redirect('/printing/templates/' + id)
  const loaded = await loadTemplate(page.organizationId, id)

  if (!loaded) notFound()
  const asked = typeof query.version === 'string' && page.canTemplates ? query.version : null
  const version = asked ? pickVersion(loaded, asked) : loaded.published

  if (!version || loaded.template.archived_at || !loaded.template.enabled) redirect('/printing/templates/' + id)

  // Slice 32b: published printers at the person's locations, default ones first.
  const who = await printingRights()
  const grant = who ? printGrant(who) : null
  const printers = grant && who ? (await listPrinters(who.organizationId, grant, true)).filter(printer => printer.bridge_id) : []
  const now = Date.now()

  const choices = printers
    .map(printer => ({ id: printer.id, name: printer.display_name || printer.name, note: printerAvailable(printer, printer.bridge, now).reason, isDefault: printer.is_default }))
    .sort((a, b) => Number(b.isDefault) - Number(a.isDefault))

  return (
    <div className='flex flex-col gap-6'>
      <PrintingHeader
        title={'Print ' + loaded.template.name}
        description={`Version ${version.version}${version.status === 'published' ? '' : ' (' + version.status + ')'} · ${sizeLabel(version.width_in, version.height_in)}`}
      >
        <Link href={'/printing/templates/' + id} className='text-primary text-sm hover:underline'>
          Back to template
        </Link>
      </PrintingHeader>
      <LabelPrintSheet
        layout={version.layout}
        widthIn={version.width_in}
        heightIn={version.height_in}
        dpi={version.dpi}
        fields={version.fields}
        templateId={loaded.template.id}
        version={asked}
        printers={choices}
      />
    </div>
  )
}

export default PrintLabelPage
