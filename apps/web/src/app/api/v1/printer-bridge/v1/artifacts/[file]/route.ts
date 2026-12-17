import { timingSafeEqual } from 'node:crypto'

import { NextResponse } from 'next/server'


import { byteaToBuffer, printingDb } from '@/lib/forgePrinting'

const sameToken = (stored: string | null, given: string) =>
  Boolean(stored) && stored!.length === given.length && timingSafeEqual(Buffer.from(stored!), Buffer.from(given))

/**
 * Port slice 32b: a job's label for the bridge, through the link it got with the job, good for 15 minutes (1.0 handed
 * out a signed S3 link). The bridge sends no headers here, as with 1.0's link; the token in the link is the key.
 */
export const GET = async (request: Request, { params }: { params: Promise<{ file: string }> }) => {
  const { file } = await params
  const match = /^([0-9a-f-]{36})\.png$/i.exec(file)
  const token = new URL(request.url).searchParams.get('token') || ''

  if (!match || !token) return new NextResponse('Not found', { status: 404 })
  const db = printingDb()

  const { data } = await db
    .from('forge_print_job_artifacts')
    .select('job_id, bytes, content_type, download_token, download_expires_at')
    .eq('job_id', match[1])
    .maybeSingle()

  if (!data || !sameToken(data.download_token, token) || !data.download_expires_at || Date.parse(data.download_expires_at) < Date.now())
    return new NextResponse('Not found', { status: 404 })

  const bytes = byteaToBuffer(data.bytes)

  return new NextResponse(new Uint8Array(bytes), {
    headers: { 'Content-Type': data.content_type, 'Content-Length': String(bytes.length), 'Cache-Control': 'no-store' }
  })
}
