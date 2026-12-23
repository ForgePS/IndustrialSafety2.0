import { doneAtOf, isId, isQueueKind } from '@/lib/fieldOffline/rules'
import { answer, queueSender, sameOrigin } from '@/lib/forgeFieldRequest'
import { sendQueued } from '@/lib/forgeFieldSync'
import { readBodyCapped } from '@/lib/forgeUploadBody'

export const dynamic = 'force-dynamic'

/** Signatures are the largest part of an item. */
const MAX_BYTES = 3_000_000

/**
 * Field slice F7a: one item from a phone's offline queue. A route rather than a server action, because an item can
 * outlive the deployment it was written on, and server action ids change with each one. An item is answered done,
 * busy or rejected; any other response means "not answered", and the phone sends it again.
 */
export async function POST(request: Request) {
  if (!sameOrigin(request)) return answer({ error: 'Invalid request origin.' }, 403)

  const raw = await readBodyCapped(request, MAX_BYTES)

  if (!raw) return answer({ status: 'rejected', error: 'This is too large to send.' })

  let item: any

  try {
    item = JSON.parse(new TextDecoder().decode(raw))
  } catch {
    // A body cut off on the way is not the item's fault.
    return answer({ error: 'Unreadable request.' }, 400)
  }

  const sender = await queueSender(item?.organizationId, item?.userId)

  if ('response' in sender) return sender.response
  if (item.v !== 1 || !isId(item.id) || !isQueueKind(item.kind) || item.kind === 'photo' || !item.payload || typeof item.payload !== 'object') return answer({ status: 'rejected', error: 'This could not be read by the server.' })

  const writtenAt = Number(item.createdAt)

  return answer(
    await sendQueued(sender.session, {
      id: item.id,
      kind: item.kind,
      payload: item.payload,
      writtenAt: Number.isFinite(writtenAt) && writtenAt > 0 && writtenAt <= Date.now() ? writtenAt : null,
      doneAt: doneAtOf(item, Date.now())
    })
  )
}
