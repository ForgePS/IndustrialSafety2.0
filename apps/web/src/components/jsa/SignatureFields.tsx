'use client'

import { useState } from 'react'

import { Input } from '@repo/ui/components/ui/input'
import { Label } from '@repo/ui/components/ui/label'

import SignaturePad from '@/components/common/SignaturePad'

export type SignatureValue = { signatureName: string; signatureMethod: 'typed_name' | 'drawn'; signatureData: string | null }

/** Typed full name plus an optional drawn signature; drawn when a stroke is present. */
const SignatureFields = ({ onChange, nameLabel = 'Type your full name to sign' }: { onChange: (value: SignatureValue) => void; nameLabel?: string }) => {
  const [name, setName] = useState('')
  const [drawing, setDrawing] = useState<string | null>(null)

  const emit = (nextName: string, nextDrawing: string | null) =>
    onChange({ signatureName: nextName, signatureMethod: nextDrawing ? 'drawn' : 'typed_name', signatureData: nextDrawing })

  return (
    <div className='flex flex-col gap-3'>
      <div className='flex flex-col gap-1'>
        <Label>{nameLabel}</Label>
        <Input
          value={name}
          autoComplete='name'
          onChange={e => {
            setName(e.target.value)
            emit(e.target.value, drawing)
          }}
        />
      </div>
      <SignaturePad
        label='Draw signature (optional)'
        height={120}
        onChange={data => {
          setDrawing(data)
          emit(name, data)
        }}
      />
      <p className='text-xs text-slate-500'>
        Your typed name, the time, and this record&apos;s version are bound into a signature reference stored with the decision.
      </p>
    </div>
  )
}

export default SignatureFields
