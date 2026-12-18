'use server'

import { cookies } from 'next/headers'

import { fieldSession } from '@/lib/forgeField'
import { FIELD_LOCATION_COOKIE } from '@/lib/forgeFieldRules'

/** Field slice F1: the location the Field app shows work for. Empty = all of the person's locations. */
export const setFieldLocation = async (locationId: string) => {
  const session = await fieldSession()

  if (!session?.allowed) return { ok: false as const, error: 'You must be signed in to the Field app.' }

  const cookieStore = await cookies()

  if (!locationId) {
    cookieStore.delete(FIELD_LOCATION_COOKIE)

    return { ok: true as const }
  }

  if (!session.locations.some(location => location.id === locationId)) return { ok: false as const, error: 'That location is not one you can pick.' }

  cookieStore.set(FIELD_LOCATION_COOKIE, locationId, { httpOnly: true, sameSite: 'lax', secure: process.env.NODE_ENV === 'production', path: '/', maxAge: 60 * 60 * 24 * 365 })

  return { ok: true as const }
}
