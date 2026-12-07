import type { Metadata } from 'next'
import Link from 'next/link'
import { Button } from '@repo/ui/components/ui/button'
import { Card, CardContent } from '@repo/ui/components/ui/card'

import { SupplyHeader, SupplyTabs } from '@/components/supplies/SupplyBadges'
import { companyTimeZone, listIssues, nameMaps, userNames } from '@/lib/forgeSupplyAccess'
import { isUuid } from '@/lib/forgeSupplyRules'
import { supplyPage } from '@/lib/forgeSupplyServer'

export const metadata: Metadata = { title: 'Supply issues' }

/** Port slice 28: issues (what was handed to whom, signed) at the person's locations, newest first. */
const IssuesPage = async ({
  searchParams
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>
}) => {
  const params = await searchParams
  const page = await supplyPage()
  const personId = isUuid(params.person) ? params.person : null

  const [timeZone, issues, names] = await Promise.all([
    companyTimeZone(page.organizationId),
    listIssues(page.organizationId, page.grant, { personnelId: personId }),
    nameMaps(page.organizationId)
  ])

  const users = await userNames(issues.map(issue => issue.issued_by || ''))

  return (
    <div className='flex flex-col gap-6'>
      <SupplyHeader
        title='Issues'
        description={
          personId
            ? `Supplies issued to ${names.people.get(personId) || 'this person'}.`
            : 'Supplies handed out, with who received them and who issued them.'
        }
      >
        {page.rights.issue ? (
          <>
            <Button asChild>
              <Link href='/supplies/issue'>Issue supplies</Link>
            </Button>
            <Button asChild variant='outline'>
              <Link href='/supplies/return'>Record a return</Link>
            </Button>
          </>
        ) : null}
      </SupplyHeader>
      <SupplyTabs active='issues' canManage={page.canCatalog} />
      <Card>
        <CardContent className='overflow-x-auto p-0'>
          {issues.length ? (
            <table className='w-full text-sm'>
              <thead className='text-textSecondary border-b text-left text-xs uppercase'>
                <tr>
                  <th className='px-3 py-2'>Issue</th>
                  <th className='px-3 py-2'>When</th>
                  <th className='px-3 py-2'>To</th>
                  <th className='px-3 py-2'>From</th>
                  <th className='px-3 py-2'>By</th>
                </tr>
              </thead>
              <tbody>
                {issues.map(issue => (
                  <tr key={issue.id} className='border-b last:border-0' data-issue-row={issue.issue_number}>
                    <td className='px-3 py-2'>
                      <Link href={'/supplies/issues/' + issue.id} className='font-medium hover:underline'>
                        {issue.issue_number}
                      </Link>
                      {issue.training_override_reason ? (
                        <span className='text-destructive block text-xs'>Training overridden</span>
                      ) : null}
                    </td>
                    <td className='whitespace-nowrap px-3 py-2'>
                      {new Date(issue.issued_at).toLocaleString('en-US', {
                        timeZone,
                        dateStyle: 'medium',
                        timeStyle: 'short'
                      })}
                    </td>
                    <td className='px-3 py-2'>
                      {issue.recipient_name}
                      {issue.department_id ? (
                        <span className='text-textSecondary block text-xs'>
                          {names.departments.get(issue.department_id)}
                        </span>
                      ) : null}
                    </td>
                    <td className='px-3 py-2'>{names.rooms.get(issue.supply_location_id)}</td>
                    <td className='px-3 py-2'>{issue.issued_by ? users.get(issue.issued_by) : ''}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : (
            <p className='text-textSecondary p-4 text-sm'>No supplies issued yet.</p>
          )}
        </CardContent>
      </Card>
    </div>
  )
}

export default IssuesPage
