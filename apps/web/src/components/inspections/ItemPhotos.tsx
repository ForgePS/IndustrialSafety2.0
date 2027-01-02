'use client'

import { useState, type ReactNode } from 'react'

import { TbCamera, TbPhotoPlus, TbX } from 'react-icons/tb'

import { appPath } from '@/lib/appPath'
import { INSPECTION_ITEM_PHOTO_MAX, INSPECTION_PHOTO_ACCEPT } from '@/lib/forgeInspectionPhotoRules'

export type ShownPhoto = { id: string; fileName: string; mine?: boolean }

const buttonClass =
  'border-divider text-textPrimary bg-backgroundPaper focus-within:ring-primary inline-flex min-h-11 cursor-pointer items-center gap-2 rounded-lg border px-3 text-sm font-semibold focus-within:ring-2 has-[:disabled]:cursor-not-allowed has-[:disabled]:opacity-60'

/**
 * A checklist item's photos (docs/INSPECTION_ITEM_PHOTOS.md): thumbnails, and while the item can take them, "Take
 * photo" (the camera on a phone; a computer opens its file chooser) and "Upload" (several at once). `add` and `remove`
 * answer with what went wrong, or null.
 */
const ItemPhotos = ({
  prompt,
  photos,
  path,
  add,
  remove,
  show
}: {
  prompt: string
  photos: ShownPhoto[]

  /** The address a photo is shown from, or null while it can't be opened (still on the phone). */
  path: (id: string) => string | null
  add?: (file: File) => Promise<string | null>
  remove?: (id: string) => Promise<string | null>

  /** Draws a thumbnail itself (the Field app shows photos that are still on the phone). */
  show?: (photo: { id: string; alt: string; className: string }) => ReactNode
}) => {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const room = INSPECTION_ITEM_PHOTO_MAX - photos.length

  const choose = async (files: File[]) => {
    if (!add || !files.length) return

    setBusy(true)
    setError(files.length > room ? `At most ${INSPECTION_ITEM_PHOTO_MAX} photos per question.` : null)

    for (const file of files.slice(0, room)) {
      const problem = await add(file)

      if (problem) {
        setError(problem)
        break
      }
    }

    setBusy(false)
  }

  const takeOff = async (id: string) => {
    if (!remove) return

    setBusy(true)
    setError(await remove(id))
    setBusy(false)
  }

  const input = (camera: boolean) => (
    <input
      type='file'
      accept={INSPECTION_PHOTO_ACCEPT}
      {...(camera ? { capture: 'environment' as const } : { multiple: true })}
      className='sr-only'
      aria-label={`${camera ? 'Take photo' : 'Upload photos'}: ${prompt}`}
      data-testid={camera ? 'item-photo-camera' : 'item-photo-upload'}
      disabled={busy}
      onChange={event => {
        const files = Array.from(event.target.files || [])

        event.target.value = ''
        void choose(files)
      }}
    />
  )

  if (!photos.length && !add) return null

  return (
    <div className='flex flex-col gap-2' data-testid='item-photos'>
      {photos.length ? (
        <ul className='flex flex-wrap gap-3' aria-label={`Photos: ${prompt}`}>
          {photos.map((photo, index) => {
            const alt = `Photo ${index + 1}: ${prompt}`
            const className = 'border-divider h-24 w-24 rounded-lg border object-cover'
            const href = path(photo.id)

            // eslint-disable-next-line @next/next/no-img-element
            const picture = show ? show({ id: photo.id, alt, className }) : href ? <img src={appPath(href)} alt={alt} className={className} /> : null

            return (
              <li key={photo.id} className='relative' data-item-photo={photo.id}>
                {href ? (
                  <a href={appPath(href)} target='_blank' rel='noreferrer'>
                    {picture}
                  </a>
                ) : (
                  picture
                )}
                {remove && photo.mine !== false ? (
                  <button
                    type='button'
                    aria-label={`Remove photo ${index + 1}: ${prompt}`}
                    className='absolute -right-2 -top-2 flex size-8 items-center justify-center rounded-full bg-slate-900 text-white shadow disabled:opacity-60'
                    disabled={busy}
                    onClick={() => void takeOff(photo.id)}
                  >
                    <TbX aria-hidden />
                  </button>
                ) : null}
              </li>
            )
          })}
        </ul>
      ) : null}
      {add && room > 0 ? (
        <div className='flex flex-wrap items-center gap-2'>
          <label className={buttonClass}>
            <TbCamera className='text-lg' aria-hidden />
            Take photo
            {input(true)}
          </label>
          <label className={buttonClass}>
            <TbPhotoPlus className='text-lg' aria-hidden />
            Upload
            {input(false)}
          </label>
        </div>
      ) : null}
      <span className='text-textSecondary text-xs' aria-live='polite'>
        {busy ? 'Saving photo…' : ''}
      </span>
      {error ? (
        <p role='alert' className='text-sm font-semibold text-red-600'>
          {error}
        </p>
      ) : null}
    </div>
  )
}

export default ItemPhotos
