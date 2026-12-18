'use server'

import { countPinFailure, openShare, pinBlocked, pinBucket, pinMatches, rememberUnlock } from '@/lib/forgeWalkthrough'
import { pinProblem, shareMessage } from '@/lib/forgeWalkthroughScript'

/**
 * Port slice 33: the PIN on a public walkthrough link. 1.0 compared an unsalted SHA-256 with no limit; here the PIN is
 * checked against its salted scrypt hash, and 5 wrong PINs in 15 minutes from one address block that address for the
 * link for 15 minutes. A correct PIN sets a cookie for this link only.
 */
export const unlockShare = async (token: unknown, pin: unknown): Promise<{ error?: string; ok?: boolean }> => {
  if (typeof token !== 'string') return { error: shareMessage('not_found') }
  const share = await openShare(token, false)

  if (share.state !== 'ready') return { error: shareMessage(share.state) }
  if (!share.pinHash) return { ok: true }
  const bucket = await pinBucket(share.linkId)
  const blocked = 'Too many wrong PINs. Wait 15 minutes and try again.'

  if (await pinBlocked(bucket)) return { error: blocked }
  const value = typeof pin === 'string' ? pin.trim() : ''

  if (pinProblem(value) || !(await pinMatches(value, share.pinHash))) {
    const allowed = await countPinFailure(bucket)

    return { error: allowed ? 'That PIN is not right.' : blocked }
  }

  await rememberUnlock(token, share.linkId, share.pinHash, share.expiresAt)

  return { ok: true }
}
