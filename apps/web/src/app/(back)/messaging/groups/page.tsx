import type { Metadata } from 'next'

import { count } from '@/components/messaging/format'
import type { GroupValues } from '@/components/messaging/ManageForms'
import { GroupButtons } from '@/components/messaging/ManageForms'
import MsgTabs from '@/components/messaging/MsgTabs'
import { companyDepartments, companyLocations } from '@/lib/forgeEmergency'
import { msgPage } from '@/lib/forgeMessagingAccess'
import { findPeople, listGroups } from '@/lib/forgeMessagingServer'

export const metadata: Metadata = { title: 'Messaging groups' }

/** Port slice 26: saved groups for announcements (messaging.manage). These have nothing to do with group conversations. */
const GroupsPage = async () => {
  const who = await msgPage('manage')

  const [groups, locationRows, departmentRows] = await Promise.all([
    listGroups(who.organizationId),
    companyLocations(who.organizationId),
    companyDepartments(who.organizationId)
  ])

  const people = new Map((await findPeople(who.organizationId, 'employees', { ids: [...new Set(groups.flatMap(group => group.personnel_ids))] })).map(person => [person.id, person]))
  const locations = locationRows.map(({ id, name }) => ({ id, name }))
  const departments = departmentRows.map(({ id, name }) => ({ id, name }))
  const locationIds = new Set(locations.map(item => item.id))
  const departmentIds = new Set(departments.map(item => item.id))

  const values = groups.map((group): GroupValues => {
    const audience = {
      locationIds: group.location_ids.filter(id => locationIds.has(id)),
      departmentIds: group.department_ids.filter(id => departmentIds.has(id)),
      people: group.personnel_ids.flatMap(id => people.get(id) || [])
    }

    const saved = group.location_ids.length + group.department_ids.length + group.personnel_ids.length

    return {
      id: group.id,
      name: group.name,
      description: group.description || '',
      audience,
      dropped: saved - audience.locationIds.length - audience.departmentIds.length - audience.people.length
    }
  })

  return (
    <div className='flex flex-col gap-6'>
      <div className='flex flex-wrap items-start justify-between gap-3'>
        <div>
          <h1 className='text-textPrimary text-3xl font-bold'>Groups</h1>
          <p className='text-textSecondary mt-2'>Saved audiences for announcements. Group conversations are separate and stay private.</p>
        </div>
        <GroupButtons group={null} locations={locations} departments={departments} />
      </div>
      <MsgTabs active='groups' rights={who.rights} />
      {values.length ? (
        <ul className='divide-y rounded-md border'>
          {values.map(group => (
            <li key={group.id} className='flex flex-wrap items-start justify-between gap-3 p-3' data-group={group.name}>
              <div className='min-w-0 flex-1'>
                <div className='font-medium break-words'>{group.name}</div>
                {group.description ? <div className='text-textSecondary text-sm break-words'>{group.description}</div> : null}
                <div className='text-textSecondary text-xs'>
                  {[
                    group.audience.locationIds.length ? count(group.audience.locationIds.length, 'location') : '',
                    group.audience.departmentIds.length ? count(group.audience.departmentIds.length, 'department') : '',
                    group.audience.people.length ? count(group.audience.people.length, 'person', 'people') : '',
                    group.dropped ? `${group.dropped} no longer active` : ''
                  ]
                    .filter(Boolean)
                    .join(' · ')}
                </div>
              </div>
              <GroupButtons group={group} locations={locations} departments={departments} />
            </li>
          ))}
        </ul>
      ) : (
        <p className='text-textSecondary text-sm'>No groups yet.</p>
      )}
    </div>
  )
}

export default GroupsPage
