import type { Metadata } from 'next'
import Link from 'next/link'
import { redirect } from 'next/navigation'
import { Badge } from '@repo/ui/components/ui/badge'
import { Button } from '@repo/ui/components/ui/button'
import { Card, CardContent } from '@repo/ui/components/ui/card'

import CraneTabs from '@/components/cranes/CraneTabs'
import { companyLocations, craneRights, listQualifications, viewGrant } from '@/lib/forgeCraneAccess'
import { CREW_STANDING_FILTERS, crewStandings, matchesCrewStanding } from '@/lib/forgeCraneCrew'
import type { CrewRole } from '@/lib/forgeCraneRules'
import { BASIS_LABELS, CRANE_TYPES, formatDate, QUALIFICATION_STANDING_LABELS, qualificationTone, ROLE_LABELS } from '@/lib/forgeCraneRules'
import { requireTenantPermission } from '@/lib/forgeTenantAuth'

export const metadata: Metadata = { title: 'Qualified crane crew' }

/** Port slice 20: crane operators, riggers and signal persons with their standing, filtered by role, standing, location and text. */
const CrewListPage = async ({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) => {
  const context = await requireTenantPermission('cranes.view')
  const organizationId = context.activeOrganization.id
  const rights = await craneRights(organizationId, context.user.id, context.access)

  if (!viewGrant(rights)) redirect('/dashboard')

  const query = await searchParams
  const one = (key: string) => (typeof query[key] === 'string' ? (query[key] as string) : '')
  const roleFilter = one('role') in ROLE_LABELS ? one('role') : ''
  const standingFilter = one('standing') in CREW_STANDING_FILTERS ? one('standing') : ''
  const locationId = one('location')
  const search = one('q').trim().toLowerCase()

  const [qualifications, locations] = await Promise.all([listQualifications({ organizationId, rights, role: roleFilter || undefined }), companyLocations(organizationId)])
  const { standings, settings } = await crewStandings(organizationId, qualifications)
  const names = new Map(locations.map(location => [location.id, location.name]))

  const rows = qualifications.filter(
    row =>
      matchesCrewStanding(standings.get(row.id) || 'none', standingFilter) &&
      (!locationId || row.person.locationId === locationId) &&
      (!search || `${row.person.name} ${row.person.employeeNumber || ''} ${row.certifying_body || ''} ${row.certificate_number || ''} ${row.evaluator_name || ''}`.toLowerCase().includes(search))
  )

  const field = 'bg-background rounded-md border px-3 py-2 text-sm'

  return (
    <div className='flex flex-col gap-6'>
      <div className='flex flex-wrap items-start justify-between gap-4'>
        <div>
          <h1 className='text-textPrimary text-3xl font-bold'>Qualified crew</h1>
          <p className='text-textSecondary mt-2'>
            Crane operators, riggers and signal persons, certified by an accredited body or qualified by the employer. Employer qualifications last{' '}
            {settings.employer_qualification_months} months; reminders go out {settings.expiry_notice_days} days ahead.
          </p>
        </div>
        {rights.qualify ? (
          <Button asChild>
            <Link href='/cranes/crew/new' data-qualify-crew>
              Qualify someone
            </Link>
          </Button>
        ) : null}
      </div>
      <CraneTabs active='crew' canManage={Boolean(rights.manage)} />
      <form method='get' className='flex flex-wrap items-end gap-2' data-crew-filters>
        <label className='flex flex-col gap-1 text-xs font-medium'>
          Role
          <select name='role' defaultValue={roleFilter} className={field}>
            <option value=''>All</option>
            {(Object.keys(ROLE_LABELS) as CrewRole[]).map(role => (
              <option key={role} value={role}>
                {ROLE_LABELS[role]}
              </option>
            ))}
          </select>
        </label>
        <label className='flex flex-col gap-1 text-xs font-medium'>
          Standing
          <select name='standing' defaultValue={standingFilter} className={field}>
            <option value=''>All</option>
            {Object.entries(CREW_STANDING_FILTERS).map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </select>
        </label>
        <label className='flex flex-col gap-1 text-xs font-medium'>
          Location
          <select name='location' defaultValue={locationId} className={field}>
            <option value=''>All</option>
            {locations.map(item => (
              <option key={item.id} value={item.id}>
                {item.name}
              </option>
            ))}
          </select>
        </label>
        <label className='flex flex-col gap-1 text-xs font-medium'>
          Search
          <input name='q' defaultValue={one('q')} placeholder='Name, employee # or certificate' className={field} />
        </label>
        <Button type='submit' variant='outline' size='sm'>
          Filter
        </Button>
      </form>
      {rows.length ? (
        <Card>
          <CardContent className='overflow-x-auto p-0'>
            <table className='w-full border-collapse text-sm' data-crew-list>
              <thead>
                <tr className='border-b text-left'>
                  <th className='px-4 py-2 font-semibold'>Person</th>
                  <th className='px-4 py-2 font-semibold'>Role</th>
                  <th className='px-4 py-2 font-semibold'>Crane types</th>
                  <th className='px-4 py-2 font-semibold'>Basis</th>
                  <th className='px-4 py-2 font-semibold'>Location</th>
                  <th className='px-4 py-2 font-semibold'>Expires</th>
                  <th className='px-4 py-2 font-semibold'>Standing</th>
                </tr>
              </thead>
              <tbody>
                {rows.map(row => {
                  const standing = standings.get(row.id) || 'none'

                  return (
                    <tr key={row.id} className='border-b last:border-0' data-crew-row={`${row.person.name}|${row.role}`}>
                      <td className='px-4 py-2'>
                        <Link href={`/cranes/crew/${row.id}`} className='text-primary font-medium hover:underline'>
                          {row.person.name}
                        </Link>
                        {row.person.employeeNumber ? <span className='text-textSecondary block text-xs'>{row.person.employeeNumber}</span> : null}
                      </td>
                      <td className='px-4 py-2'>{ROLE_LABELS[row.role]}</td>
                      <td className='px-4 py-2'>{(row.crane_types || []).map(type => CRANE_TYPES[type] || type).join(', ')}</td>
                      <td className='px-4 py-2'>{row.basis === 'certification' ? row.certifying_body || BASIS_LABELS.certification : 'Employer'}</td>
                      <td className='px-4 py-2'>{names.get(row.person.locationId || '') || 'No location'}</td>
                      <td className='px-4 py-2'>{formatDate(row.expires_on)}</td>
                      <td className='px-4 py-2'>
                        <Badge variant={qualificationTone(standing)} data-crew-standing={standing}>
                          {QUALIFICATION_STANDING_LABELS[standing]}
                        </Badge>
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </CardContent>
        </Card>
      ) : (
        <Card>
          <CardContent className='text-textSecondary p-6 text-center text-sm'>{qualifications.length ? 'No one matches.' : 'No one is qualified yet.'}</CardContent>
        </Card>
      )}
    </div>
  )
}

export default CrewListPage
