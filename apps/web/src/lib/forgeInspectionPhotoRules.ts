/**
 * Photos on inspection checklist items: the rules shared by the checklists, the server and the unit tests
 * (docs/INSPECTION_ITEM_PHOTOS.md). No "@/" imports.
 */

/** Photos one checklist item can hold. */
export const INSPECTION_ITEM_PHOTO_MAX = 10
export const INSPECTION_PHOTO_MAX_BYTES = 10 * 1024 * 1024

/** Named types, not image/*: an iPhone then hands over its HEIC photos as JPEG. */
export const INSPECTION_PHOTO_ACCEPT = 'image/jpeg,image/png,image/webp'

/** Inspections whose checklist can still be answered, so photos can be added and removed. */
export const INSPECTION_PHOTO_OPEN_STATUSES = ['draft', 'in_progress', 'returned']

export type InspectionItemPhoto = { id: string; itemId: string; fileName: string }

/**
 * "No" and "Fail" always offer photos; so does any other answer that raises a finding ("Are there any leaks?" Yes).
 */
export const answerOffersPhotos = (item: { finding_on: string[] | null }, value: string | null | undefined) => {
  const answer = (value || '').trim().toLowerCase()

  return answer === 'no' || answer === 'fail' || Boolean(answer && (item.finding_on || []).some(entry => String(entry).trim().toLowerCase() === answer))
}

const LEGACY_LABEL = 'Photo from Forge 1.0: '

/** What the Field app sends with a photo, so a photo kept on a phone names its item (the server stores it as a column). */
export const taggedPhotoDescription = (itemId: string, prompt: string) => `Checklist photo [${itemId}]: ${prompt}`.slice(0, 500)
export const taggedPhotoItemId = (description: string | null | undefined) => /^Checklist photo \[([0-9a-f-]{36})\]/i.exec(description || '')?.[1]?.toLowerCase() || null

export const itemPhotoDescription = (prompt: string) => `Checklist photo: ${prompt}`.slice(0, 500)

/**
 * The item a photo belongs to, or null for one on the inspection as a whole. Photos copied from 1.0 carry their
 * question's text, which settles it when only one item asks that question.
 */
export const photoItemId = (photo: { inspection_item_id?: string | null; description: string | null }, items: { id: string; prompt: string }[]) => {
  const named = photo.inspection_item_id || taggedPhotoItemId(photo.description)

  if (named) return items.some(item => item.id === named) ? named : null
  if (!photo.description?.startsWith(LEGACY_LABEL)) return null

  const asked = items.filter(item => `${LEGACY_LABEL}${item.prompt}`.slice(0, 500) === photo.description)

  return asked.length === 1 ? asked[0].id : null
}

type PhotoRow = { id: string; evidence_type: string; file_name: string; inspection_item_id?: string | null; description: string | null }

/** The photos that belong to checklist items. */
export const itemPhotos = (evidence: PhotoRow[], items: { id: string; prompt: string }[]): InspectionItemPhoto[] =>
  evidence.flatMap(row => {
    const itemId = row.evidence_type === 'photo' ? photoItemId(row, items) : null

    return itemId ? [{ id: row.id, itemId, fileName: row.file_name }] : []
  })

/** Where a signed-in person sees a photo; on a corrective action, by being able to see the action. */
export const inspectionPhotoPath = (photoId: string, correctiveActionId?: string) => `/inspections/photos/${photoId}${correctiveActionId ? `?action=${correctiveActionId}` : ''}`
