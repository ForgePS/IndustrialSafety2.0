import { createServiceRoleClient } from '@repo/supabase/server'

import { fieldSession } from '@/lib/forgeField'
import { answer, queueSender, sameOrigin } from '@/lib/forgeFieldRequest'
import { cleanSubscription, pushEndpoint } from '@/lib/forgePushRules'
import { readBodyCapped } from '@/lib/forgeUploadBody'
import { pushKeys } from '@/lib/forgeWebPush'

export const dynamic = 'force-dynamic'

const db = () => createServiceRoleClient() as any
const FAILED = { error: 'That did not work. Try again.' }

/**
 * Field slice F8b: one phone's push notifications, for the person signed in and the company they have open.
 *
 * - status: whether they are on here, and whether the phone is still someone else's
 * - on:     turns them on, or renews them (`replaces`: this phone's earlier endpoint)
 * - off:    turns them off for this company; `left` says whether the phone still has them for another
 * - forget: signing out: off for this person, in every company
 */
export async function POST(request: Request) {
  if (!sameOrigin(request)) return answer({ error: 'Invalid request origin.' }, 403)

  const raw = await readBodyCapped(request, 8_000)
  let input: any = null

  try {
    input = raw && JSON.parse(new TextDecoder().decode(raw))
  } catch {}

  const endpoint = input?.endpoint

  if (!input || typeof input !== 'object' || !pushEndpoint(endpoint)) return answer({ error: 'This browser’s push service isn’t supported.' }, 400)

  if (input.action === 'forget') {
    const session = await fieldSession()

    if (!session) return answer({ code: 'signed_out' }, 401)
    const { error } = await db().from('forge_push_subscriptions').delete().eq('endpoint', endpoint).eq('user_id', session.userId)

    return error ? answer(FAILED, 500) : answer({ ok: true })
  }

  const sender = await queueSender(input.organizationId, input.userId)

  if ('response' in sender) return sender.response
  const { organizationId, userId } = sender.session
  const keys = pushKeys()

  if (input.action === 'on') {
    const phone = cleanSubscription(input)

    if (!keys) return answer({ error: 'Notifications aren’t set up on this server yet.' }, 409)
    if (!phone || (input.replaces && !pushEndpoint(input.replaces))) return answer({ error: 'This browser’s push service isn’t supported.' }, 400)

    const { error } = await db().rpc('forge_push_subscribe', {
      p_organization_id: organizationId,
      p_user_id: userId,
      p_endpoint: phone.endpoint,
      p_p256dh: phone.p256dh,
      p_auth: phone.auth,
      p_server_key: keys.publicKey,
      p_replaces: input.replaces || null
    })

    if (error) console.error('[push] turning a phone on', error.message)

    return error ? answer(FAILED, 500) : answer({ ok: true })
  }

  if (input.action === 'off') {
    const { error } = await db().from('forge_push_subscriptions').delete().eq('endpoint', endpoint).eq('user_id', userId).eq('organization_id', organizationId)

    if (error) return answer(FAILED, 500)
  } else if (input.action !== 'status') return answer({ error: 'Unknown request.' }, 400)

  const { data, error } = await db().from('forge_push_subscriptions').select('organization_id, user_id').eq('endpoint', endpoint)

  if (error) return answer(FAILED, 500)
  const mine = (data as any[]).filter(row => row.user_id === userId)

  return answer({
    publicKey: keys?.publicKey || null,
    on: mine.some(row => row.organization_id === organizationId),
    left: mine.length > 0,
    others: data.length > mine.length
  })
}
