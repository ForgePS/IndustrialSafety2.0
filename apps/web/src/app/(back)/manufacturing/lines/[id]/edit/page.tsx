import type { Metadata } from 'next'
import { notFound } from 'next/navigation'

import { lineFormValues } from '../../../formValues'
import { lineFormData } from '../../formData'
import LineForm from '@/components/manufacturing/LineForm'
import { covers } from '@/lib/forgeManufacturingAccess'
import { lineCourses, lineJsas, lineMachines, loadLine, mfgPage } from '@/lib/forgeManufacturingServer'

export const metadata: Metadata = { title: 'Edit production line' }

/** Port slice 25: change a line's set-up, machines, required training and JSAs (managers at its location). */
const EditLinePage = async ({ params }: { params: Promise<{ id: string }> }) => {
  const { id } = await params
  const page = await mfgPage()
  const line = await loadLine(page.organizationId, id)

  if (!line || line.status === 'archived' || !covers(page.rights.manage, line.location_id)) notFound()

  const [data, machines, courses, jsas] = await Promise.all([
    lineFormData(page.organizationId, page.rights.manage),
    lineMachines(page.organizationId, [line.id]),
    lineCourses(page.organizationId, line.id),
    lineJsas(page.organizationId, line.id)
  ])

  // Machines already on the line stay listed even when their asset has moved since.
  const known = new Set(data.assets.map(asset => asset.id))

  const assets = [
    ...data.assets,
    ...machines
      .filter(item => !known.has(item.asset_id))
      .map(item => ({ id: item.asset_id, asset_number: item.asset?.asset_number || '', name: item.asset?.name || 'Machine', location_id: item.asset?.location_id || null }))
  ]

  return (
    <div className='flex flex-col gap-6'>
      <h1 className='text-textPrimary text-3xl font-bold'>Edit line {line.line_number}</h1>
      <LineForm
        lineId={line.id}
        initial={lineFormValues(line, '', { machines, course_ids: courses.map(item => item.id), jsa_ids: jsas.map(item => item.id) })}
        {...data}
        assets={assets}
      />
    </div>
  )
}

export default EditLinePage
