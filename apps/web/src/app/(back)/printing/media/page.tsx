import type { Metadata } from 'next'
import Link from 'next/link'

import MediaForm from '@/components/printing/MediaForm'
import MediaRow from '@/components/printing/MediaRow'
import { PrintingHeader, PrintingTabs } from '@/components/printing/PrintingBits'
import { listMedia, printingPage } from '@/lib/forgeLabels'

export const metadata: Metadata = { title: 'Media profiles' }

/** Port slice 32a: label stock. A company starts with 1.0's four Brady i4311 profiles. */
const MediaPage = async ({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) => {
  const page = await printingPage()
  const params = await searchParams
  const showArchived = params.archived === '1'
  const media = await listMedia(page.organizationId, showArchived)

  return (
    <div className='flex flex-col gap-6'>
      <PrintingHeader title='Media profiles' description='The label stock your printers take. Pick one in the designer to size a label.' />
      <PrintingTabs active='media' />
      <div className='overflow-x-auto rounded-md border'>
        <table className='w-full text-sm' data-media-profiles>
          <thead className='bg-muted/50 text-left'>
            <tr>
              <th className='p-2'>Media</th>
              <th className='p-2'>Printer</th>
              <th className='p-2'>Size</th>
              <th className='p-2'>Stock</th>
              <th className='p-2' />
            </tr>
          </thead>
          <tbody>
            {media.map(item => (
              <MediaRow key={item.id} media={item} canEdit={page.canTemplates} />
            ))}
          </tbody>
        </table>
      </div>
      <p className='text-sm'>
        <Link href={showArchived ? '/printing/media' : '/printing/media?archived=1'} className='text-primary hover:underline'>
          {showArchived ? 'Hide archived media' : 'Show archived media'}
        </Link>
      </p>
      {page.canTemplates ? (
        <section className='flex flex-col gap-2'>
          <h2 className='text-lg font-semibold'>Add media</h2>
          <MediaForm />
        </section>
      ) : null}
    </div>
  )
}

export default MediaPage
