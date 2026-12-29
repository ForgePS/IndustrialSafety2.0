import type { Metadata } from 'next'
import { notFound } from 'next/navigation'

import { HrHeader } from '@/components/hr/HrBits'
import { PrintButton } from '@/components/hr/HrForm'
import { ReviewView } from '@/components/hr/HrPieces'
import { hrPage, one, type Review } from '@/lib/forgeHr'
import { formatDate } from '@/lib/forgeSupplyRules'

export const metadata: Metadata = { title: 'Review' }

/** Slice 49: a review the signed-in supervisor writes. */
const ReviewPage = async ({ params }: { params: Promise<{ id: string }> }) => {
  const session = await hrPage('team')
  const { id } = await params
  const review = await one<Review>('forge_hr_reviews', session.organizationId, id)

  if (!review || !(session.me && review.reviewer_id === session.me.id && review.personnel_id !== session.me.id))
    notFound()

  return (
    <div className='flex flex-col gap-6'>
      <HrHeader
        back={{ href: '/my-team', label: 'My Team' }}
        title={session.name(review.personnel_id)}
        description={`${review.name}: ${formatDate(review.period_start)} to ${formatDate(review.period_end)}, due ${formatDate(review.due_on)}`}
      >
        {review.status === 'complete' ? <PrintButton /> : null}
      </HrHeader>
      <ReviewView review={review} session={session} viewer='reviewer' />
    </div>
  )
}

export default ReviewPage
