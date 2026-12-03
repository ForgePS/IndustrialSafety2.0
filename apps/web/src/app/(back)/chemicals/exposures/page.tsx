import type { Metadata } from 'next'
import Link from 'next/link'
import { redirect } from 'next/navigation'
import { Button } from '@repo/ui/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@repo/ui/components/ui/card'

import { OpenExposureCapaButton } from '@/components/chemicals/ChemicalActionButtons'
import { ExposureBadge } from '@/components/chemicals/ChemicalBadges'
import ChemicalTabs from '@/components/chemicals/ChemicalTabs'
import ExposureForm from '@/components/chemicals/ExposureForm'
import {
  capaSummaries,
  chemicalRights,
  companyLocations,
  companyPersonnel,
  companyTimeZone,
  covers,
  eitherGrant,
  listChemicals,
  listExposures,
  componentsByChemical,
  locationNames,
  locationsIn
} from '@/lib/forgeChemicalAccess'
import { EXPOSURE_RESULT_LABELS, EXPOSURE_UNITS, exposureResult, formatDate, LIMIT_TYPES, percentOfLimit, SAMPLE_TYPES, todayIn } from '@/lib/forgeChemicalRules'
import { requireTenantPermission } from '@/lib/forgeTenantAuth'

export const metadata: Metadata = { title: 'Exposure monitoring' }

/**
 * Port slice 22: exposure monitoring records (1910.1020): samples against the PEL or TLV, over-limit and action-level
 * results, and a corrective action for a sample. chemicals.approve or chemicals.manage, at their locations.
 */
