import type { Metadata } from 'next'

import { saveChange } from '@/app/(back)/food-safety/actions'
import FoodForm from '@/components/food-safety/FoodForm'
import { FoodHeader, Section } from '@/components/food-safety/ui'
import { foodLocations, foodPage, listPlans, options } from '@/lib/forgeFoodSafety'
import { CHANGE_TYPES, IMPACT_LEVELS } from '@/lib/forgeFoodSafetyRules'

export const metadata: Metadata = { title: 'Request a change' }

/** Slice 16: draft a management-of-change request. */
const NewChangePage = async ({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) => {
  const { organizationId, rights } = await foodPage('food_safety.manage')
  const query = await searchParams

  const [locations, plans] = await Promise.all([
    foodLocations(organizationId, rights.manage),
    listPlans(organizationId, { ...rights, view: rights.manage })
  ])

  const approved = plans.filter((plan: any) => plan.status === 'approved')
  const preset = approved.find((plan: any) => plan.id === query.plan)

  return (
    <div className='flex flex-col gap-6'>
      <FoodHeader title='Request a change' current='changes' rights={rights} />
      <Section title='Change'>
        <FoodForm
          name='change'
          action={saveChange}
          submitLabel='Save draft'
          initial={
            preset
              ? { planId: preset.id, locationId: preset.location_id, requiresPlanRevision: true, impact: 'high' }
              : { impact: 'low' }
          }
          fields={[
            { name: 'title', label: 'Title', required: true, maxLength: 200 },
            {
              name: 'changeType',
              label: 'Type of change',
              type: 'select',
              required: true,
              emptyLabel: 'Pick',
              options: CHANGE_TYPES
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
              name: 'planId',
              label: 'Food safety plan affected',
              type: 'select',
              options: options(approved, row => `${row.plan_number} v${row.version} ${row.title}`),
              emptyLabel: 'None'
            },
            { name: 'impact', label: 'Food safety impact', type: 'select', required: true, options: IMPACT_LEVELS },
            { name: 'targetDate', label: 'Target date', type: 'date' },
            {
              name: 'requiresPlanRevision',
              label: 'The food safety plan must be revised (new version)',
              type: 'checkbox',
              wide: true
            },
            { name: 'temporary', label: 'Temporary change', type: 'checkbox' },
            { name: 'expiresOn', label: 'Temporary until', type: 'date' },
            { name: 'description', label: 'What changes', type: 'textarea', required: true },
            { name: 'reason', label: 'Why', type: 'textarea', required: true },
            {
              name: 'riskAssessment',
              label: 'Hazard / risk assessment',
              type: 'textarea',
              help: 'Required for high impact: new hazards, allergens, effect on CCPs and limits, validation needed.'
            }
          ]}
        />
      </Section>
    </div>
  )
}

export default NewChangePage
