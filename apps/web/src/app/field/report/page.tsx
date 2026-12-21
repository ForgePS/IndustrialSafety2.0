import type { Metadata } from 'next'
import Link from 'next/link'
import { TbChevronRight } from 'react-icons/tb'

import { fieldPage } from '@/lib/forgeField'
import { availableFieldLinks, FIELD_REPORT_TYPES } from '@/lib/forgeFieldRules'

export const metadata: Metadata = { title: 'Report' }

/** Field slices F1 and F3: the Report tab. Each type opens its guided Field form (F3); equipment goes through a scan. */
const FieldReport = async () => {
  const session = await fieldPage()
  const types = availableFieldLinks(FIELD_REPORT_TYPES, session.view)

  return (
    <div className='flex flex-col gap-4'>
      <div>
        <h1 className='text-textPrimary text-2xl font-extrabold'>Report</h1>
        <p className='text-textSecondary text-sm'>What do you need to report?</p>
      </div>
      <ul className='flex flex-col gap-3'>
        {types.map(type => (
          <li key={type.key}>
            <Link
              href={type.href}
              data-report-type={type.key}
              className='bg-backgroundPaper border-divider hover:border-primary flex min-h-20 items-center gap-3 rounded-lg border p-4'
            >
              <div className='min-w-0 flex-1'>
                <p className='text-textPrimary text-lg font-bold'>{type.label}</p>
                {type.description ? <p className='text-textSecondary text-sm'>{type.description}</p> : null}
              </div>
              <TbChevronRight className='text-textSecondary shrink-0 text-xl' aria-hidden />
            </Link>
          </li>
        ))}
      </ul>
      <p className='text-textSecondary text-sm'>In an emergency, call your plant&apos;s emergency number or 911 first.</p>
    </div>
  )
}

export default FieldReport
