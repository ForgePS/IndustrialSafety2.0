import type { Metadata } from 'next'
import Link from 'next/link'
import { notFound } from 'next/navigation'
import { TbChevronRight } from 'react-icons/tb'

import FieldInspectionRunner from '@/components/field/FieldInspectionRunner'
import ItemPhotosView from '@/components/inspections/ItemPhotosView'
import { fieldPage } from '@/lib/forgeField'
import { loadFieldInspection } from '@/lib/forgeFieldInspections'
import { fieldActionPath, OPEN_INSPECTION_STATUSES } from '@/lib/forgeFieldRules'
import { isUuid } from '@/lib/forgeScanRules'

export const metadata: Metadata = { title: 'Inspection' }

const RESULT: Record<string, { label: string; tone: string }> = {
  pass: { label: 'Passed', tone: 'bg-green-700' },
  fail: { label: 'Failed', tone: 'bg-red-600' },
  needs_attention: { label: 'Needs attention', tone: 'bg-amber-500' }
}

/**
 * Field slice F3: an inspection. Open ones show the runner (answering needs inspections.edit, completing
 * inspections.submit); finished ones show the result, the findings and the corrective action opened for each.
 */
const FieldInspectionPage = async ({ params }: { params: Promise<{ id: string }> }) => {
  const session = await fieldPage()
  const { id } = await params

  if (!isUuid(id)) notFound()

  const loaded = await loadFieldInspection(session, id)

  if (!loaded) notFound()

  const { inspection, items, findings } = loaded
  const open = OPEN_INSPECTION_STATUSES.includes(inspection.status)
  const result = RESULT[inspection.result] || null

  return (
    <div className='flex flex-col gap-5' data-field-inspection={inspection.inspection_number} data-status={inspection.status}>
      <header>
        <p className='text-textSecondary text-xs font-semibold uppercase tracking-wide'>
          {[inspection.inspection_number, inspection.locations?.name, inspection.inspection_date].filter(Boolean).join(' · ')}
        </p>
        <h1 className='text-textPrimary text-2xl font-extrabold'>{inspection.template_name_snapshot || 'Inspection'}</h1>
        {inspection.status === 'returned' && inspection.return_reason ? (
          <p className='mt-2 rounded-lg bg-amber-50 p-3 text-sm text-amber-900'>
            <span className='font-bold'>Returned for changes:</span> {inspection.return_reason}
          </p>
        ) : null}
      </header>

      {open && loaded.canAnswer ? (
        <FieldInspectionRunner
          organizationId={session.organizationId}
          userId={session.userId}
          title={[inspection.template_name_snapshot || 'Inspection', inspection.inspection_number].filter(Boolean).join(' ')}
          inspectionId={inspection.id}
          items={items.map(item => ({
            id: item.id,
            section_label: item.section_label,
            prompt: item.prompt,
            guidance: item.guidance,
            response_type: item.response_type,
            is_required: item.is_required,
            finding_on: item.finding_on || [],
            code_note: item.code_note,
            response_value: item.response_value,
            notes: item.notes
          }))}
          photos={loaded.photos}
          canUploadPhotos={loaded.canUploadPhotos}
          canComplete={loaded.canComplete}
          needsSignature={!loaded.signed && session.view.permissions.has('records.evidence.upload')}
        />
      ) : open ? (
        <p className='bg-backgroundPaper border-divider text-textSecondary rounded-lg border p-4'>
          You can see this inspection but not answer it. Ask your supervisor for permission to carry out inspections.
        </p>
      ) : (
        <div className='flex flex-col gap-5' data-testid='field-inspection-result'>
          <div className={'rounded-lg p-4 text-white ' + (result?.tone || 'bg-slate-700')}>
            <p className='text-2xl font-extrabold'>{result?.label || 'Completed'}</p>
            <p className='text-sm opacity-90'>
              {items.filter(item => item.response_value).length} of {items.length} answered · {findings.length} {findings.length === 1 ? 'finding' : 'findings'}
            </p>
          </div>

          {findings.length ? (
            <section className='flex flex-col gap-2'>
              <h2 className='text-textPrimary text-lg font-bold'>Findings</h2>
              <ul className='bg-backgroundPaper divide-divider border-divider divide-y overflow-hidden rounded-lg border'>
                {findings.map((finding: any) => (
                  <li key={finding.id} data-finding={finding.title}>
                    {finding.action ? (
                      <Link href={fieldActionPath(finding.action.id)} className='hover:bg-actionHover flex min-h-16 items-center gap-3 px-4 py-3'>
                        <div className='min-w-0 flex-1'>
                          <p className='text-textPrimary font-semibold'>{finding.title}</p>
                          <p className='text-textSecondary text-sm'>Corrective action {finding.action.action_number}</p>
                        </div>
                        {finding.severity === 'critical' ? <span className='shrink-0 rounded bg-red-600 px-2 py-0.5 text-xs font-bold text-white'>Critical</span> : null}
                        <TbChevronRight className='text-textSecondary shrink-0 text-xl' aria-hidden />
                      </Link>
                    ) : (
                      <div className='px-4 py-3'>
                        <p className='text-textPrimary font-semibold'>{finding.title}</p>
                        <p className='text-textSecondary text-sm'>{finding.status === 'closed' ? 'Closed' : 'No corrective action yet'}</p>
                      </div>
                    )}
                  </li>
                ))}
              </ul>
            </section>
          ) : null}

          <section className='flex flex-col gap-2'>
            <h2 className='text-textPrimary text-lg font-bold'>Answers</h2>
            <ul className='bg-backgroundPaper divide-divider border-divider divide-y overflow-hidden rounded-lg border'>
              {items.map(item => (
                <li key={item.id} className='px-4 py-3'>
                  <p className='text-textPrimary font-semibold'>{item.prompt}</p>
                  <p className='text-textSecondary text-sm'>{[item.response_value ? String(item.response_value).toUpperCase() : 'Not answered', item.notes].filter(Boolean).join(' · ')}</p>
                  <ItemPhotosView prompt={item.prompt} photos={loaded.photos.filter(photo => photo.itemId === item.id)} />
                </li>
              ))}
            </ul>
          </section>
        </div>
      )}

      <Link href={`/inspections/${inspection.id}`} className='text-primary min-h-11 py-2 text-sm font-semibold'>
        Full inspection record on the full site
      </Link>
    </div>
  )
}

export default FieldInspectionPage
