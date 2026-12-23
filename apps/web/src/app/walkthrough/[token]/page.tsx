import type { Metadata } from 'next'

import WalkthroughPlayer from '@/components/walkthrough/WalkthroughPlayer'
import { loadCompanyLogo } from '@/lib/forgeCompanyLogo'
import { companyLogoDataUrl } from '@/lib/forgeCompanyLogoRules'
import { companyName, isUnlocked, loadSettings, openShare } from '@/lib/forgeWalkthrough'
import {
  playedScenes,
  sceneHoldMs,
  shareMessage,
  VOICE_PROFILES,
  WALKTHROUGH_CLOSING_TAGLINE,
  WALKTHROUGH_TAGLINE,
  WALKTHROUGH_TITLE
} from '@/lib/forgeWalkthroughScript'

import PinForm from './PinForm'

export const metadata: Metadata = {
  title: 'Forge Industrial Safety Walkthrough',
  robots: { index: false, follow: false },
  referrer: 'no-referrer'
}
export const dynamic = 'force-dynamic'

const Shell = ({ children }: { children: React.ReactNode }) => (
  <main className='bg-background mx-auto flex min-h-screen w-full max-w-xl flex-col justify-center gap-6 px-4 py-10'>
    <div>
      <div className='text-primary text-sm font-semibold uppercase tracking-wide'>Forge Industrial Safety</div>
      <h1 className='text-textPrimary mt-1 text-3xl font-bold'>Platform walkthrough</h1>
    </div>
    {children}
  </main>
)

/**
 * Port slice 33: a public Executive Walkthrough link (1.0 /w/[token]). Outside (back): the token is the authority. It
 * shows the company's presentation (script, company name and logo) and nothing else of the company's. Opening is rate
 * limited per address; a link with a PIN shows nothing of the company until the PIN is entered.
 */
const SharedWalkthroughPage = async ({ params }: { params: Promise<{ token: string }> }) => {
  const { token } = await params
  const share = await openShare(token)

  if (share.state !== 'ready')
    return (
      <Shell>
        <p className='text-textSecondary' role='alert' data-walkthrough-unavailable={share.state}>
          {shareMessage(share.state)}
        </p>
      </Shell>
    )

  if (!(await isUnlocked(share.linkId, share.pinHash)))
    return (
      <Shell>
        <PinForm token={token} />
      </Shell>
    )

  const [settings, name, logo] = await Promise.all([loadSettings(share.organizationId), companyName(share.organizationId), loadCompanyLogo(share.organizationId)])

  const scenes = playedScenes(settings).map(item => ({
    id: item.id,
    name: item.name,
    route: '',
    narration: item.narration,
    holdMs: sceneHoldMs(item, settings.narrationSpeed),
    ...(item.card ? { card: item.card } : {})
  }))

  return (
    <WalkthroughPlayer
      mode='public'
      scenes={scenes}
      title={WALKTHROUGH_TITLE}
      tagline={WALKTHROUGH_TAGLINE}
      closingTagline={WALKTHROUGH_CLOSING_TAGLINE}
      closingText={settings.closingText}
      companyName={name}
      logoSrc={logo ? companyLogoDataUrl(logo) : null}
      captionsDefault={settings.captionsDefault}
      speed={settings.narrationSpeed}
      voiceGender={VOICE_PROFILES.find(voice => voice.id === settings.voiceProfile)?.gender || 'male'}
      allowChapters={share.allowChapterNavigation}
    />
  )
}

export default SharedWalkthroughPage
