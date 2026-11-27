import type { Metadata } from 'next'
import Link from 'next/link'

import PrintButton from '@/components/common/PrintButton'
import { chemicalRights, companyLocations, companyTimeZone, locationsIn, viewGrant } from '@/lib/forgeChemicalAccess'
import { formatDate, todayIn } from '@/lib/forgeChemicalRules'
import { requireTenantPermission } from '@/lib/forgeTenantAuth'

import { hazcomRows } from '../hazcomRows'

export const metadata: Metadata = { title: 'HazCom chemical list' }

const PRINT_CSS = `@page { size: letter landscape; margin: 0.4in; }
@media print {
  body * { visibility: hidden !important; }
  [data-hazcom-print], [data-hazcom-print] * { visibility: visible !important; }
  [data-hazcom-print] { position: absolute; inset: 0 auto auto 0; width: 100%; color: #111827; background: #fff; font-size: 9pt; }
  [data-print-hide] { display: none !important; }
  [data-hazcom-print] section { break-inside: avoid-page; }
}
[data-hazcom-print] table { width: 100%; border-collapse: collapse; }
[data-hazcom-print] th, [data-hazcom-print] td { border: 1px solid #9ca3af; padding: 3px 6px; text-align: left; vertical-align: top; }`

/**
 * Port slice 22: the hazardous chemical list for the written HazCom program (1910.1200(e)(1)(i)), per location: the
 * product identifier as on the SDS, manufacturer, signal word, hazards, where it is stored, how much, and the SDS revision.
 */
const HazcomListPage = async ({ searchParams }: { searchParams: Promise<{ location?: string }> }) => {
  const { location } = await searchParams
  const context = await requireTenantPermission('chemicals.view')
  const organizationId = context.activeOrganization.id
  const rights = await chemicalRights(organizationId, context.user.id, context.access)
  const grant = viewGrant(rights)
  const [allLocations, timeZone] = await Promise.all([companyLocations(organizationId), companyTimeZone(organizationId)])
  const locations = locationsIn(grant, allLocations)
  const chosen = locations.filter(item => !location || item.id === location)
  const rows = await hazcomRows(organizationId, grant, chosen.length === 1 ? chosen[0].id : null)
  const today = todayIn(timeZone)

  return (
    <div className='flex flex-col gap-4'>
      <style>{PRINT_CSS}</style>
      <div className='flex flex-wrap items-center gap-3' data-print-hide>
        <Link href='/chemicals/inventory' className='text-primary text-sm hover:underline'>
          ← Inventory
        </Link>
        <PrintButton />
        <form method='get' className='flex items-center gap-2 text-sm'>
          <select name='location' defaultValue={location || ''} className='bg-background rounded-md border px-3 py-2 text-sm'>
            <option value=''>Every location</option>
            {locations.map(item => (
              <option key={item.id} value={item.id}>
                {item.name}
              </option>
            ))}
          </select>
          <button type='submit' className='text-primary underline'>
            Show
          </button>
        </form>
      </div>
      <div data-hazcom-print>
        <h1 className='text-2xl font-bold'>Hazardous chemical list</h1>
        <p className='text-sm'>
          {context.activeOrganization.name} · as of {formatDate(today)} · OSHA 1910.1200(e)(1)(i). Safety data sheets are kept for every chemical listed and are available to employees in their
          work area.
        </p>
        {chosen.map(item => {
          const here = rows.filter(row => row.locationId === item.id)

          return (
            <section key={item.id} className='mt-4' data-hazcom-location={item.name}>
              <h2 className='text-lg font-semibold'>{item.name}</h2>
              {here.length ? (
                <table>
                  <thead>
                    <tr>
                      <th>Product</th>
                      <th>Manufacturer</th>
                      <th>Signal word</th>
                      <th>Hazards</th>
                      <th>Area</th>
                      <th>Quantity</th>
                      <th>SDS revision</th>
                    </tr>
                  </thead>
                  <tbody>
                    {here.map(row => (
                      <tr key={row.chemicalId + row.area} data-hazcom-row={row.productName}>
                        <td>
                          {row.productName}
                          <br />
                          <span style={{ fontSize: '0.85em', color: '#4b5563' }}>{row.chemicalNumber}</span>
                        </td>
                        <td>{row.manufacturer}</td>
                        <td>{row.signalWord}</td>
                        <td>
                          {row.hazards}
                          {row.pictograms ? <div style={{ fontSize: '0.85em', color: '#4b5563' }}>{row.pictograms}</div> : null}
                        </td>
                        <td>
                          {row.area}
                          <div style={{ fontSize: '0.85em', color: '#4b5563' }}>{row.storage}</div>
                        </td>
                        <td>
                          {row.containers} container{row.containers === 1 ? '' : 's'}, {row.quantity}
                        </td>
                        <td>{row.sdsRevision ? formatDate(row.sdsRevision) : 'NONE ON FILE'}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              ) : (
                <p className='text-sm'>No hazardous chemicals in use.</p>
              )}
            </section>
          )
        })}
      </div>
    </div>
  )
}

export default HazcomListPage
