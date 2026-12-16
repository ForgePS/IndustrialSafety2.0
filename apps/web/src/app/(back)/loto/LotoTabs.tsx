import Link from 'next/link'

/** Section links shared by the LOTO procedure list, lockouts, acknowledgments and settings pages. */
const LotoTabs = ({
  active,
  showSettings,
  showAcknowledgments
}: {
  active: 'procedures' | 'lockouts' | 'acknowledgments' | 'settings'
  showSettings: boolean

  /** The policy acknowledgment report reads form submissions, so it needs forms.view. */
  showAcknowledgments: boolean
}) => {
  const tabs = [
    { key: 'procedures', label: 'Procedures', href: '/loto' },
    { key: 'lockouts', label: 'Lockouts', href: '/loto/lockouts' },
    ...(showAcknowledgments ? [{ key: 'acknowledgments', label: 'Policy Acknowledgments', href: '/loto/acknowledgments' }] : []),
    ...(showSettings ? [{ key: 'settings', label: 'Settings', href: '/loto/settings' }] : [])
  ]

  // On a phone the tabs scroll sideways inside the bar instead of widening the page, like the help desk console nav.
  return (
    <nav className='flex min-w-0 gap-1 overflow-x-auto border-b pb-px' aria-label='Lockout / Tagout sections'>
      {tabs.map(tab => (
        <Link
          key={tab.key}
          href={tab.href}
          aria-current={tab.key === active ? 'page' : undefined}
          className={
            'shrink-0 whitespace-nowrap border-b-2 px-4 py-2 text-sm font-medium ' +
            (tab.key === active ? 'border-primary text-primary' : 'text-textSecondary border-transparent hover:text-textPrimary')
          }
        >
          {tab.label}
        </Link>
      ))}
    </nav>
  )
}

export default LotoTabs
