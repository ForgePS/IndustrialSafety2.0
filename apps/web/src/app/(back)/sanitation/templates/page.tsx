import type { Metadata } from 'next'
import Link from 'next/link'
import { Button } from '@repo/ui/components/ui/button'

import { SanitationHeader, SanitationTabs } from '@/components/sanitation/SanitationBits'
import { listTemplates } from '@/lib/forgeSanitation'
import { questionCount, TEMPLATE_CATEGORIES } from '@/lib/forgeSanitationRules'
import type { TemplateCategory } from '@/lib/forgeSanitationRules'
import { sanitationPage } from '@/lib/forgeSanitationServer'

export const metadata: Metadata = { title: 'Sanitation checklists' }

/** Port slice 30a: the 19 built-in checklists and the company's own. Company-wide managers copy and write checklists. */
const TemplatesPage = async () => {
  const page = await sanitationPage()
  const templates = await listTemplates(page.organizationId)

  const groups = [
    { title: "Company's checklists", rows: templates.filter(row => row.organization_id) },
    { title: 'Built-in checklists', rows: templates.filter(row => !row.organization_id) }
  ]

  return (
    <div className='flex flex-col gap-6'>
      <SanitationHeader title='Checklists' description='Inspection checklists. Copy a built-in checklist to change it for your facilities.'>
        {page.canTemplates ? (
          <Button asChild>
            <Link href='/sanitation/templates/new' data-new-template>
              New checklist
            </Link>
          </Button>
        ) : null}
      </SanitationHeader>
      <SanitationTabs active='templates' />
      {groups.map(group => (
        <section key={group.title} className='flex flex-col gap-2'>
          <h2 className='text-lg font-semibold'>{group.title}</h2>
          {group.rows.length ? (
            <div className='overflow-x-auto rounded-md border'>
              <table className='w-full text-sm' data-templates={group.title}>
                <thead className='bg-muted/50 text-left'>
                  <tr>
                    <th className='p-2'>Checklist</th>
                    <th className='p-2'>Category</th>
                    <th className='p-2'>Questions</th>
                    <th className='p-2'>Version</th>
                  </tr>
                </thead>
                <tbody>
                  {group.rows.map(row => (
                    <tr key={row.id} className='border-t' data-template-row={row.code || row.name}>
                      <td className='p-2'>
                        <Link href={'/sanitation/templates/' + row.id} className='text-primary font-medium hover:underline'>
                          {row.name}
                        </Link>
                        {row.description ? <p className='text-textSecondary text-xs'>{row.description}</p> : null}
                      </td>
                      <td className='p-2'>{TEMPLATE_CATEGORIES[row.category as TemplateCategory] || row.category}</td>
                      <td className='p-2'>{questionCount(row.sections)}</td>
                      <td className='p-2'>{row.version}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <p className='text-textSecondary text-sm'>None yet.</p>
          )}
        </section>
      ))}
    </div>
  )
}

export default TemplatesPage
