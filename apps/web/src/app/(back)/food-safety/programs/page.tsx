import type { Metadata } from 'next'

import { saveProgram } from '@/app/(back)/food-safety/actions'
import FoodForm from '@/components/food-safety/FoodForm'
import { Empty, FoodHeader, Pill, RecordLink, Section, Table, Td } from '@/components/food-safety/ui'
import { foodLocations, foodPage, listPrograms, loadMembers, options } from '@/lib/forgeFoodSafety'
import { PROGRAM_TYPES, programTypeLabel } from '@/lib/forgeFoodSafetyRules'

export const metadata: Metadata = { title: 'Prerequisite programs' }

/** Slice 16: prerequisite programs — sanitation and allergen schedules, environmental monitoring, pest control... */
const ProgramsPage = async () => {
  const { organizationId, rights } = await foodPage()

  const [programs, locations, members] = await Promise.all([
    listPrograms(organizationId, rights),
    rights.manage ? foodLocations(organizationId, rights.manage) : Promise.resolve([]),
    rights.manage ? loadMembers(organizationId) : Promise.resolve([])
  ])

  return (
    <div className='flex flex-col gap-6'>
      <FoodHeader
        title='Prerequisite programs'
        description='The programs the food safety plan rests on: master sanitation schedule, allergen changeovers, environmental monitoring, pest control, glass and brittle plastic, and the rest. Tasks and swab sites come due on their schedule.'
        current='programs'
        rights={rights}
      />
      <Section title='Programs' name='programs'>
        {programs.length ? (
          <Table head={['Program', 'Type', 'Location', 'Scheduled items', 'Overdue']} name='programs'>
            {programs.map((program: any) => (
              <tr key={program.id} className='border-b last:border-0' data-program={program.name}>
                <Td>
                  <RecordLink href={'/food-safety/programs/' + program.id}>{program.name}</RecordLink>
                </Td>
                <Td>{programTypeLabel(program.program_type)}</Td>
                <Td>{program.locations?.name}</Td>
                <Td>{program.itemCount}</Td>
                <Td>{program.overdue ? <Pill status='overdue' label={String(program.overdue)} /> : '0'}</Td>
              </tr>
            ))}
          </Table>
        ) : (
          <Empty>No programs yet.</Empty>
        )}
      </Section>
      {rights.manage ? (
        <Section title='Add a program' name='new-program'>
          <FoodForm
            name='program'
            action={saveProgram}
            submitLabel='Add program'
            fields={[
              { name: 'name', label: 'Name', required: true, placeholder: 'Master sanitation schedule' },
              {
                name: 'programType',
                label: 'Type',
                type: 'select',
                required: true,
                emptyLabel: 'Pick',
                options: PROGRAM_TYPES
              },
              {
                name: 'locationId',
                label: 'Location',
                type: 'select',
                required: true,
                emptyLabel: 'Pick',
                options: options(locations, row => row.name)
              },
              {
                name: 'ownerUserId',
                label: 'Owner',
                type: 'select',
                options: options(members, row => row.name),
                emptyLabel: 'None'
              },
              { name: 'description', label: 'Description', type: 'textarea' }
            ]}
          />
        </Section>
      ) : null}
    </div>
  )
}

export default ProgramsPage
