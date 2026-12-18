'use client'

import type { ComponentProps } from 'react'

import { recordWalkthroughEvent } from '@/app/(back)/presentation/actions'

import WalkthroughPlayer from './WalkthroughPlayer'

/** Port slice 33: the player in the app, recording walkthroughs started and finished for the studio's counts. */
const AppWalkthroughPlayer = (props: Omit<ComponentProps<typeof WalkthroughPlayer>, 'onEvent'>) => (
  <WalkthroughPlayer {...props} onEvent={(kind, count) => void recordWalkthroughEvent(kind, count)} />
)

export default AppWalkthroughPlayer
