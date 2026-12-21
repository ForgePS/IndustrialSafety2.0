import type { Metadata } from 'next'
import Link from 'next/link'
import { redirect } from 'next/navigation'

import ShareLinksPanel from '@/components/walkthrough/ShareLinksPanel'
import WalkthroughSettingsForm from '@/components/walkthrough/WalkthroughSettingsForm'
import { eventCounts, listShareLinks, loadSettings, walkthroughPage } from '@/lib/forgeWalkthrough'
import { formatRuntime, playedScenes, runtimeMs, runtimeStatus, WALKTHROUGH_SCENES } from '@/lib/forgeWalkthroughScript'

export const metadata: Metadata = { title: 'Walkthrough Studio' }

const STATUS_CLASSES: Record<string, string> = {
  green: 'bg-emerald-100 text-emerald-900',
  yellow: 'bg-yellow-100 text-yellow-900',
  orange: 'bg-orange-100 text-orange-900',
  red: 'bg-red-100 text-red-900'
}

/**
 * Port slice 33: the walkthrough studio (1.0 /admin/walkthrough-studio and /settings/presentation). Settings and
 * narration need presentation.manage; share links need presentation.share.
 */
const StudioPage = async () => {
  const who = await walkthroughPage()

  if (!who.canManage && !who.canShare) redirect('/presentation')

  const [settings, links, counts] = await Promise.all([
    loadSettings(who.organizationId),
    who.canShare ? listShareLinks(who.organizationId) : Promise.resolve([]),
    who.canManage ? eventCounts(who.organizationId) : Promise.resolve(null)
  ])

  const total = runtimeMs(playedScenes(settings), settings.narrationSpeed)
  const status = runtimeStatus(total)

  return (
    <div className='flex flex-col gap-8' data-walkthrough-studio>
      <div>
        <Link href='/presentation' className='text-primary text-sm hover:underline'>
          ← Executive Walkthrough
        </Link>
        <h1 className='text-textPrimary mt-1 text-3xl font-bold'>Walkthrough studio</h1>
        <p className='text-textSecondary mt-2 max-w-3xl'>
          Set how the walkthrough plays for the company, change what each scene says, and share it with people outside the company.
        </p>
      </div>

      <section className='flex flex-wrap gap-3'>
        <div className='rounded-md border px-4 py-3'>
          <div className='text-textSecondary text-xs uppercase'>Full runtime</div>
          <div className='flex items-center gap-2 text-xl font-semibold'>
            {formatRuntime(total)}
            <span className={'rounded px-2 py-0.5 text-xs font-medium ' + STATUS_CLASSES[status]} data-walkthrough-runtime-status={status}>
              {status === 'green' ? 'On target' : status === 'red' ? 'Over 9:45' : 'Running long'}
            </span>
          </div>
        </div>
        {counts ? (
          <>
            <div className='rounded-md border px-4 py-3' data-walkthrough-count='started'>
              <div className='text-textSecondary text-xs uppercase'>Started (90 days)</div>
              <div className='text-xl font-semibold'>{counts.started}</div>
            </div>
            <div className='rounded-md border px-4 py-3' data-walkthrough-count='completed'>
              <div className='text-textSecondary text-xs uppercase'>Watched to the end</div>
              <div className='text-xl font-semibold'>{counts.completed}</div>
            </div>
            <div className='rounded-md border px-4 py-3' data-walkthrough-count='opened'>
              <div className='text-textSecondary text-xs uppercase'>Share link views</div>
              <div className='text-xl font-semibold'>{counts.opened}</div>
            </div>
          </>
        ) : null}
      </section>

      {who.canManage ? (
        <WalkthroughSettingsForm
          settings={settings}
          scenes={WALKTHROUGH_SCENES.map(item => ({ id: item.id, name: item.name, route: item.route, narration: item.narration, durationMs: item.durationMs, card: item.card || null }))}
        />
      ) : null}

      {who.canShare ? <ShareLinksPanel links={links} /> : null}
    </div>
  )
}

export default StudioPage
