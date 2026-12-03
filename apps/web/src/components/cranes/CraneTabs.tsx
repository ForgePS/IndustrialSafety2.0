import Link from 'next/link'

/** Port slice 20: tabs for the Cranes & Rigging section. */
const TABS = [
  { key: 'overview', label: 'Overview', href: '/cranes' },
  { key: 'cranes', label: 'Cranes', href: '/cranes/list' },
  { key: 'inspections', label: 'Inspections', href: '/cranes/inspections' },
  { key: 'defects', label: 'Defects', href: '/cranes/defects' },
  { key: 'rigging', label: 'Rigging', href: '/cranes/rigging' },
  { key: 'lifts', label: 'Lift Plans', href: '/cranes/lifts' },
  { key: 'crew', label: 'Qualified Crew', href: '/cranes/crew' },
  { key: 'settings', label: 'Settings', href: '/cranes/settings', manage: true }
]

const CraneTabs = ({ active, canManage }: { active: string; canManage: boolean }) => (
  <nav aria-label='Cranes & Rigging' className='flex flex-wrap gap-1 border-b print:hidden'>
    {TABS.filter(tab => !tab.manage || canManage).map(tab => (
      <Link
        key={tab.key}
        href={tab.href}
        aria-current={active === tab.key ? 'page' : undefined}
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

export default CraneTabs
