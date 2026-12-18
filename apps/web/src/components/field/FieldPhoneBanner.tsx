'use client'

import { useEffect, useState } from 'react'

import Link from 'next/link'
import { TbDeviceMobile, TbX } from 'react-icons/tb'

import { fieldBannerKey, isPhoneUserAgent } from '@/lib/forgeFieldRules'

/**
 * Field slice F1 (decision 4): on a phone, the dashboard offers the Field app. Never a redirect: supervisors use the
 * full site on tablets. Dismissing it is remembered for this person on this device.
 */
const FieldPhoneBanner = ({ userId }: { userId: string }) => {
  const [show, setShow] = useState(false)

  useEffect(() => {
    let dismissed = false

    try {
      dismissed = window.localStorage.getItem(fieldBannerKey(userId)) === '1'
    } catch {
      // Private browsing without storage: show it; dismissing then lasts for this page only.
    }

    setShow(!dismissed && isPhoneUserAgent(window.navigator.userAgent))
  }, [userId])

  if (!show) return null

  return (
    <div className='bg-primary flex items-center gap-3 rounded-lg p-3 text-white' role='region' aria-label='Field app' data-testid='field-banner'>
      <TbDeviceMobile className='shrink-0 text-3xl' aria-hidden />
      <Link href='/field' className='min-w-0 flex-1'>
        <span className='block font-bold'>Switch to the Field app</span>
        <span className='block text-sm opacity-90'>Your work, scan, and report, made for your phone.</span>
      </Link>
      <button
        type='button'
        className='flex size-11 shrink-0 items-center justify-center rounded-full hover:bg-white/15'
        aria-label='Dismiss'
        onClick={() => {
          try {
            window.localStorage.setItem(fieldBannerKey(userId), '1')
          } catch {
            // See above.
          }

          setShow(false)
        }}
      >
        <TbX className='text-xl' aria-hidden />
      </button>
    </div>
  )
}

export default FieldPhoneBanner