const ExposuresPage = async ({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) => {
  const context = await requireTenantPermission('chemicals.view')
  const organizationId = context.activeOrganization.id
  const rights = await chemicalRights(organizationId, context.user.id, context.access)
  const monitor = eitherGrant(rights.approve, rights.manage)

  if (!monitor) redirect('/chemicals')

  const query = await searchParams
  const one = (key: string) => (typeof query[key] === 'string' ? (query[key] as string) : '')
  const result = one('result') in EXPOSURE_RESULT_LABELS ? one('result') : ''

  const [exposures, chemicals, people, allLocations, locations, timeZone] = await Promise.all([
    listExposures({ organizationId, grant: monitor }),
    listChemicals(organizationId),
    companyPersonnel(organizationId),
    companyLocations(organizationId),
    locationNames(organizationId),
    companyTimeZone(organizationId)
  ])

  const chemicalId = chemicals.some(item => item.id === one('chemical')) ? one('chemical') : ''
  const byChemical = new Map(chemicals.map(item => [item.id, item]))
  const choosable = chemicals.filter(item => item.status !== 'rejected')
  const components = await componentsByChemical(organizationId, choosable.map(item => item.id))
  const today = todayIn(timeZone)
  const capas = await capaSummaries(organizationId, exposures.map(row => row.capa_id))
  const names = new Map(people.map(person => [person.id, person.name]))
  const rows = exposures.filter(row => (!chemicalId || row.chemical_id === chemicalId) && (!result || exposureResult(row.result, row.limit_value) === result))
  const field = 'bg-background rounded-md border px-3 py-2 text-sm'

  return (
    <div className='flex flex-col gap-6'>
      <div>
        <h1 className='text-textPrimary text-3xl font-bold'>Exposure monitoring</h1>
        <p className='text-textSecondary mt-2'>Air sampling results against the OSHA PEL or ACGIH TLV. The action level is half the limit. Records are kept and can&apos;t be changed.</p>
      </div>
      <ChemicalTabs active='exposures' canManage={Boolean(rights.manage)} canMonitor />

      <Card>
        <CardHeader className='pb-2'>
          <CardTitle className='text-base'>Record a sample</CardTitle>
        </CardHeader>
        <CardContent>
          <ExposureForm
            chemicals={choosable.map(item => ({ id: item.id, name: `${item.chemical_number} ${item.product_name}`, components: (components.get(item.id) || []).map(row => ({ name: row.name, osha_pel: row.osha_pel, acgih_tlv: row.acgih_tlv })) }))}
            people={people.map(person => ({ id: person.id, name: person.name + (person.employeeNumber ? ` (${person.employeeNumber})` : '') }))}
            locations={locationsIn(monitor, allLocations)}
            today={today}
            initialChemicalId={chemicalId}
          />
        </CardContent>
      </Card>

      <form method='get' className='flex flex-wrap items-end gap-2' data-exposure-filters>
        <label className='flex flex-col gap-1 text-xs font-medium'>
          Chemical
          <select name='chemical' defaultValue={chemicalId} className={field}>
            <option value=''>All</option>
            {chemicals.map(item => (
              <option key={item.id} value={item.id}>
                {item.chemical_number} {item.product_name}
              </option>
            ))}
          </select>
        </label>
        <label className='flex flex-col gap-1 text-xs font-medium'>
          Result
          <select name='result' defaultValue={result} className={field}>
            <option value=''>Any</option>
            {Object.entries(EXPOSURE_RESULT_LABELS).map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </select>
        </label>
        <Button type='submit' variant='outline' size='sm'>
          Filter
        </Button>
      </form>

      {rows.length ? (
        <Card>
          <CardContent className='overflow-x-auto p-0'>
            <table className='w-full border-collapse text-sm' data-exposure-list>
              <thead>
                <tr className='border-b text-left'>
                  <th className='px-4 py-2 font-semibold'>Sampled</th>
                  <th className='px-4 py-2 font-semibold'>Chemical</th>
                  <th className='px-4 py-2 font-semibold'>Who / where</th>
                  <th className='px-4 py-2 font-semibold'>Result</th>
                  <th className='px-4 py-2 font-semibold'>Standing</th>
                  <th className='px-4 py-2 font-semibold'>Corrective action</th>
                </tr>
              </thead>
              <tbody>
                {rows.map(row => {
                  const chemical = byChemical.get(row.chemical_id)
                  const capa = row.capa_id ? capas.get(row.capa_id) : null

                  return (
                    <tr key={row.id} className='border-b align-top last:border-0' data-exposure-row={row.id}>
                      <td className='px-4 py-2'>
                        {formatDate(row.sampled_on)}
                        {row.duration_minutes ? <p className='text-textSecondary text-xs'>{row.duration_minutes} min</p> : null}
                      </td>
                      <td className='px-4 py-2'>
                        {chemical ? (
                          <Link href={'/chemicals/' + chemical.id} className='text-primary hover:underline'>
                            {chemical.product_name}
                          </Link>
                        ) : (
                          'Chemical'
                        )}
                        {row.component_name ? <p className='text-textSecondary text-xs'>{row.component_name}</p> : null}
                      </td>
                      <td className='px-4 py-2'>
                        {row.personnel_id ? names.get(row.personnel_id) || 'Person' : SAMPLE_TYPES[row.sample_type]}
                        <p className='text-textSecondary text-xs'>
                          {locations.get(row.location_id || '') || ''}
                          {row.task ? ` · ${row.task}` : ''}
                        </p>
                      </td>
                      <td className='px-4 py-2' data-exposure-value>
                        {row.result} {EXPOSURE_UNITS[row.unit] || row.unit} vs {row.limit_value} ({LIMIT_TYPES[row.limit_type] || row.limit_type})
                        <p className='text-textSecondary text-xs'>{percentOfLimit(row.result, row.limit_value)}% of the limit</p>
                      </td>
                      <td className='px-4 py-2'>
                        <ExposureBadge result={row.result} limit={row.limit_value} />
                      </td>
                      <td className='px-4 py-2'>
                        {capa ? (
                          <Link href={'/corrective-actions/' + capa.id} className='text-primary text-xs hover:underline' data-exposure-capa>
                            {capa.action_number} ({capa.status.replace(/_/g, ' ')})
                          </Link>
                        ) : row.action_level && covers(monitor, row.location_id) ? (
                          <OpenExposureCapaButton
                            exposureId={row.id}
                            defaultTitle={`Reduce exposure to ${row.component_name || chemical?.product_name || 'the chemical'}`}
                            people={people.map(person => ({ id: person.id, name: person.name }))}
                            today={today}
                          />
                        ) : (
                          <span className='text-textSecondary text-xs'>—</span>
                        )}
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
          <CardContent className='text-textSecondary p-6 text-center text-sm'>No exposure samples match.</CardContent>
        </Card>
      )}
    </div>
  )
}

export default ExposuresPage
