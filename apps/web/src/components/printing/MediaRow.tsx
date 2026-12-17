'use client'

import { useState } from 'react'

import type { MediaProfile } from '@/lib/forgeLabels'

import MediaForm from './MediaForm'
import LabelActionButton from './TemplateButtons'

/** Port slice 32a: one media profile in the list, editable in place by people who manage templates. */
const MediaRow = ({ media, canEdit }: { media: MediaProfile; canEdit: boolean }) => {
  const [editing, setEditing] = useState(false)
  const archived = Boolean(media.archived_at)

  if (editing)
    return (
      <tr className='border-t'>
        <td colSpan={5} className='p-2'>
          <MediaForm
            id={media.id}
            onDone={() => setEditing(false)}
            initial={{
              name: media.name,
              manufacturer: media.manufacturer,
              printerModel: media.printer_model,
              partNumber: media.part_number || '',
              widthIn: String(media.width_in),
              heightIn: String(media.height_in),
              printableWidthIn: media.printable_width_in == null ? '' : String(media.printable_width_in),
              printableHeightIn: media.printable_height_in == null ? '' : String(media.printable_height_in),
              orientation: media.orientation || '',
              continuous: media.continuous,
              dieCut: media.die_cut
            }}
          />
        </td>
      </tr>
    )

  return (
    <tr className='border-t' data-media-row={media.name}>
      <td className='p-2 font-medium'>
        {media.name}
        {archived ? <span className='text-textSecondary ml-2 text-xs'>Archived</span> : null}
        {media.part_number ? <p className='text-textSecondary text-xs'>Part {media.part_number}</p> : null}
      </td>
      <td className='p-2'>
        {media.manufacturer} {media.printer_model}
      </td>
      <td className='p-2'>
        {media.width_in} × {media.height_in} in
        {media.printable_width_in || media.printable_height_in ? (
          <p className='text-textSecondary text-xs'>
            Printable {media.printable_width_in ?? media.width_in} × {media.printable_height_in ?? media.height_in} in
          </p>
        ) : null}
      </td>
      <td className='p-2'>{[media.continuous ? 'Continuous' : null, media.die_cut ? 'Die-cut' : null, media.orientation].filter(Boolean).join(', ') || '—'}</td>
      <td className='p-2 text-right'>
        {canEdit ? (
          <span className='inline-flex gap-2'>
            {!archived ? (
              <button type='button' className='text-primary text-sm hover:underline' onClick={() => setEditing(true)} data-edit-media={media.name}>
                Edit
              </button>
            ) : null}
            <LabelActionButton kind={archived ? 'restoreMedia' : 'archiveMedia'} id={media.id} />
          </span>
        ) : null}
      </td>
    </tr>
  )
}

export default MediaRow
