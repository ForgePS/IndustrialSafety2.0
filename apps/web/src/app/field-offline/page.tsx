import type { Metadata, Viewport } from 'next'

import OfflineApp from '@/components/field/offline/OfflineApp'

export const metadata: Metadata = { title: 'Forge Field', robots: { index: false, follow: false }, appleWebApp: { capable: true, title: 'Forge Field', statusBarStyle: 'black-translucent' } }

export const viewport: Viewport = { width: 'device-width', initialScale: 1, viewportFit: 'cover', themeColor: '#1e293b' }

/**
 * Field slice F7a: the page the service worker keeps and shows for a Field address it can't reach. The same for
 * everyone: it reads nothing on the server, and in the browser only the store of the person last confirmed here.
 */
const FieldOfflinePage = () => <OfflineApp />

export default FieldOfflinePage
