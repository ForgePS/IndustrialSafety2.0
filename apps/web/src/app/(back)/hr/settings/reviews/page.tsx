import type { Metadata } from 'next'

import { Empty, HrHeader, HrTabs, Panel, SubTabs } from '@/components/hr/HrBits'
import { type Field, HrActionButton, HrFormButton } from '@/components/hr/HrForm'
import { settingsTabs } from '@/components/hr/timeOffTabs'
import { everyone, hrPage, listReviewTemplates, type ReviewTemplate } from '@/lib/forgeHr'
import { questionsText } from '@/lib/forgeHrRules'

import { archiveReviewTemplate, saveReviewTemplate } from '../../actions/reviews'

export const metadata: Metadata = { title: 'Review Forms' }

const fields = (form?: ReviewTemplate): Field[] => [
  { name: 'name', label: 'Name', required: true, value: form?.name },
  {
    name: 'questions',
    label: 'Questions',
    type: 'textarea',
    rows: 10,
    required: true,
    value: form
      ? questionsText(form.questions)
      : 'Safety | Follows procedures, wears PPE, reports hazards.\nQuality of work\n* What went well?',
    help: 'One per line, rated 1 to 5. Add a hint after a | mark. Start a line with "* " for a written answer instead.'
  },
  { name: 'self_review', label: 'The employee fills it in first', type: 'check', value: form ? form.self_review : true }
]

/** Slice 49: the questions reviews ask. */
const ReviewFormsPage = async () => {
  const session = await hrPage('manage', 'timeOff', 'performance')
  const forms = await listReviewTemplates(session.organizationId)
  const can = everyone(session.rights.performance)

  return (
    <div className='flex flex-col gap-6'>
      <HrHeader eyebrow={session.organizationName} title='HR settings'>
        {can ? (
          <HrFormButton
            label='New review form'
            variant='default'
            title='New review form'
            fields={fields()}
            action={saveReviewTemplate}
            submit='Create'
          />
        ) : null}
      </HrHeader>
      <HrTabs rights={session.rights} active='settings' />
      <SubTabs label='Settings' tabs={settingsTabs} active='reviews' />
      <div className='grid items-start gap-6 xl:grid-cols-2'>
        {forms.map(form => (
          <Panel
            key={form.id}
            title={form.name}
            description={form.self_review ? 'Starts with a self-review.' : 'Written by the supervisor only.'}
            action={
              can ? (
                <>
                  <HrFormButton
                    label='Edit'
                    size='sm'
                    variant='ghostPrimary'
                    title={`Edit ${form.name}`}
                    fields={fields(form)}
                    action={saveReviewTemplate}
                    base={{ id: form.id }}
                  />
                  <HrActionButton
                    label='Archive'
                    size='sm'
                    variant='ghost'
                    action={archiveReviewTemplate}
                    values={{ id: form.id }}
                    ask={`Archive ${form.name}?`}
                  />
                </>
              ) : null
            }
          >
            <ol className='list-decimal space-y-1.5 pl-5 text-sm'>
              {form.questions.map((question: any) => (
                <li key={question.key}>
                  {question.prompt}
                  <span className='text-textSecondary'>{question.kind === 'text' ? ' (written answer)' : ''}</span>
                </li>
              ))}
            </ol>
          </Panel>
        ))}
        {forms.length ? null : (
          <Panel title='Review forms'>
            <Empty title='No review forms yet' />
          </Panel>
        )}
      </div>
    </div>
  )
}

export default ReviewFormsPage
