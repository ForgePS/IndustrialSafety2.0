'use client'

import { useState, useTransition } from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { Badge } from '@repo/ui/components/ui/badge'
import { Button } from '@repo/ui/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@repo/ui/components/ui/card'
import { Input } from '@repo/ui/components/ui/input'
import { Label } from '@repo/ui/components/ui/label'
import { Textarea } from '@repo/ui/components/ui/textarea'
import { toast } from '@repo/ui/utils/toast'
import ItemPhotos, { type ShownPhoto } from '@/components/inspections/ItemPhotos'
import { inspectionPhotoPath } from '@/lib/forgeInspectionPhotoRules'
import { closeInspectionFinding, createCapaFromFinding, createRiskFromFinding, updateInspectionFinding } from './actions'

type FindingCapa = { id: string; action_number: string; status: string; due_at: string | null }

const CAPA_STATUS_LABELS: Record<string, string> = {
  open: 'Open',
  in_progress: 'In Progress',
  pending_verification: 'Pending Verification',
  verified: 'Verified',
  closed: 'Closed',
  canceled: 'Canceled'
}

type Finding = {
  id: string
  inspection_item_id: string | null
  title: string
  description: string | null
  severity: string
  status: string
  due_date: string | null
  corrective_action: string | null
  verification_notes: string | null
}

