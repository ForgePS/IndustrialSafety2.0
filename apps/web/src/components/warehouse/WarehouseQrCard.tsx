import Link from 'next/link'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@repo/ui/components/ui/card'

import { CreateWarehouseQrButton } from '@/components/warehouse/WarehouseActionButtons'
import { getForgeQrScanUrl } from '@/lib/forgeQr'
import { generateForgeQrSvg } from '@/lib/forgeQrSvg'
import { warehouseQrCodes } from '@/lib/forgeWarehouseAccess'

/**
 * Port slice 24: the QR sticker card on a rack or dock-door page. Lists its QR codes with the code itself (open the
 * QR page to print the label) and offers to create one to managers who may also create QR codes.
 */
const WarehouseQrCard = async ({
  organizationId,
  targetType,
  targetId,
  canCreate
}: {
  organizationId: string
  targetType: 'warehouse_rack' | 'warehouse_dock'
  targetId: string
  canCreate: boolean
}) => {
  const codes = await warehouseQrCodes(organizationId, targetType, targetId)

  return (
    <Card data-warehouse-qr={targetType}>
      <CardHeader>
        <CardTitle className='text-lg'>QR sticker</CardTitle>
        <CardDescription>
          {targetType === 'warehouse_rack'
            ? 'Scanning it lets anyone identified report damage, and inspectors start the rack inspection.'
            : 'Scanning it starts the dock check for inspectors.'}
        </CardDescription>
      </CardHeader>
      <CardContent className='flex flex-col gap-4'>
        {codes.length ? (
          <div className='flex flex-wrap gap-4'>
            {codes.map(code => (
              <div key={code.id} className='flex flex-col items-center gap-1 rounded-md border p-3 text-center text-sm' data-warehouse-qr-code={code.qr_number}>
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
        {canCreate ? <CreateWarehouseQrButton targetType={targetType} targetId={targetId} /> : null}
      </CardContent>
    </Card>
  )
}

export default WarehouseQrCard
