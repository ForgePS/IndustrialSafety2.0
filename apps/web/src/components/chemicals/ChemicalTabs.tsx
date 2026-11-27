import Link from 'next/link'

/** Port slice 22: tabs for the Chemical Safety section. */
const TABS = [
  { key: 'overview', label: 'Overview', href: '/chemicals' },
  { key: 'catalog', label: 'Chemicals', href: '/chemicals/list' },
  { key: 'inventory', label: 'Inventory', href: '/chemicals/inventory' },
  { key: 'reports', label: 'Tier II', href: '/chemicals/reports/tier2' },
  { key: 'exposures', label: 'Exposure Monitoring', href: '/chemicals/exposures', monitor: true },
  { key: 'settings', label: 'Settings', href: '/chemicals/settings', manage: true }
]

const ChemicalTabs = ({ active, canManage, canMonitor }: { active: string; canManage: boolean; canMonitor: boolean }) => (
  <nav aria-label='Chemical Safety' className='flex flex-wrap gap-1 border-b print:hidden' data-chemical-tabs>
    {TABS.filter(tab => (!tab.manage || canManage) && (!tab.monitor || canMonitor)).map(tab => (
      <Link
        key={tab.key}
        href={tab.href}
        aria-current={active === tab.key ? 'page' : undefined}
        data-chemical-tab={tab.key}
        className={
          '-mb-px border-b-2 px-3 py-2 text-sm font-medium ' +
          (active === tab.key ? 'border-primary text-primary' : 'text-textSecondary hover:text-textPrimary border-transparent')
        }
      >
        {tab.label}
      </Link>
    ))}
  </nav>
)

export default ChemicalTabs
