import 'server-only'

import { createHash, randomBytes, scrypt, timingSafeEqual } from 'node:crypto'

import { cookies, headers } from 'next/headers'

import { createServiceRoleClient } from '@repo/supabase/server'

import { tenantPermissionOrNull } from '@/lib/forgeLotoServer'
import { requireTenantPermission } from '@/lib/forgeTenantAuth'
import type { ShareState, WalkthroughSettings } from '@/lib/forgeWalkthroughScript'
import { isShareToken, settingsFromRow } from '@/lib/forgeWalkthroughScript'

/**
 * Port slice 33: Executive Walkthrough on the server. Pages and actions check presentation.* first and write through
 * the database's functions (20270150100000_s33_executive_walkthrough.sql), which hold the rules: settings limits, link
 * expiry and revocation, append-only events and the public link's rate limits.
 */

const db = () => createServiceRoleClient() as any

export const WALKTHROUGH_KEYS = { view: 'presentation.view', manage: 'presentation.manage', share: 'presentation.share' } as const

type Access = { effective: { permissionKey: string; allowed: boolean }[] }

const has = (access: Access, key: string) => access.effective.some(item => item.permissionKey === key && item.allowed)

const rights = (context: { activeOrganization: any; user: any; access: Access }) => ({
  organizationId: context.activeOrganization.id as string,
  organizationName: context.activeOrganization.name as string,
  userId: context.user.id as string,
  canManage: has(context.access, WALKTHROUGH_KEYS.manage),
  canShare: has(context.access, WALKTHROUGH_KEYS.share),

  /** Whether the person can open a page that needs this permission (for skipping scenes in the app). */
  granted: context.access.effective.filter(item => item.allowed).map(item => item.permissionKey)
})

/** For the walkthrough pages: the person and what they can do. Redirects without presentation.view. */
export const walkthroughPage = async () => rights(await requireTenantPermission(WALKTHROUGH_KEYS.view))

export type WalkthroughRights = Awaited<ReturnType<typeof walkthroughPage>>

/** For server actions: the person, if they hold the permission, or null. */
export const walkthroughSession = async (key: (typeof WALKTHROUGH_KEYS)[keyof typeof WALKTHROUGH_KEYS]) => {
  const context = await tenantPermissionOrNull(key)

  return context ? rights(context) : null
}

export const loadSettings = async (organizationId: string): Promise<WalkthroughSettings & { updatedAt: string | null }> => {
  const { data } = await db().from('forge_walkthrough_settings').select('*').eq('organization_id', organizationId).maybeSingle()

  return { ...settingsFromRow(data), updatedAt: data?.updated_at ?? null }
}

export const walkthroughDb = db

// ---------------------------------------------------------------------------
// Tokens and PINs
// ---------------------------------------------------------------------------

export const sha256Hex = (value: string) => createHash('sha256').update(value).digest('hex')

/** A new link token: 256 random bits, base64url (43 characters). Only its SHA-256 is stored. */
export const newShareToken = () => randomBytes(32).toString('base64url')

const scryptHex = (pin: string, salt: string) =>
  new Promise<string>((resolve, reject) =>
    scrypt(pin, salt, 64, { N: 16384, r: 8, p: 1 }, (error, key) => (error ? reject(error) : resolve(key.toString('hex'))))
  )

/** A PIN as stored: scrypt$<salt>$<hash>, a fresh 128-bit salt each time. */
export const hashPin = async (pin: string) => {
  const salt = randomBytes(16).toString('hex')

  return `scrypt$${salt}$${await scryptHex(pin, salt)}`
}

export const pinMatches = async (pin: string, stored: string) => {
  const [kind, salt, hash] = stored.split('$')

  if (kind !== 'scrypt' || !salt || !hash) return false
  const candidate = Buffer.from(await scryptHex(pin, salt), 'hex')
  const expected = Buffer.from(hash, 'hex')

  return candidate.length === expected.length && timingSafeEqual(candidate, expected)
}

// ---------------------------------------------------------------------------
// The public link
// ---------------------------------------------------------------------------

/** The visitor's address, hashed with a purpose: rate limit buckets never hold an address. */
const visitorBucket = async (purpose: string) => {
  const list = await headers()
  const address = (list.get('x-forwarded-for') || '').split(',')[0].trim() || list.get('x-real-ip') || 'unknown'

  return sha256Hex(`forge-walkthrough:${purpose}:${address}`)
}

export type OpenShare =
  | { state: Exclude<ShareState, 'ready'> }
  | {
      state: 'ready'
      linkId: string
      organizationId: string
      pinHash: string | null
      allowChapterNavigation: boolean
      expiresAt: string
    }

