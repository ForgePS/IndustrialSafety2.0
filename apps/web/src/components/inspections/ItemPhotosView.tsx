'use client'

import ItemPhotos, { type ShownPhoto } from '@/components/inspections/ItemPhotos'
import { inspectionPhotoPath } from '@/lib/forgeInspectionPhotoRules'

/** An item's photos to look at, from a server page. With `actionId`, on the corrective action opened from the item. */
const ItemPhotosView = ({ prompt, photos, actionId }: { prompt: string; photos: ShownPhoto[]; actionId?: string }) => <ItemPhotos prompt={prompt} photos={photos} path={id => inspectionPhotoPath(id, actionId)} />

export default ItemPhotosView
