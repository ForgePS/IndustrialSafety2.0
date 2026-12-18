import type { Metadata } from 'next'
import Link from 'next/link'
import { Button } from '@repo/ui/components/ui/button'

import { companyLogoPathFor } from '@/lib/forgeCompanyLogo'
import { loadSettings, walkthroughPage } from '@/lib/forgeWalkthrough'
import {
  formatRuntime,
  playedScenes,
  runtimeMs,
  WALKTHROUGH_DESCRIPTION,
  WALKTHROUGH_TAGLINE,
  WALKTHROUGH_TITLE
} from '@/lib/forgeWalkthroughScript'

export const metadata: Metadata = { title: 'Executive Walkthrough' }

/** Port slice 33: the Executive Walkthrough's start page (1.0 /presentation/executive-walkthrough). */
const PresentationPage = async () => {
  const who = await walkthroughPage()
  const [settings, logoPath] = await Promise.all([loadSettings(who.organizationId), companyLogoPathFor(who.organizationId)])
  const scenes = playedScenes(settings, key => who.granted.includes(key))
  const total = runtimeMs(scenes, settings.narrationSpeed)

  return (
    <div className='flex flex-col gap-6' data-walkthrough-launch>
      <div className='flex flex-wrap items-start justify-between gap-3'>
        <div>
          <h1 className='text-textPrimary text-3xl font-bold'>Executive Walkthrough</h1>
          <p className='text-textSecondary mt-2 max-w-3xl'>{WALKTHROUGH_DESCRIPTION}</p>
        </div>
        <div className='flex gap-2'>
          {who.canManage || who.canShare ? (
            <Button variant='outline' asChild>
              <Link href='/presentation/studio' data-walkthrough-studio-link>
                Walkthrough studio
              </Link>
            </Button>
          ) : null}
          {settings.enabled ? (
            <Button asChild>
              <Link href='/presentation/play' data-walkthrough-play-link>
                Start walkthrough
              </Link>
            </Button>
          ) : null}
        </div>
      </div>

      {!settings.enabled ? (
        <p className='rounded-md border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900' data-walkthrough-off>
          The walkthrough is turned off for the company.{who.canManage ? ' Turn it on in the walkthrough studio.' : ''}
        </p>
      ) : null}

      <section className='flex flex-col gap-4 rounded-lg border p-5 md:flex-row md:items-center'>
        {logoPath ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={(process.env.BASEPATH || '') + '/company/logo?v=' + encodeURIComponent(logoPath.split('/').pop() || '')} alt={who.organizationName + ' logo'} className='max-h-20 max-w-[200px] object-contain' data-walkthrough-logo />
        ) : null}
        <div className='flex-1'>
          <h2 className='text-xl font-semibold'>{WALKTHROUGH_TITLE}</h2>
          <p className='text-textSecondary'>{WALKTHROUGH_TAGLINE}</p>
          <p className='text-textSecondary mt-1 text-sm' data-walkthrough-runtime>
            {scenes.length} scenes · about {formatRuntime(total)}
          </p>
        </div>
      </section>

      <section className='flex flex-col gap-2'>
        <h2 className='text-lg font-semibold'>Chapters</h2>
        <ol className='grid gap-2 sm:grid-cols-2 lg:grid-cols-3' data-walkthrough-scenes>
          {scenes.map(item => (
            <li key={item.id} className='rounded-md border p-3' data-walkthrough-scene={item.id}>
              <div className='font-medium'>
                {item.index + 1}. {item.name}
              </div>
              <p className='text-textSecondary line-clamp-3 text-sm'>{item.narration}</p>
            </li>
          ))}
        </ol>
        <p className='text-textSecondary text-xs'>Modules you can&apos;t open are left out of your walkthrough.</p>
      </section>
    </div>
  )
}

export default PresentationPage