/**
 * Opens a public link: rate limited per address, then found by the token's hash. `countView` is false for a PIN
 * attempt, which belongs to a visit already counted.
 */
export const openShare = async (token: string, countView = true): Promise<OpenShare> => {
  const bucket = await visitorBucket('open')

  // A malformed token still counts against the address, so guessing costs the same either way.
  const hash = isShareToken(token) ? sha256Hex(token) : '0'.repeat(63) + 'x'
  const { data, error } = await db().rpc('forge_walkthrough_open_share', { p_token_hash: hash, p_bucket_key: bucket, p_count_view: countView })

  if (error || !data) return { state: 'not_found' }
  if (data.state !== 'ready') return { state: data.state }

  return {
    state: 'ready',
    linkId: data.link_id,
    organizationId: data.organization_id,
    pinHash: data.pin_hash ?? null,
    allowChapterNavigation: data.allow_chapter_navigation !== false,
    expiresAt: data.expires_at
  }
}

/** PIN attempts: 5 wrong in 15 minutes per address and link, then 15 minutes' wait. */
export const pinBucket = (linkId: string) => visitorBucket('pin:' + linkId)

export const pinBlocked = async (bucket: string) => {
  const { data } = await db().rpc('forge_walkthrough_rate_blocked', { p_bucket_key: bucket, p_kind: 'pin' })

  return data === true
}

export const countPinFailure = async (bucket: string) => {
  const { data } = await db().rpc('forge_walkthrough_rate_hit', { p_bucket_key: bucket, p_kind: 'pin' })

  return data === true
}

/** The cookie that remembers a correct PIN for one link, for up to 12 hours (never past the link's expiry). */
const unlockCookieName = (linkId: string) => 'forge_wt_' + linkId.replace(/-/g, '').slice(0, 16)

const unlockValue = (pinHash: string) => sha256Hex('forge-walkthrough-unlocked:' + pinHash)

export const isUnlocked = async (linkId: string, pinHash: string | null) => {
  if (!pinHash) return true
  const value = (await cookies()).get(unlockCookieName(linkId))?.value
  const expected = unlockValue(pinHash)

  return !!value && value.length === expected.length && timingSafeEqual(Buffer.from(value), Buffer.from(expected))
}

export const rememberUnlock = async (token: string, linkId: string, pinHash: string, expiresAt: string) => {
  const seconds = Math.max(60, Math.min(12 * 3600, Math.floor((Date.parse(expiresAt) - Date.now()) / 1000)))

  ;(await cookies()).set(unlockCookieName(linkId), unlockValue(pinHash), {
    httpOnly: true,
    sameSite: 'lax',
    secure: process.env.NODE_ENV === 'production',
    path: (process.env.BASEPATH || '') + '/walkthrough/' + token,
    maxAge: seconds
  })
}

/** The company's name for a public link (the only company detail the link shows, with its logo). */
export const companyName = async (organizationId: string) => {
  const { data } = await db().from('organizations').select('name').eq('id', organizationId).maybeSingle()

  return (data?.name as string) || 'Forge Industrial Safety'
}

// ---------------------------------------------------------------------------
// Studio lists
// ---------------------------------------------------------------------------

export type ShareLinkRow = {
  id: string
  label: string
  allow_chapter_navigation: boolean
  pin: boolean
  expires_at: string
  revoked_at: string | null
  view_count: number
  last_viewed_at: string | null
  created_at: string
}

export const listShareLinks = async (organizationId: string): Promise<ShareLinkRow[]> => {
  const { data } = await db()
    .from('forge_walkthrough_share_links')
    .select('id, label, allow_chapter_navigation, pin_hash, expires_at, revoked_at, view_count, last_viewed_at, created_at')
    .eq('organization_id', organizationId)
    .order('created_at', { ascending: false })
    .limit(100)

  return (data || []).map(({ pin_hash, ...row }: any) => ({ ...row, pin: !!pin_hash }))
}

/** Counts for the studio: walkthroughs started and finished, and public views, over the last 90 days. */
export const eventCounts = async (organizationId: string) => {
  const since = new Date(Date.now() - 90 * 86400000).toISOString()

  const count = async (kind: string) => {
    const { count: total } = await db()
      .from('forge_walkthrough_events')
      .select('id', { count: 'exact', head: true })
      .eq('organization_id', organizationId)
      .eq('kind', kind)
      .gte('created_at', since)

    return total || 0
  }

  const [started, completed, opened] = await Promise.all([count('started'), count('completed'), count('share_opened')])

  return { started, completed, opened }
}
