import type { Metadata } from 'next'
import { Card, CardContent, CardHeader, CardTitle } from '@repo/ui/components/ui/card'

import { ProfileForm } from '@/components/sanitation/SetupForms'
import { SanitationHeader, SanitationTabs } from '@/components/sanitation/SanitationBits'
import { companyLocations, covers, locationsIn, profilesFor } from '@/lib/forgeSanitation'
import { sanitationPage } from '@/lib/forgeSanitationServer'

export const metadata: Metadata = { title: 'Sanitation facility profiles' }

/** Port slice 30a: each location's facility profile: kind of facility, frameworks, and its dust action level. */
const SettingsPage = async () => {
  const page = await sanitationPage()
  const locations = locationsIn(page.grant, await companyLocations(page.organizationId))
  const profiles = await profilesFor(page.organizationId, locations.map(location => location.id))

  return (
    <div className='flex flex-col gap-6'>
      <SanitationHeader title='Facility profiles' description='What kind of facility each location is, the frameworks it follows, and its dust action level.' />
      <SanitationTabs active='settings' />
      {locations.map(location => {
        const profile = profiles.get(location.id)!

        return (
          <Card key={location.id} data-profile-location={location.name}>
            <CardHeader>
              <CardTitle className='text-lg'>{location.name}</CardTitle>
            </CardHeader>
            <CardContent>
              <ProfileForm
                locationId={location.id}
                canManage={covers(page.rights.manage, location.id)}
                initial={{
                  facility_types: profile.facility_types || [],
                  frameworks: profile.frameworks || [],
                  dust_threshold_in: String(profile.dust_threshold_in),
                  dust_unit: profile.dust_unit,
                  independent_verification: profile.independent_verification,
                  notes: profile.notes || ''
                }}
              />
            </CardContent>
          </Card>
        )
      })}
    </div>
  )
}

export default SettingsPage
