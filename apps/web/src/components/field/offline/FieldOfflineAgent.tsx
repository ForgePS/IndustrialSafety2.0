'use client'

import { useEffect } from 'react'

import FieldSyncBanner from '@/components/field/offline/FieldSyncBanner'
import { refreshIfOld, startPerson } from '@/lib/fieldOffline/client'
import { keepPush } from '@/lib/fieldOffline/push'

/**
 * Field slice F7a: on every live Field screen. Being here means the server has just confirmed who this is, so the
 * offline pages open for them, and their saved copies are brought up to date. Notifications someone else left on here
 * are turned off (slice F8b).
 */
const FieldOfflineAgent = (person: { organizationId: string; userId: string; organizationName: string; personName: string; locationId: string | null }) => {
  const { organizationId, userId, organizationName, personName, locationId } = person

  useEffect(() => {
    void startPerson({ organizationId, userId, organizationName, personName })
      .then(() => refreshIfOld({ organizationId, userId, locationId }))
      .catch(error => console.error('[field] this phone cannot keep copies for offline use', error))
      .then(() => keepPush({ organizationId, userId }))
      .catch(error => console.error('[field] notifications could not be checked', error))
  }, [organizationId, userId, organizationName, personName, locationId])

  return <FieldSyncBanner organizationId={organizationId} userId={userId} />
}

export default FieldOfflineAgent
