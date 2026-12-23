'use server'

import { getEffectiveLookup } from '@/lib/forgeLookups'
import { requireTenantPermission } from '@/lib/forgeTenantAuth'
import { getTrainingCompletionPage } from '@/lib/forgeTraining'

/** The next page of the Training page's completions, or the first page of a new search. */
export const loadTrainingCompletions = async (input: { q: string; offset: number }) => {
  const context = await requireTenantPermission('training.view')
  const organizationId = context.activeOrganization.id
  const q = typeof input?.q === 'string' ? input.q : ''
  const offset = Number.isSafeInteger(input?.offset) && input.offset > 0 ? Math.min(input.offset, 1_000_000) : 0

  try {
    const results = await getEffectiveLookup({ organizationId, lookupKey: 'training.result' })

    return await getTrainingCompletionPage({
      organizationId,
      userId: context.user.id,
      permission: context.permission,
      resultLabels: Object.fromEntries(results.options.map(option => [option.key, option.label])),
      q,
      offset
    })
  } catch (error) {
    console.error('[training] completions page failed', error)

    return { error: 'Unable to load completions. Try again.' }
  }
}
