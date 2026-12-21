import type { Metadata } from 'next'
import { redirect } from 'next/navigation'

import AppWalkthroughPlayer from '@/components/walkthrough/AppWalkthroughPlayer'
import { companyLogoPathFor } from '@/lib/forgeCompanyLogo'
import { loadSettings, walkthroughPage } from '@/lib/forgeWalkthrough'
import {
  playedScenes,
  sceneHoldMs,
  VOICE_PROFILES,
  WALKTHROUGH_CLOSING_TAGLINE,
  WALKTHROUGH_TAGLINE,
  WALKTHROUGH_TITLE
} from '@/lib/forgeWalkthroughScript'

export const metadata: Metadata = { title: 'Executive Walkthrough' }

/** Port slice 33: the walkthrough playing over the app, each scene on its real page. */
const PlayPage = async () => {
  const who = await walkthroughPage()
  const settings = await loadSettings(who.organizationId)

  if (!settings.enabled) redirect('/presentation')
  const logoPath = await companyLogoPathFor(who.organizationId)

  // Plain URLs (frames, images) don't get the base path the way <Link> does. The player adds it to exitHref.
  const base = process.env.BASEPATH || ''

  const scenes = playedScenes(settings, key => who.granted.includes(key)).map(item => ({
    id: item.id,
    name: item.name,
    route: base + item.route,
    narration: item.narration,
    holdMs: sceneHoldMs(item, settings.narrationSpeed),
    ...(item.card ? { card: item.card } : {})
  }))

  return (
    <AppWalkthroughPlayer
      mode='app'
      scenes={scenes}
      title={WALKTHROUGH_TITLE}
      tagline={WALKTHROUGH_TAGLINE}
      closingTagline={WALKTHROUGH_CLOSING_TAGLINE}
      closingText={settings.closingText}
      companyName={who.organizationName}
      logoSrc={logoPath ? base + '/company/logo?v=' + encodeURIComponent(logoPath.split('/').pop() || '') : null}
      captionsDefault={settings.captionsDefault}
      speed={settings.narrationSpeed}
      voiceGender={VOICE_PROFILES.find(voice => voice.id === settings.voiceProfile)?.gender || 'male'}
      allowChapters
      exitHref='/presentation'
    />
  )
}

export default PlayPage
