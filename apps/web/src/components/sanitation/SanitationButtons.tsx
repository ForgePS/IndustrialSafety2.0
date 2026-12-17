'use client'

import { useTransition } from 'react'

import { useRouter } from 'next/navigation'
import { Button } from '@repo/ui/components/ui/button'
import { toast } from '@repo/ui/utils/toast'

import { addStandardZones, archiveArea, archiveTemplate, archiveZone } from '@/app/(back)/sanitation/actions'

/** Port slice 30a: small one-click Sanitation actions (archive, standard zones, print). */

const ARCHIVE = { zone: archiveZone, area: archiveArea, template: archiveTemplate } as const

export const ArchiveButton = ({ kind, id, name, redirectTo }: { kind: keyof typeof ARCHIVE; id: string; name: string; redirectTo: string }) => {
  const router = useRouter()
  const [pending, startTransition] = useTransition()

  return (
    <Button
      type='button'
      variant='outline'
      disabled={pending}
      data-archive={kind}
      onClick={() => {
        if (!window.confirm(`Archive ${name}? It will no longer be offered for new records.`)) return
        startTransition(async () => {
          const result = await ARCHIVE[kind](id)

          if (result.error) return void toast('error', result.error)
          toast('success', result.message || 'Archived.')
          router.push(redirectTo)
          router.refresh()
        })
      }}
    >
      {pending ? 'Archiving…' : 'Archive'}
    </Button>
  )
}

export const StandardZonesButton = ({ locationId }: { locationId: string }) => {
  const router = useRouter()
  const [pending, startTransition] = useTransition()

  return (
    <Button
      type='button'
      variant='outline'
      size='sm'
      disabled={pending}
      data-standard-zones={locationId}
      onClick={() =>
        startTransition(async () => {
          const result = await addStandardZones(locationId)

          if (result.error) return void toast('error', result.error)
          toast('success', result.message || 'Done.')
          router.refresh()
        })
      }
    >
      {pending ? 'Adding…' : 'Add standard zones (Z1–Z4)'}
    </Button>
  )
}

export const PrintButton = () => (
  <Button type='button' variant='outline' onClick={() => window.print()} data-print>
    Print
  </Button>
)
