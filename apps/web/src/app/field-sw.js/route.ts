import { readFile } from 'node:fs/promises'
import { join } from 'node:path'

import { appPath } from '@/lib/appPath'
import { serviceWorkerSource } from '@/lib/fieldOffline/serviceWorker'

export const dynamic = 'force-dynamic'

let build: Promise<string> | null = null

/** The running build's id, so every deployment is a new worker with its own set of files. */
const buildId = () => (build ??= readFile(join(process.cwd(), '.next', 'BUILD_ID'), 'utf8').then(text => text.trim(), () => 'dev'))

/** Field slice F7a: the service worker. Served beside /field, so its widest scope is this app's own base path. */
export async function GET() {
  return new Response(serviceWorkerSource({ base: appPath(''), build: await buildId() }), {
    headers: { 'Content-Type': 'text/javascript; charset=utf-8', 'Cache-Control': 'no-cache, max-age=0' }
  })
}
