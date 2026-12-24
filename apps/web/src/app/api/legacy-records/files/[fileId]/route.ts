import { NextResponse } from 'next/server'

import { legacyFileUrl } from '@/lib/forgeLegacyFiles'
import { currentUser } from '@/lib/platform/identity'

/** Port slice 47: a file on a record copied from 1.0, for someone who may see the record and its files. */
export async function GET(_request: Request, { params }: { params: Promise<{ fileId: string }> }) {
  if (!(await currentUser())) return NextResponse.json({ error: 'Sign in required.' }, { status: 401 })
  const url = await legacyFileUrl((await params).fileId)

  return url ? NextResponse.redirect(url) : NextResponse.json({ error: 'Not found.' }, { status: 404 })
}
