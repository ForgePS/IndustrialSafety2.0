import type { ReactNode } from 'react'

import type { Metadata, Viewport } from 'next'

import FieldFrame from '@/components/field/FieldFrame'
import { fieldPage } from '@/lib/forgeField'

export const metadata: Metadata = {
  title: { template: '%s | Forge Field', default: 'Forge Field' },
  robots: { index: false, follow: false },
  appleWebApp: { capable: true, title: 'Forge Field', statusBarStyle: 'black-translucent' }
}

export const viewport: Viewport = { width: 'device-width', initialScale: 1, viewportFit: 'cover', themeColor: '#1e293b' }

/** Field slice F1: signed-out people go to sign in; people without field.access go to the full site. */
const FieldLayout = async ({ children }: { children: ReactNode }) => <FieldFrame session={await fieldPage()}>{children}</FieldFrame>

export default FieldLayout
