import type { Metadata } from 'next'
import { redirect } from 'next/navigation'

import { lineFormValues } from '../../formValues'
import { lineFormData } from '../formData'
import LineForm from '@/components/manufacturing/LineForm'
import { isUuid } from '@/lib/forgeManufacturingRules'
import { mfgPage } from '@/lib/forgeManufacturingServer'

export const metadata: Metadata = { title: 'Add production line' }

/** Port slice 25: add a production line at a location the person manages. */
const NewLinePage = async ({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) => {
  const params = await searchParams
  const page = await mfgPage()

  if (!page.rights.manage) redirect('/manufacturing/lines')
  const data = await lineFormData(page.organizationId, page.rights.manage)

  const location =
    typeof params.location === 'string' && isUuid(params.location) && data.locations.some(item => item.id === params.location)
      ? params.location
      : data.locations.length === 1
        ? data.locations[0].id
        : ''

  return (
    <div className='flex flex-col gap-6'>
      <h1 className='text-textPrimary text-3xl font-bold'>Add production line</h1>
      <LineForm initial={lineFormValues(null, location)} {...data} />
    </div>
  )
}

export default NewLinePage
