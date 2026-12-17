import type { MetadataRoute } from 'next'

/**
 * Field slice F1: the web app manifest, so the Field app can be added to a phone's home screen and opens at /field.
 * Paths carry the base path (/v2 inside 1.0's AWS); Next does not add it to the manifest's contents.
 */
const manifest = (): MetadataRoute.Manifest => {
  const base = process.env.BASEPATH || ''

  return {
    id: `${base}/field`,
    name: 'Forge Field',
    short_name: 'Forge Field',
    description: 'Forge Industrial Safety for the floor: your work, scan, and report.',
    start_url: `${base}/field`,
    scope: `${base}/`,
    display: 'standalone',
    orientation: 'portrait',
    background_color: '#ffffff',
    theme_color: '#1e293b',
    icons: [
      { src: `${base}/android-chrome-192x192.png`, sizes: '192x192', type: 'image/png' },
      { src: `${base}/android-chrome-512x512.png`, sizes: '512x512', type: 'image/png' },
      { src: `${base}/apple-touch-icon.png`, sizes: '180x180', type: 'image/png' }
    ]
  }
}

export default manifest
