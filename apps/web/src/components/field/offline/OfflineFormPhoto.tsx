'use client'

import { useEffect, useState } from 'react'

import { appPath } from '@/lib/appPath'
import { offlineDb } from '@/lib/fieldOffline/db'

/** Field slice F7a: a photo on a form, from this phone while it waits to send and from the server afterwards. */
const OfflineFormPhoto = ({ id, alt, serverPath, className }: { id: string; alt: string; serverPath: string; className: string }) => {
  const [photo, setPhoto] = useState<{ url: string } | null>(null)

  useEffect(() => {
    let url: string | null = null
    let gone = false

    offlineDb()
      .photos.get(id)
      .catch(() => undefined)
      .then(stored => {
        if (gone) return
        url = stored ? URL.createObjectURL(new Blob([stored.bytes], { type: stored.type })) : null
        setPhoto({ url: url || appPath(serverPath) })
      })

    return () => {
      gone = true
      if (url) URL.revokeObjectURL(url)
    }
  }, [id, serverPath])

  // eslint-disable-next-line @next/next/no-img-element
  return photo ? <img src={photo.url} alt={alt} className={className} /> : <span className={className} />
}

export default OfflineFormPhoto
