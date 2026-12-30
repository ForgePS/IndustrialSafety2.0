import type { Metadata } from 'next'

import Link from 'next/link'

import { HrHeader, HrTabs, Panel, Pill, Row, Rows, SubTabs } from '@/components/hr/HrBits'
import { HrActionButton, HrFormButton } from '@/components/hr/HrForm'
import { settingsTabs } from '@/components/hr/timeOffTabs'
import { everyone, hrPage, listChecklists } from '@/lib/forgeHr'

import { makeChecklistDefault, saveChecklist } from '../../actions/onboarding'

export const metadata: Metadata = { title: 'HR Checklists' }

/** Slice 49: the checklists onboarding and offboarding start from. */
const ChecklistsPage = async () => {
  const session = await hrPage('manage', 'timeOff', 'performance')
  const lists = await listChecklists(session.organizationId)
  const can = everyone(session.rights.manage)

  return (
    <div className='flex flex-col gap-6'>
      <HrHeader eyebrow={session.organizationName} title='HR settings'>
        {can ? (
          <HrFormButton
            label='New checklist'
            variant='default'
            title='New checklist'
            description='Make one per kind of job, such as drivers or seasonal help.'
            fields={[
              { name: 'name', label: 'Name', required: true },
              {
                name: 'kind',
                label: 'For',
                type: 'select',
                required: true,
                value: 'onboarding',
                options: [
                  { key: 'onboarding', label: 'Onboarding' },
                  { key: 'offboarding', label: 'Offboarding' }
                ]
              },
              { name: 'description', label: 'Description', type: 'textarea', rows: 2 }
            ]}
            action={saveChecklist}
            submit='Create'
          />
        ) : null}
      </HrHeader>
      <HrTabs rights={session.rights} active='settings' />
      <SubTabs label='Settings' tabs={settingsTabs} active='checklists' />
      {(['onboarding', 'offboarding'] as const).map(kind => (
        <Panel key={kind} title={kind === 'onboarding' ? 'Onboarding' : 'Offboarding'} flush>
          <Rows>
            {lists
              .filter(list => list.kind === kind)
              .map(list => (
                <Row
                  key={list.id}
                  end={
                    list.is_default ? (
                      <Pill tone='violet'>Usual checklist</Pill>
                    ) : can ? (
                      <HrActionButton
                        label='Make usual'
                        size='sm'
                        variant='ghost'
                        action={makeChecklistDefault}
                        values={{ id: list.id }}
                      />
                    ) : null
                  }
                >
                  <Link
                    href={'/hr/settings/checklists/' + list.id}
                    className='hover:text-primary font-medium hover:underline'
                  >
                    {list.name}
                  </Link>
                  <p className='text-textSecondary'>
                    {list.items.length} steps{list.description ? `. ${list.description}` : ''}
                  </p>
                </Row>
              ))}
          </Rows>
        </Panel>
      ))}
    </div>
  )
}

export default ChecklistsPage
