import type { Metadata } from 'next'
import Link from 'next/link'
import { notFound } from 'next/navigation'
import { Button } from '@repo/ui/components/ui/button'

import { LabelImage, PrintingHeader, PrintingTabs, VersionBadge } from '@/components/printing/PrintingBits'
import LabelActionButton from '@/components/printing/TemplateButtons'
import TemplateMetaForm from '@/components/printing/TemplateMetaForm'
import { renderLabel, sampleValues } from '@/lib/forgeLabelRender'
import { isUuid, LAYOUT_KIND_LABELS, sizeLabel } from '@/lib/forgeLabelRules'
import type { TemplateVersion } from '@/lib/forgeLabels'
import { loadTemplate, printingPage } from '@/lib/forgeLabels'

export const metadata: Metadata = { title: 'Label template' }

const preview = (version: TemplateVersion) =>
  renderLabel(version.layout, { widthIn: version.width_in, heightIn: version.height_in, dpi: version.dpi }, sampleValues(version.fields), { frame: true })

const when = (value: string | null) => (value ? new Date(value).toLocaleDateString('en-US', { dateStyle: 'medium' }) : '—')

/** Port slice 32a: a label template: its published label and draft, its versions, and its details. */
const LabelTemplatePage = async ({ params }: { params: Promise<{ id: string }> }) => {
  const { id } = await params
  const page = await printingPage()

  if (!isUuid(id)) notFound()
  const loaded = await loadTemplate(page.organizationId, id)

  if (!loaded) notFound()
  const { template, draft, published, versions } = loaded
  const archived = Boolean(template.archived_at)
  const base = '/printing/templates/' + template.id

  return (
    <div className='flex flex-col gap-6' data-label-template={template.code}>
      <PrintingHeader title={template.name} description={template.category + ' · ' + template.code}>
        {published && page.canPrint && !archived && template.enabled ? (
          <Button asChild size='sm'>
            <Link href={base + '/print'} data-print-label>
              Print
            </Link>
          </Button>
        ) : null}
        {page.canTemplates && !archived ? (
          draft ? (
            <>
              <Button asChild size='sm' variant='outline'>
                <Link href={base + '/design'} data-design-draft>
                  Design draft
                </Link>
              </Button>
              <LabelActionButton kind='publish' id={template.id} />
              {published ? <LabelActionButton kind='discard' id={template.id} /> : null}
            </>
          ) : (
            <LabelActionButton kind='newDraft' id={template.id} goTo={base + '/design'} />
          )
        ) : null}
      </PrintingHeader>
      <PrintingTabs active='templates' />
      {archived ? <p className='rounded-md border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900 dark:bg-amber-900/30 dark:text-amber-100'>This template is archived.</p> : null}
      <div className='grid gap-6 lg:grid-cols-2'>
        {[published, draft].filter(Boolean).map(version => {
          const shown = preview(version!)

          return (
            <section key={version!.id} className='flex flex-col gap-2' data-version-preview={version!.status}>
              <h2 className='flex items-center gap-2 text-lg font-semibold'>
                Version {version!.version} <VersionBadge status={version!.status} />
              </h2>
              <p className='text-textSecondary text-sm'>
                {sizeLabel(version!.width_in, version!.height_in)} · {version!.dpi} DPI · {LAYOUT_KIND_LABELS[version!.layout.kind]} layout · sample values
              </p>
              <LabelImage svg={shown.svg} />
              {shown.warnings.map(warning => (
                <p key={warning} className='text-sm text-amber-700 dark:text-amber-300'>
                  {warning}
                </p>
              ))}
              <p className='text-sm'>
                <a href={(process.env.BASEPATH || '') + base + '/zpl?version=' + version!.version} className='text-primary hover:underline' data-download-zpl={version!.version}>
                  Download ZPL
                </a>
              </p>
            </section>
          )
        })}
      </div>
      <section className='flex flex-col gap-2'>
        <h2 className='text-lg font-semibold'>Versions</h2>
        <div className='overflow-x-auto rounded-md border'>
          <table className='w-full text-sm' data-label-versions>
            <thead className='bg-muted/50 text-left'>
              <tr>
                <th className='p-2'>Version</th>
                <th className='p-2'>Status</th>
                <th className='p-2'>Size</th>
                <th className='p-2'>Fields</th>
                <th className='p-2'>Published</th>
              </tr>
            </thead>
            <tbody>
              {versions.map(version => (
                <tr key={version.id} className='border-t' data-label-version={version.version}>
                  <td className='p-2'>v{version.version}</td>
                  <td className='p-2'>
                    <VersionBadge status={version.status} />
                  </td>
                  <td className='p-2'>{sizeLabel(version.width_in, version.height_in)}</td>
                  <td className='p-2'>{version.fields.map(item => item.label || item.key).join(', ') || '—'}</td>
                  <td className='p-2'>{when(version.published_at)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
      {page.canTemplates ? (
        <section className='flex flex-col gap-3'>
          <h2 className='text-lg font-semibold'>Details</h2>
          <TemplateMetaForm
            templateId={template.id}
            initial={{ name: template.name, code: template.code, category: template.category, description: template.description || '', enabled: template.enabled, layout: 'ELEMENTS' }}
          />
          <div>
            <LabelActionButton kind={archived ? 'restore' : 'archive'} id={template.id} variant={archived ? 'outline' : 'destructive'} />
          </div>
        </section>
      ) : null}
    </div>
  )
}

export default LabelTemplatePage
