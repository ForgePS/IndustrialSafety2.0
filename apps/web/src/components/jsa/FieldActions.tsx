'use client'

import { useState, useTransition } from 'react'

import { useRouter } from 'next/navigation'
import { Button } from '@repo/ui/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@repo/ui/components/ui/card'
import { Textarea } from '@repo/ui/components/ui/textarea'
import { toast } from '@repo/ui/utils/toast'

import { callJsaApi } from './jsaApi'
import SignatureFields, { type SignatureValue } from './SignatureFields'

/** Employee acknowledgment of the current revision (signed). */
export const AcknowledgeCard = ({ jsaId, statement }: { jsaId: string; statement: string }) => {
  const router = useRouter()
  const [pending, start] = useTransition()
  const [accepted, setAccepted] = useState(false)
  const [signature, setSignature] = useState<SignatureValue>({ signatureName: '', signatureMethod: 'typed_name', signatureData: null })

  
return (
    <Card>
      <CardHeader>
        <CardTitle>Acknowledge this JSA</CardTitle>
        <CardDescription>{statement}</CardDescription>
      </CardHeader>
      <CardContent className='flex flex-col gap-3'>
        <label className='flex items-start gap-2 text-sm'>
          <input type='checkbox' className='mt-1 h-5 w-5' checked={accepted} onChange={e => setAccepted(e.target.checked)} />I have read and understood this JSA.
        </label>
        <SignatureFields onChange={setSignature} />
        <Button
          size='lg'
          disabled={pending || !accepted || signature.signatureName.trim().length < 2}
          onClick={() =>
            start(async () => {
              const result = await callJsaApi('/api/jsas/' + jsaId + '/acknowledge', 'POST', { accepted, ...signature })

              if (!result.ok) return void toast('error', result.error)
              toast('success', 'Acknowledged.')
              router.refresh()
            })
          }
        >
          Sign acknowledgment
        </Button>
      </CardContent>
    </Card>
  )
}

/** Stop-work and additional-hazard reporting from the field. */
export const FieldReportCard = ({ jsaId, executionId, canStopWork, canReportHazard }: { jsaId: string; executionId?: string; canStopWork: boolean; canReportHazard: boolean }) => {
  const router = useRouter()
  const [pending, start] = useTransition()
  const [mode, setMode] = useState<'stop' | 'hazard' | null>(null)
  const [description, setDescription] = useState('')
  const [action, setAction] = useState('')
  const [revision, setRevision] = useState(false)

  const submit = () =>
    start(async () => {
      const result =
        mode === 'stop'
          ? await callJsaApi('/api/jsa/stop-work', 'POST', { jsaId, executionId, description, immediateAction: action, requiresJsaRevision: revision })
          : await callJsaApi('/api/jsa/briefings/' + executionId + '/hazards', 'POST', { description, suggestedControl: action, invalidatesJsa: revision })

      if (!result.ok) return void toast('error', result.error)
      toast('success', mode === 'stop' ? 'Stop-work reported. Supervisors were notified.' : 'Hazard reported. Work is blocked until it is reassessed.')
      setMode(null)
      setDescription('')
      setAction('')
      setRevision(false)
      router.refresh()
    })

  if (!canStopWork && !canReportHazard) return null
  
return (
    <Card className='border-red-300'>
      <CardHeader>
        <CardTitle>Conditions changed?</CardTitle>
        <CardDescription>Anyone may stop work when conditions are unsafe or the JSA does not match the job.</CardDescription>
      </CardHeader>
      <CardContent className='flex flex-col gap-3'>
        <div className='flex flex-wrap gap-2'>
          {canStopWork ? (
            <Button size='lg' variant='destructive' onClick={() => setMode('stop')}>
              Stop work
            </Button>
          ) : null}
          {canReportHazard && executionId ? (
            <Button size='lg' variant='outline' onClick={() => setMode('hazard')}>
              Report a new hazard
            </Button>
          ) : null}
        </div>
        {mode ? (
          <>
            <Textarea rows={3} placeholder={mode === 'stop' ? 'Why was work stopped?' : 'What hazard is not covered by the JSA?'} value={description} onChange={e => setDescription(e.target.value)} />
            <Textarea rows={2} placeholder={mode === 'stop' ? 'Immediate action taken' : 'Suggested control'} value={action} onChange={e => setAction(e.target.value)} />
            <label className='flex items-center gap-2 text-sm'>
              <input type='checkbox' className='h-5 w-5' checked={revision} onChange={e => setRevision(e.target.checked)} />
              The JSA needs to be revised
            </label>
            <Button size='lg' disabled={pending || !description.trim()} onClick={submit}>
              Submit report
            </Button>
          </>
        ) : null}
      </CardContent>
    </Card>
  )
}
