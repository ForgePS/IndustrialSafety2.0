import type { Metadata } from 'next'

import QrCameraScanner from '@/components/scan/QrCameraScanner'
import { fieldPage } from '@/lib/forgeField'

export const metadata: Metadata = { title: 'Scan' }

/** Field slice F1: the Scan tab, with slice 10's scanner. A code opens its scan menu; F2 brings that menu into the Field app. */
const FieldScan = async () => {
  await fieldPage()

  return (
    <div className='flex flex-col gap-4'>
      <div>
        <h1 className='text-textPrimary text-2xl font-extrabold'>Scan a QR code</h1>
        <p className='text-textSecondary text-sm'>Point your camera at the Forge QR code on the equipment, location or form.</p>
      </div>
      <QrCameraScanner />
    </div>
  )
}

export default FieldScan
