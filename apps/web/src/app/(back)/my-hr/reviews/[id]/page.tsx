import type { Metadata } from 'next'
import { notFound } from 'next/navigation'

import { HrHeader } from '@/components/hr/HrBits'
import { PrintButton } from '@/components/hr/HrForm'
import { ReviewView } from '@/components/hr/HrPieces'
import { hrPage, one, type Review } from '@/lib/forgeHr'
import { formatDate } from '@/lib/forgeSupplyRules'

export const metadata: Metadata = { title: 'Review' }

/** Slice 49: the employee's own review: the self-review, then reading and signing. */
const ReviewPage = async ({ params }: { params: Promise<{ id: string }> }) => {
  const session = await hrPage('self')
  const { id } = await params
  const review = await one<Review>('forge_hr_reviews', session.organizationId, id)

  if (!review || !(session.me && review.personnel_id === session.me.id && review.status !== 'canceled')) notFound()

  return (
    <div className='flex flex-col gap-6'>
      <HrHeader
        back={{ href: '/my-hr', label: 'My HR' }}
        title={review.name}
        description={`${formatDate(review.period_start)} to ${formatDate(review.period_end)}, due ${formatDate(review.due_on)}`}
      >
        {review.status === 'complete' ? <PrintButton /> : null}
      </HrHeader>
      <ReviewView review={review} session={session} viewer='employee' />
    </div>
  )
}

export default ReviewPage
