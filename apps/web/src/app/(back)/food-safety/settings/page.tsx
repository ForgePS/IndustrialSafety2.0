import type { Metadata } from 'next'

import { saveSettings } from '@/app/(back)/food-safety/actions'
import FoodForm from '@/components/food-safety/FoodForm'
import { FoodHeader, Section } from '@/components/food-safety/ui'
import { foodPage, loadSettings } from '@/lib/forgeFoodSafety'

export const metadata: Metadata = { title: 'Food safety settings' }

/** Slice 16: company-wide Food Safety settings. */
const SettingsPage = async () => {
  const { organizationId, rights } = await foodPage('food_safety.settings')
  const settings = await loadSettings(organizationId)

  return (
    <div className='flex flex-col gap-6'>
      <FoodHeader title='Food safety settings' current='settings' rights={rights} />
      <Section title='Settings'>
        <FoodForm
          name='settings'
          action={saveSettings}
          initial={Object.fromEntries(Object.entries(settings).map(([key, value]) => [key, String(value)]))}
          fields={[
            {
              name: 'recordsReviewDays',
              label: 'Records review within (working days)',
              type: 'number',
              required: true,
              help: '21 CFR 117.165 allows at most 7.'
            },
            {
              name: 'monitoringGraceMinutes',
              label: 'Monitoring grace (minutes)',
              type: 'number',
              required: true,
              help: 'How late a reading can be before it shows overdue.'
            },
            { name: 'warningDays', label: 'Warning window (days)', type: 'number', required: true },
            { name: 'mockRecallTargetMinutes', label: 'Mock recall target (minutes)', type: 'number', required: true },
            { name: 'supplierReviewMonths', label: 'Supplier review every (months)', type: 'number', required: true },
            {
              name: 'reanalysisMonths',
              label: 'Plan reanalysis every (months)',
              type: 'number',
              required: true,
              help: '21 CFR 117.170 requires at least every 36 months.'
            }
          ]}
        />
      </Section>
    </div>
  )
}

export default SettingsPage
