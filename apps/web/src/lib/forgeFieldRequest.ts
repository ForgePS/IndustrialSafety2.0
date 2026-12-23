import { NextResponse } from 'next/server'

import { fieldSession, type FieldSession } from '@/lib/forgeField'

/**
 * Field slice F7a: what every request from the offline queue must pass. A queued item names the person and company it
 * was written for. If someone else is signed in now, or another company is active, it is not sent for them: the phone
 * keeps it until they are back (`other_person`), which is different from the server refusing it.
 */

export const answer = (body: unknown, status = 200) => NextResponse.json(body, { status, headers: { 'Cache-Control': 'private, no-store' } })

export const sameOrigin = (request: Request) => {
  const origin = request.headers.get('origin')
  const host = request.headers.get('x-forwarded-host') || request.headers.get('host')

  try {
    return Boolean(origin && host && new URL(origin).host === host)
  } catch {
    return false
  }
}

export const queueSender = async (organizationId: unknown, userId: unknown): Promise<{ session: FieldSession } | { response: NextResponse }> => {
  const session = await fieldSession()

  if (!session) return { response: answer({ code: 'signed_out' }, 401) }
  if (session.organizationId !== organizationId || session.userId !== userId) return { response: answer({ code: 'other_person' }, 409) }
  if (!session.allowed) return { response: answer({ status: 'rejected', error: 'You no longer have access to the Field app.' }) }

  return { session }
}
