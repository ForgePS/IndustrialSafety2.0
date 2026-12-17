import type { Metadata } from 'next'
import Link from 'next/link'

import { ChemicalForm } from '@/components/sanitation/CleaningForms'
import { SanitationHeader, SanitationTabs } from '@/components/sanitation/SanitationBits'
import { listAreas } from '@/lib/forgeSanitation'
import { catalogChoices, listSanitationChemicals } from '@/lib/forgeSanitationCleaning'
import { CHEMICAL_PURPOSES } from '@/lib/forgeSanitationRules'
import { sanitationPage } from '@/lib/forgeSanitationServer'

export const metadata: Metadata = { title: 'Sanitation chemicals' }

/** Port slice 30b: chemicals approved in Chemical Safety that are used for sanitation, with how they are used. */
const ChemicalsPage = async () => {
  const page = await sanitationPage()

  const [rows, catalog, areas] = await Promise.all([
    listSanitationChemicals(page.organizationId),
    page.rights.manage ? catalogChoices(page.organizationId) : [],
    listAreas(page.organizationId, page.grant)
  ])

  const areaNames = new Map(areas.map(area => [area.id, area.name]))

  return (
    <div className='flex flex-col gap-6'>
      <SanitationHeader title='Sanitation chemicals' description='Cleaners and sanitizers approved in Chemical Safety, with concentration, contact time and where they may be used.' />
      <SanitationTabs active='chemicals' />
      {rows.length ? (
        <div className='overflow-x-auto rounded-md border'>
          <table className='w-full text-sm' data-chemicals>
            <thead className='bg-muted/50 text-left'>
              <tr>
                <th className='p-2'>Chemical</th>
                <th className='p-2'>Purpose</th>
                <th className='p-2'>Concentration</th>
                <th className='p-2'>Contact time</th>
                <th className='p-2'>Food contact</th>
                <th className='p-2'>Kept out of</th>
                <th className='p-2'></th>
              </tr>
            </thead>
            <tbody>
              {rows.map(row => (
                <tr key={row.id} className='border-t' data-chemical-row={row.product_name}>
                  <td className='p-2'>
                    <Link href={'/chemicals/' + row.chemical_id} className='text-primary hover:underline'>
                      {row.product_name}
                    </Link>
                    {row.manufacturer ? <span className='text-textSecondary'> · {row.manufacturer}</span> : null}
                    {row.catalog_status !== 'approved' ? <span className='text-destructive'> · {row.catalog_status} in Chemical Safety</span> : null}
                  </td>
                  <td className='p-2'>{CHEMICAL_PURPOSES[row.purpose as keyof typeof CHEMICAL_PURPOSES] || row.purpose}</td>
                  <td className='p-2'>{row.concentration}</td>
                  <td className='p-2'>{row.contact_time}</td>
                  <td className='p-2'>{row.food_contact_approved ? 'Approved' : 'No'}</td>
                  <td className='p-2'>{row.restricted_area_ids.map(id => areaNames.get(id)).filter(Boolean).join(', ')}</td>
                  <td className='p-2'>
                    {page.rights.manage ? (
                      <Link href={'/sanitation/chemicals/' + row.id + '/edit'} className='text-primary hover:underline'>
                        Edit
                      </Link>
                    ) : null}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <p className='text-textSecondary'>No chemicals are on the sanitation list yet.</p>
      )}
      {page.rights.manage ? (
        <section className='flex flex-col gap-3'>
          <h2 className='text-lg font-semibold'>Add a chemical</h2>
          {catalog.length ? (
            <ChemicalForm
              id={null}
              initial={{ chemical_id: '', purpose: 'cleaner', concentration: '', application_method: '', contact_time: '', food_contact_approved: false, restricted_area_ids: [], notes: '' }}
              catalog={catalog.map(item => ({ id: item.id, name: `${item.product_name}${item.manufacturer ? ' (' + item.manufacturer + ')' : ''}` }))}
              areas={areas.map(area => ({ id: area.id, name: area.name }))}
            />
          ) : (
            <p className='text-textSecondary text-sm'>
              Every approved chemical is already listed. Request and approve new ones in{' '}
              <Link href='/chemicals' className='text-primary hover:underline'>
                Chemical Safety
              </Link>
              .
            </p>
          )}
        </section>
      ) : null}
    </div>
  )
}

export default ChemicalsPage
