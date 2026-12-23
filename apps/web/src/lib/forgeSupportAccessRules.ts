/**
 * Forge Support access: the rules that need no database, shared by the middleware, the server code and the tests.
 *
 * A support session is read-only twice over:
 *  - its effective access holds only non-sensitive "view" permissions (supportReadOnlyAccess), so pages and actions
 *    that check permissions treat staff as a viewer;
 *  - the middleware refuses every write request while the session cookie is set (isSupportWriteBlocked), so code that
 *    writes without checking a permission still can't change anything.
 */

/** httpOnly cookie holding the open session's id. Set and cleared only by /api/forge-support/session/*. */
export const SUPPORT_SESSION_COOKIE = 'forge-support-session'

/** The only paths a request in a support session may write to. */
export const SUPPORT_API_PREFIX = '/api/forge-support/'

/** Forge platform roles that may ask for and use support access (same list as forge_support_access_is_staff). */
export const SUPPORT_STAFF_ROLES = ['forge_owner', 'forge_creator', 'forge_support'] as const

export const SUPPORT_LIMITS = { maxGrantHours: 168, defaultGrantHours: 24, sessionHours: 2, reason: 500, ticket: 64, page: 200 } as const

export const GRANT_HOUR_CHOICES: [number, string][] = [
  [4, '4 hours'],
  [24, '24 hours'],
  [72, '3 days'],
  [168, '7 days']
]

const READ_METHODS = new Set(['GET', 'HEAD', 'OPTIONS'])

export const isSupportStaffRole = (role?: string | null) => Boolean(role && (SUPPORT_STAFF_ROLES as readonly string[]).includes(role))

/** Whether a request must be refused because it would write while a support session is open. */
export const isSupportWriteBlocked = ({
  method,
  pathname,
  hasSessionCookie
}: {
  method: string
  pathname: string
  hasSessionCookie: boolean
}) => {
  if (!hasSessionCookie) return false
  if (READ_METHODS.has(method.toUpperCase())) return false

  return !pathname.startsWith(SUPPORT_API_PREFIX)
}

type PermissionLike = { permissionKey: string; action?: string | null; isSensitive?: boolean | null; allowed: boolean }

/** A permission a support session may keep: viewing, and never sensitive data (medical, personnel-restricted). */
export const isSupportReadOnlyPermission = (permission: Omit<PermissionLike, 'allowed'>) => {
  if (permission.isSensitive) return false
  const action = permission.action || permission.permissionKey.split('.').pop() || ''

  return action === 'view'
}

/** The access a support session runs with: everything else is switched off, with the reason recorded. */
export const supportReadOnlyAccess = <T extends PermissionLike>(effective: T[]): T[] =>
  effective.map(permission =>
    permission.allowed && !isSupportReadOnlyPermission(permission)
      ? ({ ...permission, allowed: false, scope: null, source: 'support_read_only' } as T)
      : permission
  )

export const clampGrantHours = (value: unknown, fallback: number = SUPPORT_LIMITS.defaultGrantHours) => {
  const hours = Math.round(Number(value))

  if (!Number.isFinite(hours) || hours <= 0) return fallback

  return Math.min(Math.max(hours, 1), SUPPORT_LIMITS.maxGrantHours)
}

export const isLive = (row: { ended_at?: string | null; expires_at?: string | null } | null | undefined, now = Date.now()) =>
  Boolean(row && !row.ended_at && row.expires_at && Date.parse(row.expires_at) > now)

/** "1h 05m" / "12m" until the given time. */
export const timeLeft = (iso: string | null | undefined, now = Date.now()) => {
  const ms = Math.max(0, (iso ? Date.parse(iso) : now) - now)
  const minutes = Math.floor(ms / 60000)
  const hours = Math.floor(minutes / 60)

  return hours ? `${hours}h ${String(minutes % 60).padStart(2, '0')}m` : `${minutes}m`
}

/** Page names for the audit trail: the path, without ids or query strings that could carry personal data. */
export const supportPageLabel = (pathname: string) =>
  pathname
    .split('?')[0]
    .split('/')
    .filter(Boolean)
    .map(segment => (/^[0-9a-f-]{16,}$/i.test(segment) || /^\d+$/.test(segment) ? ':id' : segment))
    .join('/')
    .slice(0, SUPPORT_LIMITS.page) || 'dashboard'
