import { appPath } from '@/lib/appPath'

/** Sends one photo for a checklist item to `path`. */
export const sendItemPhoto = async (path: string, fields: Record<string, string>, file: File): Promise<{ id: string; fileName: string } | { error: string }> => {
  const body = new FormData()

  for (const [key, value] of Object.entries(fields)) body.set(key, value)
  body.set('file', file)

  const response = await fetch(appPath(path), { method: 'POST', body }).catch(() => null)
  const result = response ? await response.json().catch(() => ({})) : {}

  return response?.ok && result.id ? result : { error: result.error || 'Unable to upload the photo. Check your connection and try again.' }
}

/** Removes one photo; what went wrong, or null. */
export const removeItemPhoto = async (path: string): Promise<string | null> => {
  const response = await fetch(appPath(path), { method: 'DELETE' }).catch(() => null)

  if (response?.ok) return null

  const result = response ? await response.json().catch(() => ({})) : {}

  return result.error || 'Unable to remove the photo. Check your connection and try again.'
}
