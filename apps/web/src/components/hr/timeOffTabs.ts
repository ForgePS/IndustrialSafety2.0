/** Slice 49: the pages under Time off. */
export const timeOffTabs = (waiting = 0) => [
  { key: 'requests', label: 'Requests', href: '/hr/time-off', count: waiting },
  { key: 'balances', label: 'Balances', href: '/hr/time-off/balances' },
  { key: 'leaves', label: 'Leaves of absence', href: '/hr/time-off/leaves' }
]

export const settingsTabs = [
  { key: 'general', label: 'Schedule & attendance', href: '/hr/settings' },
  { key: 'time-off', label: 'Time off & holidays', href: '/hr/settings/time-off' },
  { key: 'checklists', label: 'Checklists', href: '/hr/settings/checklists' },
  { key: 'reviews', label: 'Review forms', href: '/hr/settings/reviews' }
]
