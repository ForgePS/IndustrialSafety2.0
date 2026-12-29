import type { Metadata } from 'next'
import { notFound } from 'next/navigation'

import { Empty, HrHeader, HrTabs, Panel, Pill, Row, Rows } from '@/components/hr/HrBits'
import { type Field, HrActionButton, HrFormButton } from '@/components/hr/HrForm'
import { type ChecklistItem, documentAndCourseChoices, everyone, hrPage, listChecklists } from '@/lib/forgeHr'
import { FILE_CATEGORIES, ownerLabel, PROFILE_FORMS, STEP_KINDS, STEP_OWNERS } from '@/lib/forgeHrRules'

import { archiveChecklist, removeChecklistItem, saveChecklist, saveChecklistItem } from '../../../actions/onboarding'

export const metadata: Metadata = { title: 'Checklist' }

const due = (days: number, kind: string) => {
  const day = kind === 'onboarding' ? 'first day' : 'last day'

  return days === 0
    ? `On the ${day}`
    : `${Math.abs(days)} ${Math.abs(days) === 1 ? 'day' : 'days'} ${days < 0 ? 'before' : 'after'} the ${day}`
}

/** Slice 49: the steps of one checklist. */
const ChecklistPage = async ({ params }: { params: Promise<{ id: string }> }) => {
  const session = await hrPage('manage')
  const { id } = await params

  const [lists, choices] = await Promise.all([
    listChecklists(session.organizationId),
    documentAndCourseChoices(session.organizationId)
  ])

  const list = lists.find(item => item.id === id)

  if (!list) notFound()
  const can = everyone(session.rights.manage)

  const fields = (item?: ChecklistItem): Field[] => [
    { name: 'title', label: 'Step', required: true, value: item?.title },
    {
      name: 'step_kind',
      label: 'Kind',
      type: 'select',
      required: true,
      half: true,
      options: [...STEP_KINDS],
      value: item?.step_kind || 'task'
    },
    {
      name: 'owner',
      label: 'Who does it',
      type: 'select',
      required: true,
      half: true,
      options: [...STEP_OWNERS],
      value: item?.owner || 'hr'
    },
    {
      name: 'document_id',
      label: 'Document',
      type: 'select',
      required: true,
      options: choices.documents,
      value: item?.document_id,
      when: { field: 'step_kind', is: ['document'] },
      help: 'Published in Document Control. The step finishes when they sign it.'
    },
    {
      name: 'course_id',
      label: 'Course',
      type: 'select',
      required: true,
      options: choices.courses,
      value: item?.course_id,
      when: { field: 'step_kind', is: ['training'] },
      help: 'Assigned in Training on the start day. The step finishes when they pass.'
    },
    {
      name: 'profile_field',
      label: 'Fills in',
      type: 'select',
      placeholder: 'Nothing',
      options: [...PROFILE_FORMS],
      value: item?.profile_field,
      when: { field: 'step_kind', is: ['form'] }
    },
    {
      name: 'upload_category',
      label: 'Kind of file',
      type: 'select',
      options: FILE_CATEGORIES.filter(category => !['case', 'resume'].includes(category.key)),
      value: item?.upload_category,
      when: { field: 'step_kind', is: ['upload'] }
    },
    {
      name: 'due_days',
      label: `Due, in days from the ${list.kind === 'onboarding' ? 'first' : 'last'} day`,
      type: 'number',
      step: '1',
      required: true,
      half: true,
      value: item?.due_days ?? 0,
      help: 'Use a minus sign for before.'
    },
    { name: 'detail', label: 'Instructions', type: 'textarea', rows: 3, value: item?.detail }
  ]

  return (
    <div className='flex flex-col gap-6'>
      <HrTabs rights={session.rights} active='settings' />
      <HrHeader
        back={{ href: '/hr/settings/checklists', label: 'Checklists' }}
        title={list.name}
        description={list.description || (list.kind === 'onboarding' ? 'Onboarding' : 'Offboarding')}
      >
        {can ? (
          <>
            {list.is_default ? null : (
              <HrActionButton
                label='Archive'
                variant='ghostDestructive'
                action={archiveChecklist}
                values={{ id }}
                ask={`Archive ${list.name}?`}
              />
            )}
            <HrFormButton
              label='Rename'
              title='Edit checklist'
              fields={[
                { name: 'name', label: 'Name', required: true, value: list.name },
                { name: 'description', label: 'Description', type: 'textarea', rows: 2, value: list.description }
              ]}
              action={saveChecklist}
              base={{ id }}
            />
            <HrFormButton
              label='Add step'
              variant='default'
              title='Add a step'
              fields={fields()}
              action={saveChecklistItem}
              base={{ checklist_id: id }}
              submit='Add step'
            />
          </>
        ) : null}
      </HrHeader>
      <Panel
        title='Steps'
        description='Changes apply to new starts. Checklists already in progress keep their steps.'
        flush
      >
        {list.items.length ? (
          <Rows>
            {[...list.items]
              .sort((a, b) => a.due_days - b.due_days || a.sort_order - b.sort_order)
              .map(item => (
                <Row
                  key={item.id}
                  end={
                    <>
                      <Pill tone={item.owner === 'hr' ? 'violet' : item.owner === 'supervisor' ? 'blue' : 'green'}>
                        {ownerLabel(item.owner)}
                      </Pill>
                      {can ? (
                        <>
                          <HrFormButton
                            label='Edit'
                            size='sm'
                            variant='ghostPrimary'
                            title='Edit step'
                            fields={fields(item)}
                            action={saveChecklistItem}
                            base={{ id: item.id, checklist_id: id }}
                          />
                          <HrActionButton
                            label='Remove'
                            size='sm'
                            variant='ghost'
                            action={removeChecklistItem}
                            values={{ id: item.id }}
                            ask={`Remove “${item.title}”?`}
                          />
                        </>
                      ) : null}
                    </>
                  }
                >
                  <p className='font-medium'>{item.title}</p>
                  <p className='text-textSecondary text-xs'>
                    {due(item.due_days, list.kind)}
                    {item.step_kind !== 'task'
                      ? ` · ${STEP_KINDS.find(kind => kind.key === item.step_kind)?.label.toLowerCase()}`
                      : ''}
                    {item.document_id
                      ? `: ${choices.documents.find(document => document.key === item.document_id)?.label || 'no longer published'}`
                      : ''}
                    {item.course_id
                      ? `: ${choices.courses.find(course => course.key === item.course_id)?.label || 'no longer offered'}`
                      : ''}
                  </p>
                </Row>
              ))}
          </Rows>
        ) : (
          <Empty title='No steps yet' />
        )}
      </Panel>
    </div>
  )
}

export default ChecklistPage
