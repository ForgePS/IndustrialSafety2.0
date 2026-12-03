import type { Tier2Row } from '@/lib/forgeChemicalAccess'

import { lb, rangeText, stateText, storageText } from './data'

/** Port slice 22c: the Tier II rows (one per chemical) for the report page and its print view. */
const Tier2Table = ({ rows, printable = false }: { rows: Tier2Row[]; printable?: boolean }) => (
  <table className={printable ? '' : 'w-full border-collapse text-sm'} data-tier2-table>
    <thead>
      <tr className={printable ? '' : 'border-b text-left'}>
        <th className='px-3 py-2 font-semibold'>Chemical</th>
        <th className='px-3 py-2 font-semibold'>State</th>
        <th className='px-3 py-2 font-semibold'>Maximum on hand</th>
        <th className='px-3 py-2 font-semibold'>Average daily</th>
        <th className='px-3 py-2 font-semibold'>Days</th>
        <th className='px-3 py-2 font-semibold'>Threshold</th>
        <th className='px-3 py-2 font-semibold'>Hazard categories</th>
        <th className='px-3 py-2 font-semibold'>Storage</th>
      </tr>
    </thead>
    <tbody>
      {rows.map(row => (
        <tr key={row.chemical_id} className={printable ? '' : 'border-b align-top last:border-0'} data-tier2-row={row.product_name} data-tier2-over={row.over_threshold ? 'yes' : 'no'}>
          <td className='px-3 py-2'>
            <span className='font-medium'>{row.product_name}</span>
            <div className='text-textSecondary text-xs'>
              {row.chemical_number}
              {row.manufacturer ? ` · ${row.manufacturer}` : ''}
              {row.cas_numbers.length ? ` · CAS ${row.cas_numbers.join(', ')}` : ''}
            </div>
            {row.ehs ? (
              <div className='text-error text-xs font-semibold' data-tier2-ehs>
                Extremely hazardous substance{row.ehs_cas.length ? ` (CAS ${row.ehs_cas.join(', ')})` : ''}
                {row.ehs_max_lb !== null && row.ehs_max_lb !== row.max_lb ? ` · EHS share ${lb(row.ehs_max_lb)}` : ''}
              </div>
            ) : null}
            {row.skipped.map(note => (
              <div key={note} className='text-warning text-xs' data-tier2-skipped>
                {note}
              </div>
            ))}
          </td>
          <td className='px-3 py-2'>{stateText(row.physical_state)}</td>
          <td className='px-3 py-2' data-tier2-max>
            {lb(row.max_lb)}
            <div className='text-textSecondary text-xs' data-tier2-max-code={row.max_code}>
              Range {rangeText(row.max_code)}
            </div>
          </td>
          <td className='px-3 py-2' data-tier2-avg>
            {lb(row.avg_lb)}
            <div className='text-textSecondary text-xs' data-tier2-avg-code={row.avg_code}>
              Range {rangeText(row.avg_code)}
            </div>
          </td>
          <td className='px-3 py-2'>{row.days_on_site}</td>
          <td className='px-3 py-2' data-tier2-threshold={row.threshold_lb}>
            {lb(row.threshold_lb)}
            <div className={'text-xs ' + (row.over_threshold ? 'text-error font-semibold' : 'text-textSecondary')}>{row.over_threshold ? 'Report' : 'Under the threshold'}</div>
          </td>
          <td className='px-3 py-2 text-xs'>{row.hazard_categories.length ? row.hazard_categories.join('; ') : 'None marked'}</td>
          <td className='px-3 py-2 text-xs'>{storageText(row.storage)}</td>
        </tr>
      ))}
    </tbody>
  </table>
)

export default Tier2Table
