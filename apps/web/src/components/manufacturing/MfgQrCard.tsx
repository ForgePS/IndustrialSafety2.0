import Link from 'next/link'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@repo/ui/components/ui/card'

import { CreateMfgQrButton } from '@/components/manufacturing/MfgActionButtons'
import { mfgQrCodes } from '@/lib/forgeManufacturingServer'
import { getForgeQrScanUrl } from '@/lib/forgeQr'
import { generateForgeQrSvg } from '@/lib/forgeQrSvg'

/**
 * Port slice 25: the QR sticker card on a line page. Scanning it offers the startup check (signed in, operate right)
 * and reporting a safety stop (anyone identified, or anyone with their name on a public QR).
 */
const MfgQrCard = async ({ organizationId, lineId, canCreate }: { organizationId: string; lineId: string; canCreate: boolean }) => {
  const codes = await mfgQrCodes(organizationId, lineId)

  return (
    <Card data-mfg-qr='mfg_line'>
      <CardHeader>
        <CardTitle className='text-lg'>QR sticker</CardTitle>
        <CardDescription>Put it at the start of the line. Scanning it starts the startup check, or reports a safety stop.</CardDescription>
      </CardHeader>
      <CardContent className='flex flex-col gap-4'>
        {codes.length ? (
          <div className='flex flex-wrap gap-4'>
            {codes.map(code => (
              <div key={code.id} className='flex flex-col items-center gap-1 rounded-md border p-3 text-center text-sm' data-mfg-qr-code={code.qr_number} data-qr-token={code.token}>
                <div className='w-32 [&_svg]:h-auto [&_svg]:w-full' dangerouslySetInnerHTML={{ __html: generateForgeQrSvg(getForgeQrScanUrl(code.token), 4) }} />
                <span className='font-medium'>{code.qr_number}</span>
                <span className='text-textSecondary text-xs'>
                  {code.status} · {Number(code.scan_count || 0)} scan{Number(code.scan_count || 0) === 1 ? '' : 's'}
                </span>
                <Link href={'/qr/' + code.id} className='text-primary text-xs hover:underline'>
                  Print or manage
                </Link>
              </div>
            ))}
          </div>
        ) : (
          <p className='text-textSecondary text-sm'>No QR sticker yet.</p>
        )}
        {canCreate ? <CreateMfgQrButton lineId={lineId} /> : null}
      </CardContent>
    </Card>
  )
}

export default MfgQrCard
