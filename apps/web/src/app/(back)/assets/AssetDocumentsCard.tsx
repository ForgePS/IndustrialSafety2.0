'use client'

import { useState, useTransition } from 'react'

import Link from 'next/link'
import { useRouter } from 'next/navigation'

import { Badge } from '@repo/ui/components/ui/badge'
import { Button } from '@repo/ui/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@repo/ui/components/ui/card'
import { Input } from '@repo/ui/components/ui/input'
import { toast } from '@repo/ui/utils/toast'

import type { AssetDocument, AssetDocumentOption } from '@/lib/forgeAssetDocuments'
import { linkAssetDocument, unlinkAssetDocument } from './documentActions'

type Props = { assetId: string; documents: AssetDocument[]; options: AssetDocumentOption[]; canEdit: boolean }

const AssetDocumentsCard = ({ assetId, documents, options, canEdit }: Props) => {
  const router = useRouter()
  const [pending, startTransition] = useTransition()
  const [documentId, setDocumentId] = useState('')
  const [role, setRole] = useState('')

  const run = (action: () => Promise<{ error: string } | { message: string }>, after?: () => void) =>
    startTransition(async () => {
      const result = await action()

      if ('error' in result) {
        toast('error', result.error)

        return
      }

      toast('success', result.message)
      after?.()
      router.refresh()
    })

  return (
    <Card data-asset-documents>
      <CardHeader>
        <CardTitle>Documents</CardTitle>
        <CardDescription>Manuals and procedures from Document Control for this equipment.</CardDescription>
      </CardHeader>
      <CardContent className='flex flex-col gap-3'>
        {documents.length ? (
          documents.map(item => (
            <div key={item.id} className='flex flex-wrap items-center justify-between gap-2 rounded-lg border p-3' data-asset-document={item.documentId}>
              <div>
                <Link className='text-primary font-semibold hover:underline' href={'/documents/' + item.documentId}>
                  {item.number} · {item.name}
                </Link>
                {item.role ? <div className='text-textSecondary mt-1 text-sm'>{item.role}</div> : null}
              </div>
              <div className='flex items-center gap-2'>
                {item.status !== 'published' ? <Badge variant='secondary'>{item.status.replaceAll('_', ' ')}</Badge> : null}
                {canEdit ? (
                  <Button size='sm' variant='outline' disabled={pending} aria-label={`Remove ${item.number}`} onClick={() => run(() => unlinkAssetDocument({ assetId, linkId: item.id }))}>
                    Remove
                  </Button>
                ) : null}
              </div>
            </div>
          ))
        ) : (
          <p className='text-textSecondary text-sm'>No documents for this equipment that you can open.</p>
        )}

        {canEdit && options.length ? (
          <form
            className='flex flex-wrap items-end gap-2'
            onSubmit={event => {
              event.preventDefault()
              run(
                () => linkAssetDocument({ assetId, documentId, role }),
                () => {
                  setDocumentId('')
                  setRole('')
                }
              )
            }}
          >
            <label className='flex min-w-0 flex-1 basis-64 flex-col gap-1 text-sm'>
              Document
              <select aria-label='Document' className='border-input bg-background h-9 w-full rounded-md border px-2' value={documentId} onChange={event => setDocumentId(event.target.value)} required>
                <option value=''>Choose a document</option>
                {options.map(option => (
                  <option key={option.id} value={option.id}>
                    {option.label}
                  </option>
                ))}
              </select>
            </label>
            <label className='flex min-w-0 flex-1 basis-48 flex-col gap-1 text-sm'>
              What it is for (optional)
              <Input value={role} maxLength={120} placeholder='Operator manual' onChange={event => setRole(event.target.value)} />
            </label>
            <Button type='submit' disabled={pending || !documentId}>
              Link document
            </Button>
          </form>
        ) : null}
      </CardContent>
    </Card>
  )
}

export default AssetDocumentsCard
