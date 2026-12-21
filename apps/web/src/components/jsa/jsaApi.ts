'use client'

import { appPath } from '@/lib/appPath'

/** Same-origin JSON calls to the JSA API. The server derives the organization from the session. */
export const callJsaApi = async <T = any>(path: string, method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE' = 'POST', body?: unknown) => {
  try {
    const response = await fetch(appPath(path), {
      method,
      headers: body === undefined ? undefined : { 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
      credentials: 'same-origin'
    })

    const data = (await response.json().catch(() => ({}))) as T & { error?: string }

    if (!response.ok) return { ok: false as const, error: data?.error || 'Request failed (' + response.status + ').', data }
    
return { ok: true as const, data }
  } catch {
    return { ok: false as const, error: 'Network error. Check your connection and try again.', data: null }
  }
}
