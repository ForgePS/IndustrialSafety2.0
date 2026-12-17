'use client'

import { useTransition } from 'react'

import { useRouter } from 'next/navigation'
import { Button } from '@repo/ui/components/ui/button'
import { toast } from '@repo/ui/utils/toast'

import { archiveLabelTemplate, archiveMediaProfile, discardLabelDraft, newLabelDraft, publishLabelDraft } from '@/app/(back)/printing/actions'

/** Port slice 32a: buttons that run a Labels & Printing action and refresh the page. */

type Kind = 'newDraft' | 'publish' | 'discard' | 'archive' | 'restore' | 'archiveMedia' | 'restoreMedia'

const CONFIRM: Partial<Record<Kind, string>> = {
  publish: 'Publish this draft? The version published now is archived, and new labels print with this one.',
  discard: 'Discard this draft? Its changes are lost.',
  archive: "Archive this template? It leaves the lists and can't print until it's restored."
}

const LABELS: Record<Kind, string> = {
  newDraft: 'Start a new draft',
  publish: 'Publish draft',
  discard: 'Discard draft',
  archive: 'Archive template',
  restore: 'Restore template',
  archiveMedia: 'Archive',
  restoreMedia: 'Restore'
}

const LabelActionButton = ({ kind, id, goTo, variant = 'outline' }: { kind: Kind; id: string; goTo?: string; variant?: 'default' | 'outline' | 'destructive' }) => {
  const router = useRouter()
  const [pending, startTransition] = useTransition()

  return (
    <Button
      type='button'
      variant={variant}
      size='sm'
      disabled={pending}
      data-label-action={kind}
      onClick={() => {
        if (CONFIRM[kind] && !window.confirm(CONFIRM[kind])) return
        startTransition(async () => {
          const result =
            kind === 'newDraft'
              ? await newLabelDraft(id)
              : kind === 'publish'
                ? await publishLabelDraft(id)
                : kind === 'discard'
                  ? await discardLabelDraft(id)
                  : kind === 'archive' || kind === 'restore'
                    ? await archiveLabelTemplate(id, kind === 'archive')
                    : await archiveMediaProfile(id, kind === 'archiveMedia')

          if (result.error) return void toast('error', result.error)
          toast('success', result.message || 'Done.')
          if (goTo) router.push(goTo)
          router.refresh()
        })
      }}
    >
      {pending ? 'Working…' : LABELS[kind]}
    </Button>
  )
}

export default LabelActionButton