const InspectionFindings = ({
  findings,
  editable,
  canClose,
  canCreateRisk,
  canCreateCapa = false,
  canViewCapas = true,
  findingCapas = {},
  itemPhotos = {},
  severityLabels,
  statusLabels
}: {
  findings: Finding[]
  editable: boolean
  canClose: boolean
  canCreateRisk?: boolean
  canCreateCapa?: boolean
  canViewCapas?: boolean
  findingCapas?: Record<string, FindingCapa>

  /** Photos by checklist item, shown on the finding raised from it. */
  itemPhotos?: Record<string, ShownPhoto[]>
  severityLabels: Record<string, string>
  statusLabels: Record<string, string>
}) => {
  const router = useRouter()
  const [pending, startTransition] = useTransition()
  const [riskError, setRiskError] = useState<string | null>(null)
  const [drafts, setDrafts] = useState<Record<string, { correctiveAction: string; status: 'open' | 'in_progress' | 'pending_verification'; dueDate: string; verification: string }>>(
    Object.fromEntries(findings.map(finding => [
      finding.id,
      {
        correctiveAction: finding.corrective_action || '',
        status: ['open','in_progress','pending_verification'].includes(finding.status)
          ? finding.status as 'open' | 'in_progress' | 'pending_verification'
          : 'open',
        dueDate: finding.due_date || '',
        verification: finding.verification_notes || ''
      }
    ]))
  )

  const save = (finding: Finding) => {
    const draft = drafts[finding.id]
    startTransition(async () => {
      const result = await updateInspectionFinding({
        findingId: finding.id,
        correctiveAction: draft.correctiveAction,
        status: draft.status,
        dueDate: draft.dueDate || null
      })

      if ('error' in result) {
        toast('error', result.error || 'Unable to update finding.')
        return
      }
      toast('success', result.message)
      window.location.reload()
    })
  }

  const close = (finding: Finding) => {
    const draft = drafts[finding.id]
    startTransition(async () => {
      const result = await closeInspectionFinding({
        findingId: finding.id,
        verificationNotes: draft.verification
      })

      if ('error' in result) {
        toast('error', result.error || 'Unable to close finding.')
        return
      }
      toast('success', result.message)
      window.location.reload()
    })
  }

  const createRisk = (finding: Finding) => {
    setRiskError(null)
    startTransition(async () => {
      const result = await createRiskFromFinding(finding.id)
      if (result && 'error' in result && result.error) {
        setRiskError(result.error)
        toast('error', result.error)
        return
      }
      if (result && 'ok' in result && result.ok && result.id) {
        toast('success', result.message)
        router.push('/risk-register/' + result.id)
        router.refresh()
      }
    })
  }

  const createCapa = (finding: Finding) => {
    startTransition(async () => {
      const result = await createCapaFromFinding(finding.id)

      if (!result || 'error' in result) {
        toast('error', (result && 'error' in result && result.error) || 'Unable to open Corrective Action.')

        return
      }

      toast('success', result.message)
      router.refresh()
    })
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle>Findings & Corrective Actions</CardTitle>
        <CardDescription>Track deficiencies through correction and verification.</CardDescription>
      </CardHeader>
      <CardContent className='flex flex-col gap-4'>
        {findings.length ? findings.map(finding => {
          const draft = drafts[finding.id]
          const closed = finding.status === 'closed' || finding.status === 'canceled'
          const capa = findingCapas[finding.id]

          return (
            <div key={finding.id} className='rounded-lg border p-4'>
              <div className='flex flex-wrap items-start justify-between gap-3'>
                <div>
                  <div className='font-semibold'>{finding.title}</div>
                  {finding.description ? <p className='text-textSecondary mt-1 text-sm'>{finding.description}</p> : null}
                </div>
                <div className='flex flex-wrap gap-2'>
                  <Badge size='sm' variant={finding.severity === 'critical' || finding.severity === 'high' ? 'destructive' : 'secondary'}>
                    {severityLabels[finding.severity] || finding.severity}
                  </Badge>
                  <Badge size='sm' variant={closed ? 'tonalSuccess' : 'outline'}>{statusLabels[finding.status] || finding.status}</Badge>
                  {canCreateRisk ? (
                    <Button
                      type='button'
                      variant='outline'
                      size='sm'
                      disabled={pending}
                      onClick={() => createRisk(finding)}
                    >
                      Create Risk from Finding
                    </Button>
                  ) : null}
                  {!capa && !closed && canCreateCapa ? (
                    <Button type='button' variant='outline' size='sm' disabled={pending} onClick={() => createCapa(finding)}>
                      Create CAPA
                    </Button>
                  ) : null}
                </div>
              </div>

              {finding.inspection_item_id && itemPhotos[finding.inspection_item_id]?.length ? (
                <div className='mt-3' data-testid='finding-photos'>
                  <ItemPhotos prompt={finding.title} photos={itemPhotos[finding.inspection_item_id]} path={inspectionPhotoPath} />
                </div>
              ) : null}

              {capa ? (
                <div className='bg-muted/40 mt-4 flex flex-wrap items-center justify-between gap-3 rounded-lg border p-3' data-testid='finding-capa'>
                  <div className='flex flex-wrap items-center gap-2 text-sm'>
                    <span className='font-medium'>Corrective Action</span>
                    <span className='font-mono'>{capa.action_number}</span>
                    <Badge size='sm' variant={capa.status === 'closed' || capa.status === 'verified' ? 'tonalSuccess' : 'outline'}>
                      {CAPA_STATUS_LABELS[capa.status] || capa.status}
                    </Badge>
                    {capa.due_at ? <span className='text-textSecondary'>Due {new Date(capa.due_at).toLocaleDateString()}</span> : null}
                  </div>
                  {canViewCapas ? (
                    <Button asChild variant='outline' size='sm'>
                      <Link href={'/corrective-actions/' + capa.id}>Open CAPA {capa.action_number}</Link>
                    </Button>
                  ) : null}
                </div>
              ) : null}

              {capa && finding.corrective_action ? (
                <div className='text-textSecondary mt-3 text-sm'>
                  <span className='font-medium'>Earlier corrective action note:</span> {finding.corrective_action}
                </div>
              ) : null}

              {!closed ? (
                <div className='mt-4 grid gap-4 md:grid-cols-2'>
                  {!capa ? (<>
                  <div className='md:col-span-2'>
                    <Label>Corrective Action</Label>
                    <Textarea
                      className='mt-2'
                      rows={2}
                      disabled={!editable || pending}
                      value={draft.correctiveAction}
                      onChange={event => setDrafts(current => ({
                        ...current,
                        [finding.id]: { ...current[finding.id], correctiveAction: event.target.value }
                      }))}
                    />
                  </div>
                  <div>
                    <Label>Status</Label>
                    <select
                      className='border-input bg-card text-textSecondary mt-2 h-[38px] w-full rounded-md border px-3 disabled:opacity-60'
                      disabled={!editable || pending}
                      value={draft.status}
                      onChange={event => setDrafts(current => ({
                        ...current,
                        [finding.id]: { ...current[finding.id], status: event.target.value as any }
                      }))}
                    >
                      <option value='open'>Open</option>
                      <option value='in_progress'>In Progress</option>
                      <option value='pending_verification'>Pending Verification</option>
                    </select>
                  </div>
                  <div>
                    <Label>Due Date</Label>
                    <Input
                      className='mt-2'
                      type='date'
                      disabled={!editable || pending}
                      value={draft.dueDate}
                      onChange={event => setDrafts(current => ({
                        ...current,
                        [finding.id]: { ...current[finding.id], dueDate: event.target.value }
                      }))}
                    />
                  </div>
                  {editable ? <Button variant='outline' onClick={() => save(finding)} disabled={pending}>Save Corrective Action</Button> : null}
                  </>) : null}
                  {canClose ? (
                    <div className='md:col-span-2 rounded-lg border p-3'>
                      <Label>Verification Notes</Label>
                      <Textarea
                        className='mt-2'
                        rows={2}
                        value={draft.verification}
                        onChange={event => setDrafts(current => ({
                          ...current,
                          [finding.id]: { ...current[finding.id], verification: event.target.value }
                        }))}
                      />
                      <Button className='mt-3' onClick={() => close(finding)} disabled={pending}>Verify & Close Finding</Button>
                    </div>
                  ) : null}
                </div>
              ) : (
                <div className='text-textSecondary mt-3 text-sm'>Verification: {finding.verification_notes || 'No verification notes recorded.'}</div>
              )}
            </div>
          )
        }) : (
          <div className='text-textSecondary rounded-lg border p-6 text-center'>No findings have been recorded.</div>
        )}
        {riskError ? <p className='text-destructive text-sm'>{riskError}</p> : null}
      </CardContent>
    </Card>
  )
}

export default InspectionFindings
