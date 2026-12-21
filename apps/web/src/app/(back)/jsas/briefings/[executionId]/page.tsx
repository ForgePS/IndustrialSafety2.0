import type { Metadata } from 'next'
import Link from 'next/link'
import { notFound } from 'next/navigation'

import { FieldReportCard } from '@/components/jsa/FieldActions'
import { BriefingPanel } from '@/components/jsa/BriefingControls'
import { FieldUseBanner } from '@/components/jsa/JsaBadges'
import { can } from '@/lib/forgeJsaAccess'
import { loadBriefingWorkspace } from '@/lib/forgeJsaBriefings'
import { JSA_PERMIT_TYPES } from '@/lib/forgeJsaManagement'
import { requireJsaPageActor } from '@/lib/forgeJsaPageData'
import { documentBanner } from '@/lib/forgeJsaWorkflowRules'

export const metadata: Metadata = { title: 'Pre-job briefing' }

const BriefingPage = async ({ params }: { params: Promise<{ executionId: string }> }) => {
  const { executionId } = await params
  const actor = await requireJsaPageActor('jsa_jha.view')
  const briefing = await loadBriefingWorkspace(actor, executionId)

  if (!briefing.ok) notFound()
  const e = briefing.execution

  
return (
    <div className='mx-auto flex max-w-3xl flex-col gap-4 pb-16'>
      <div>
        <Link className='text-sm text-primary underline' href='/jsas/briefings'>
          Briefings
        </Link>
        <h1 className='text-xl font-semibold'>
          {e.execution_number} · {briefing.jsa.jsa_number} {briefing.jsa.title}
        </h1>
        <p className='text-sm text-slate-600'>
          Rev {briefing.jsa.revision_label} · {e.status} · {e.work_location || 'location not set'}
          {e.scheduled_at ? ' · ' + new Date(e.scheduled_at).toLocaleString() : ''} ·{' '}
          <Link className='text-primary underline' href={'/jsas/' + briefing.jsa.id + '/field'}>
            Open JSA
          </Link>
        </p>
      </div>
      <FieldUseBanner banner={documentBanner(briefing.jsa)} />
      <BriefingPanel
        briefing={briefing}
        permitLabels={Object.fromEntries(JSA_PERMIT_TYPES.map(p => [p.key, p.label]))}
        canExecute={can(actor, 'jsa_jha.execute')}
        canReview={can(actor, 'jsa_jha.review') || can(actor, 'jsa_jha.briefing_manage')}
        currentUserId={actor.userId}
      />
      <FieldReportCard jsaId={briefing.jsa.id} executionId={e.id} canStopWork={can(actor, 'jsa_jha.stopwork_report')} canReportHazard={can(actor, 'jsa_jha.execute') || can(actor, 'jsa_jha.stopwork_report')} />
    </div>
  )
}

export default BriefingPage
