'use client'

import { useEffect, useRef, useState, useTransition } from 'react'

import { TbAlertTriangle, TbCircleCheck } from 'react-icons/tb'

import { Button } from '@repo/ui/components/ui/button'
import { Input } from '@repo/ui/components/ui/input'
import { Label } from '@repo/ui/components/ui/label'

import { recordScanOpen, submitSmsSignupAction } from '@/app/scan/[token]/actions'
import type { SmsSignupResult } from '@/lib/forgeSmsSignup'
import { usMobileDigits } from '@/lib/forgeSmsSignupRules'

type Done = Extract<SmsSignupResult, { ok: true }>

/**
 * The company's emergency text alert sign-up sticker (Forge 1.0 emergency-sms-signup-form.tsx, with its wording). No
 * sign-in: the employee number and last name identify the person, who signs 1.0's consent by typing their name.
 */
const ScanSmsSignup = ({ token, consentText }: { token: string; consentText: string }) => {
  const [employeeNumber, setEmployeeNumber] = useState('')
  const [lastName, setLastName] = useState('')
  const [phone, setPhone] = useState('')
  const [consent, setConsent] = useState(false)
  const [signatureName, setSignatureName] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [done, setDone] = useState<Done | null>(null)
  const [busy, startTransition] = useTransition()
  const logged = useRef(false)

  useEffect(() => {
    if (logged.current) return
    logged.current = true
    void recordScanOpen(token)
  }, [token])

  const phoneOk = Boolean(usMobileDigits(phone))
  const canSubmit = employeeNumber.trim() !== '' && lastName.trim() !== '' && phoneOk && consent && signatureName.trim().length >= 2

  const submit = (event: React.FormEvent) => {
    event.preventDefault()
    if (!canSubmit || busy) return
    setError(null)

    startTransition(async () => {
      const result = await submitSmsSignupAction(token, { employeeNumber, lastName, phone, consent, signatureName })

      if (result.ok) setDone(result)
      else setError(result.error)
    })
  }

  // The sticker hangs where many people pass: the next person starts from an empty form.
  const startOver = () => {
    setEmployeeNumber('')
    setLastName('')
    setPhone('')
    setConsent(false)
    setSignatureName('')
    setError(null)
    setDone(null)
  }

  if (done) {
    return (
      <section className='bg-card flex flex-col items-center gap-2 rounded-lg border p-6 text-center' data-testid='sms-signup-done'>
        <TbCircleCheck className='text-success size-14' aria-hidden />
        <h2 className='text-lg font-bold'>{done.firstName ? `You're signed up, ${done.firstName}.` : "You're signed up."}</h2>
        <p>
          Emergency alerts will be texted to <strong className='whitespace-nowrap'>{done.phoneMasked}</strong>.
        </p>
        {done.phoneChanged ? <p className='text-textSecondary text-sm'>Your SMS number on your personnel file was updated to this number.</p> : null}
        {done.alreadyEnrolled ? <p className='text-textSecondary text-sm'>You were already signed up with this number; your signature was saved again.</p> : null}
        <p className='text-textSecondary text-sm'>A signed copy of this form was saved to your personnel file. Reply STOP to any alert to unsubscribe.</p>
        <Button type='button' variant='outline' className='mt-2' onClick={startOver}>
          Sign up someone else
        </Button>
      </section>
    )
  }

  return (
    <form className='bg-card flex flex-col gap-4 rounded-lg border p-4' onSubmit={submit} data-testid='sms-signup-form'>
      <div>
        <h2 className='text-lg font-bold'>Emergency SMS Alerts signup</h2>
        <p className='text-textSecondary text-sm'>Get text messages about emergencies, severe weather, evacuations, and safety notices at work.</p>
      </div>

      {error ? (
        <p role='alert' className='flex items-start gap-2 rounded-md border border-red-300 bg-red-50 p-3 text-sm text-red-800' data-testid='sms-signup-error'>
          <TbAlertTriangle className='mt-0.5 size-4 shrink-0' aria-hidden />
          {error}
        </p>
      ) : null}

      <div className='grid gap-4 sm:grid-cols-2'>
        <div className='flex flex-col gap-1.5'>
          <Label htmlFor='sms-signup-empno'>Employee #</Label>
          <Input id='sms-signup-empno' className='h-11' required autoComplete='off' value={employeeNumber} onChange={event => setEmployeeNumber(event.target.value)} />
        </div>
        <div className='flex flex-col gap-1.5'>
          <Label htmlFor='sms-signup-lastname'>Last name</Label>
          <Input id='sms-signup-lastname' className='h-11' required autoComplete='family-name' value={lastName} onChange={event => setLastName(event.target.value)} />
        </div>
      </div>

      <div className='flex flex-col gap-1.5'>
        <Label htmlFor='sms-signup-phone'>Mobile number for alerts</Label>
        <Input
          id='sms-signup-phone'
          className='h-11'
          type='tel'
          inputMode='tel'
          required
          autoComplete='tel-national'
          placeholder='(555) 555-5555'
          value={phone}
          aria-invalid={phone !== '' && !phoneOk}
          onChange={event => setPhone(event.target.value)}
        />
        {phone !== '' && !phoneOk ? <p className='text-sm text-red-700'>Enter a 10-digit US mobile number.</p> : null}
        <p className='text-textSecondary text-xs'>This becomes the SMS number on your personnel file.</p>
      </div>

      <div className='bg-muted max-h-56 overflow-y-auto rounded-md border p-3 text-sm whitespace-pre-wrap' data-testid='sms-signup-consent-text'>
        {consentText}
      </div>

      <label className='flex items-start gap-3 text-sm'>
        <input id='sms-signup-consent' type='checkbox' className='mt-0.5 size-5 shrink-0' checked={consent} onChange={event => setConsent(event.target.checked)} />
        I have read and agree to receive Emergency SMS Alerts at the number above.
      </label>

      <div className='flex flex-col gap-1.5'>
        <Label htmlFor='sms-signup-signature'>Signature (type your full name)</Label>
        <Input
          id='sms-signup-signature'
          className='h-11 text-lg'
          style={{ fontFamily: "'Segoe Script', 'Brush Script MT', cursive" }}
          required
          autoComplete='name'
          value={signatureName}
          onChange={event => setSignatureName(event.target.value)}
        />
      </div>

      <Button type='submit' className='h-11 w-full' disabled={busy || !canSubmit}>
        {busy ? 'Submitting…' : 'Sign and submit'}
      </Button>
    </form>
  )
}

export default ScanSmsSignup
