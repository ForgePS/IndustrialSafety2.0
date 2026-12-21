import type { Metadata } from 'next'
import Link from 'next/link'
import { notFound } from 'next/navigation'
import { createServiceRoleClient } from '@repo/supabase/server'

import { myCompleteCourse, myCompleteSection, myOpenMaterial, myStartQuiz, mySubmitQuiz } from '@/app/(back)/my-training/actions'
import FieldUnavailable from '@/components/field/FieldUnavailable'
import CoursePlayer from '@/components/training/CoursePlayer'
import { fieldPage } from '@/lib/forgeField'
import { fieldTrainingAvailable } from '@/lib/forgeFieldForms'
import { FIELD_TRAINING_PATH, isUuid } from '@/lib/forgeFieldFormsRules'
import { getLearnerView } from '@/lib/forgeTrainingLms'
import { toCoursePlayerData } from '@/lib/forgeTrainingPlayer'

export const metadata: Metadata = { title: 'Training' }

/**
 * Field slice F5: take a training course (the full site's /my-training/<id>). The same course player and the same
 * My Training actions, which check that the assignment is the signed-in person's own, in the Field frame.
 */
const FieldCourse = async ({ params }: { params: Promise<{ id: string }> }) => {
  const session = await fieldPage()

  if (!fieldTrainingAvailable(session)) return <FieldUnavailable title='Training' />

  const { id } = await params
  const { organizationId, userId } = session

  if (!isUuid(id)) notFound()

  const { data: person } = await (createServiceRoleClient() as any)
    .from('forge_personnel')
    .select('id')
    .eq('organization_id', organizationId)
    .eq('auth_user_id', userId)
    .is('archived_at', null)
    .maybeSingle()

  const view = person ? await getLearnerView(organizationId, id) : null

  if (!view || view.assignment.personnel_id !== person.id) notFound()

  return (
    <div className='flex min-w-0 flex-col gap-4 [&_button]:min-h-11' data-testid='field-course'>
      <Link href={FIELD_TRAINING_PATH} className='text-primary inline-block min-h-11 py-2 text-sm font-semibold'>
        ← My training
      </Link>
      <CoursePlayer
        data={toCoursePlayerData(view)}
        completeSection={myCompleteSection.bind(null, id)}
        startQuiz={myStartQuiz.bind(null, id)}
        submitQuiz={mySubmitQuiz.bind(null, id)}
        completeCourse={myCompleteCourse.bind(null, id)}
        openMaterial={myOpenMaterial.bind(null, id)}
        certificateBase='/training/certificates/'
      />
    </div>
  )
}

export default FieldCourse
