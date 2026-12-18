import type { Metadata } from 'next'
import Link from 'next/link'
import { Button } from '@repo/ui/components/ui/button'

import { PrintingHeader, PrintingTabs, VersionBadge } from '@/components/printing/PrintingBits'
import { LAYOUT_KIND_LABELS, sizeLabel } from '@/lib/forgeLabelRules'
import { listTemplates, printingPage } from '@/lib/forgeLabels'

export const metadata: Metadata = { title: 'Labels & Printing' }

/** Port slice 32a: the company's label templates, by category, with their published and draft versions. */
const PrintingPage = async ({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) => {
  const page = await printingPage()
  const params = await searchParams
  const showArchived = params.archived === '1'
  const templates = await listTemplates(page.organizationId, showArchived)
  const categories = [...new Set(templates.map(row => row.category))]

  return (
    <div className='flex flex-col gap-6'>
      <PrintingHeader title='Labels & Printing' description='Label templates for asset, LOTO, supply, inspection and other labels, and the label stock they print on.'>
        {page.canTemplates ? (
          <Button asChild>
            <Link href='/printing/templates/new' data-new-label-template>
              New template
            </Link>
          </Button>
        ) : null}
      </PrintingHeader>
      <PrintingTabs active='templates' />
      {templates.length ? (
        categories.map(category => (
          <section key={category} className='flex flex-col gap-2'>
            <h2 className='text-lg font-semibold'>{category}</h2>
            <div className='overflow-x-auto rounded-md border'>
              <table className='w-full text-sm' data-label-templates={category}>
                <thead className='bg-muted/50 text-left'>
                  <tr>
                    <th className='p-2'>Template</th>
                    <th className='p-2'>Code</th>
                    <th className='p-2'>Size</th>
                    <th className='p-2'>Layout</th>
                    <th className='p-2'>Version</th>
                  </tr>
                </thead>
                <tbody>
                  {templates
                    .filter(row => row.category === category)
                    .map(row => (
                      <tr key={row.id} className='border-t' data-label-template-row={row.code}>
                        <td className='p-2'>
                          <Link href={'/printing/templates/' + row.id} className='text-primary font-medium hover:underline'>
                            {row.name}
                          </Link>
                          {row.archived_at ? <span className='text-textSecondary ml-2 text-xs'>Archived</span> : null}
                          {!row.enabled ? <span className='text-textSecondary ml-2 text-xs'>Off</span> : null}
                          {row.description ? <p className='text-textSecondary text-xs'>{row.description}</p> : null}
                        </td>
                        <td className='p-2 font-mono text-xs'>{row.code}</td>
                        <td className='p-2'>{row.published ? sizeLabel(row.published.width_in, row.published.height_in) : '—'}</td>
                        <td className='p-2'>{row.published ? LAYOUT_KIND_LABELS[row.published.kind] || row.published.kind : '—'}</td>
                        <td className='p-2'>
                          <div className='flex flex-wrap items-center gap-1'>
                            {row.published ? (
                              <>
                                <span>v{row.published.version}</span>
                                <VersionBadge status='published' />
                              </>
                            ) : null}
                            {row.draft ? (
                              <>
                                <span>v{row.draft.version}</span>
                                <VersionBadge status='draft' />
                              </>
                            ) : null}
                          </div>
                        </td>
                      </tr>
                    ))}
                </tbody>
              </table>
            </div>
          </section>
        ))
      ) : (
        <p className='text-textSecondary text-sm' data-no-label-templates>
          No label templates yet.{page.canTemplates ? ' Make one to design and print labels.' : ''}
        </p>
      )}
      <p className='text-sm'>
        <Link href={showArchived ? '/printing' : '/printing?archived=1'} className='text-primary hover:underline'>
          {showArchived ? 'Hide archived templates' : 'Show archived templates'}
        </Link>
      </p>
    </div>
  )
}

export default PrintingPage
