import type { Metadata } from 'next'
import Link from 'next/link'
import { redirect } from 'next/navigation'
import { Card, CardContent, CardHeader, CardTitle } from '@repo/ui/components/ui/card'

import { SeedTemplateButton } from '@/components/manufacturing/MfgActionButtons'
import { MfgTabs } from '@/components/manufacturing/MfgBadges'
import MfgSettingsForm from '@/components/manufacturing/MfgSettingsForm'
import { loadMfgSettings, mfgPage, mfgTemplate } from '@/lib/forgeManufacturingServer'

export const metadata: Metadata = { title: 'Manufacturing settings' }

/** Port slice 25: startup check and crew training rules, review intervals, reminders and the walkthrough template (company-wide manufacturing.manage). */
const MfgSettingsPage = async () => {
  const page = await mfgPage()

  if (!page.canSettings) redirect('/manufacturing')
  const [settings, template] = await Promise.all([loadMfgSettings(page.organizationId), mfgTemplate(page.organizationId)])

  return (
    <div className='flex flex-col gap-6'>
      <div>
        <h1 className='text-textPrimary text-3xl font-bold'>Manufacturing settings</h1>
        <p className='text-textSecondary mt-2'>These apply to every location in the company.</p>
      </div>
      <MfgTabs active='settings' canManage />
      <Card>
        <CardContent className='pt-6'>
          <MfgSettingsForm initial={settings} />
        </CardContent>
      </Card>
      <Card data-settings-templates>
        <CardHeader>
          <CardTitle className='text-lg'>Production line walkthrough</CardTitle>
        </CardHeader>
        <CardContent className='flex flex-col gap-3 text-sm'>
          <p className='text-textSecondary'>A periodic walkthrough of a line: guarding, emergency stops, energy control, ergonomics, chemicals, housekeeping, electrical and exits. It is added to Inspections, where you can edit it.</p>
          {template ? (
            <p data-mfg-template={template.template_key}>
              {template.name}
              {template.is_active ? '' : ' (inactive)'}
            </p>
          ) : null}
          <div>
            <SeedTemplateButton seeded={Boolean(template)} />
          </div>
          <Link href='/inspections/templates' className='text-primary hover:underline'>
            Inspection templates
          </Link>
        </CardContent>
      </Card>
    </div>
  )
}

export default MfgSettingsPage
