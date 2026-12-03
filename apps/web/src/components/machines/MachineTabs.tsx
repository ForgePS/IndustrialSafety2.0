import Link from 'next/link'

/** Port slice 21: tabs for the Machine Safety section. */
const TABS = [
  { key: 'overview', label: 'Overview', href: '/machines' },
  { key: 'machines', label: 'Machines', href: '/machines/list' },
  { key: 'inspections', label: 'Inspections', href: '/machines/inspections' },
  { key: 'defects', label: 'Defects', href: '/machines/defects' },
  { key: 'assessments', label: 'Risk Assessments', href: '/machines/assessments' },
  { key: 'settings', label: 'Settings', href: '/machines/settings', manage: true }
]

const MachineTabs = ({ active, canManage }: { active: string; canManage: boolean }) => (
  <nav aria-label='Machine Safety' className='flex flex-wrap gap-1 border-b print:hidden'>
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

export default MachineTabs
