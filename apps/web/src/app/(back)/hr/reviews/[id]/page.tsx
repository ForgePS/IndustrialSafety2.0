import type { Metadata } from 'next'
import { notFound } from 'next/navigation'

import { HrHeader, HrTabs } from '@/components/hr/HrBits'
import { PrintButton } from '@/components/hr/HrForm'
import { ReviewView } from '@/components/hr/HrPieces'
import { hrPage, one, type Review } from '@/lib/forgeHr'
import { formatDate } from '@/lib/forgeSupplyRules'

export const metadata: Metadata = { title: 'Review' }

/** Slice 49: one review, for HR. */
const ReviewPage = async ({ params }: { params: Promise<{ id: string }> }) => {
  const session = await hrPage('performance')
  const { id } = await params
  const review = await one<Review>('forge_hr_reviews', session.organizationId, id)

  if (
    !review ||
    !(session.can('performance', session.person(review.personnel_id)) && review.personnel_id !== session.me?.id)
  )
    notFound()

  return (
    <div className='flex flex-col gap-6'>
      <HrTabs rights={session.rights} active='reviews' />
      <HrHeader
        back={{ href: '/hr/reviews', label: 'Reviews' }}
        title={session.name(review.personnel_id)}
        description={`${review.name}: ${formatDate(review.period_start)} to ${formatDate(review.period_end)}, due ${formatDate(review.due_on)}`}
      >
        {review.status === 'complete' ? <PrintButton /> : null}
      </HrHeader>
      <ReviewView review={review} session={session} viewer='hr' />
    </div>
  )
}

export default ReviewPage
