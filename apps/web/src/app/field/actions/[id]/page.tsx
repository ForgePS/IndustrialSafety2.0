import type { Metadata } from 'next'
import Link from 'next/link'
import { notFound } from 'next/navigation'

import FieldActionControls from '@/components/field/FieldActionControls'
import ItemPhotosView from '@/components/inspections/ItemPhotosView'
import { fieldPage } from '@/lib/forgeField'
import { loadFieldAction } from '@/lib/forgeFieldActions'
import { CAPA_STATUS_LABELS, dueDay } from '@/lib/forgeFieldRules'
import { isUuid } from '@/lib/forgeScanRules'

export const metadata: Metadata = { title: 'Corrective action' }

const day = (value: string | null | undefined) => (value ? new Date(value).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' }) : '')
const when = (value: string) => new Date(value).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })

/**
 * Field slice F3: one corrective action. What needs fixing, by when, the plan, updates and photos; add an update or a
 * photo, and mark it complete (sent for verification). Verifying and closing stay on the full site.
 */
const FieldActionPage = async ({ params }: { params: Promise<{ id: string }> }) => {
  const session = await fieldPage()
  const { id } = await params

  if (!isUuid(id)) notFound()

  const loaded = await loadFieldAction(session, id)

  if (!loaded) notFound()

  const { action } = loaded
  const due = dueDay(action.due_at)
  const overdue = Boolean(due) && due! < session.todayIso && ['open', 'in_progress'].includes(action.status)

  return (
    <div className='flex flex-col gap-5' data-field-action={action.action_number} data-status={action.status}>
      <header className='flex flex-col gap-2'>
        <p className='text-textSecondary text-xs font-semibold uppercase tracking-wide'>{[action.action_number, action.locations?.name].filter(Boolean).join(' · ')}</p>
        <h1 className='text-textPrimary text-2xl font-extrabold'>{action.title}</h1>
        <div className='flex flex-wrap gap-2'>
          <span className='rounded bg-slate-200 px-2 py-0.5 text-xs font-bold text-slate-800' data-testid='field-action-status'>
            {CAPA_STATUS_LABELS[action.status] || action.status}
          </span>
          {due ? <span className={'rounded px-2 py-0.5 text-xs font-bold ' + (overdue ? 'bg-red-600 text-white' : 'bg-slate-200 text-slate-800')}>{overdue ? `Overdue since ${day(action.due_at)}` : `Due ${day(action.due_at)}`}</span> : null}
        </div>
      </header>

      <section className='bg-backgroundPaper border-divider flex flex-col gap-3 rounded-lg border p-4'>
        <div>
          <h2 className='text-textSecondary text-xs font-bold uppercase'>What needs fixing</h2>
          <p className='text-textPrimary whitespace-pre-wrap'>{action.description}</p>
        </div>
        {loaded.inspectionPhotos.length ? (
          <div>
            <h2 className='text-textSecondary mb-1 text-xs font-bold uppercase'>Inspection photos</h2>
            <ItemPhotosView actionId={action.id} prompt={action.title} photos={loaded.inspectionPhotos} />
          </div>
        ) : null}
        {action.immediate_containment ? (
          <div>
            <h2 className='text-textSecondary text-xs font-bold uppercase'>Immediate containment</h2>
            <p className='text-textPrimary whitespace-pre-wrap'>{action.immediate_containment}</p>
          </div>
        ) : null}
        {action.action_plan ? (
          <div>
            <h2 className='text-textSecondary text-xs font-bold uppercase'>Plan</h2>
            <p className='text-textPrimary whitespace-pre-wrap'>{action.action_plan}</p>
          </div>
        ) : null}
      </section>

      <FieldActionControls actionId={action.id} basePath={process.env.BASEPATH || ''} canUploadPhotos={loaded.canUploadPhotos} canComplete={loaded.canComplete} needsPlan={loaded.needsPlan} />

      {loaded.photos.length ? <p className='text-textSecondary text-sm'>{loaded.photos.length} {loaded.photos.length === 1 ? 'photo' : 'photos'} attached.</p> : null}

      <section className='flex flex-col gap-2' data-testid='field-action-updates'>
        <h2 className='text-textPrimary text-lg font-bold'>Updates</h2>
        {loaded.comments.length ? (
          <ul className='bg-backgroundPaper divide-divider border-divider divide-y overflow-hidden rounded-lg border'>
            {loaded.comments.map((row: any) => (
              <li key={row.id} className='px-4 py-3'>
                <p className='text-textPrimary whitespace-pre-wrap'>{row.comment}</p>
                <p className='text-textSecondary text-xs'>{[row.author, when(row.created_at)].filter(Boolean).join(' · ')}</p>
              </li>
            ))}
          </ul>
        ) : (
          <p className='text-textSecondary text-sm'>No updates yet.</p>
        )}
      </section>

      <Link href={`/corrective-actions/${action.id}`} className='text-primary min-h-11 py-2 text-sm font-semibold'>
        Full record on the full site
      </Link>
    </div>
  )
}

export default FieldActionPage
