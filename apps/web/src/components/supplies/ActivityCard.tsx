import { Card, CardContent, CardHeader, CardTitle } from '@repo/ui/components/ui/card'

/** Port slice 28c: a record's history from forge_supply_activity, newest first, in the company's time zone. */
export const ActivityCard = ({
  rows,
  users,
  timeZone,
  title = 'History'
}: {
  rows: { id: string; message: string; actor_user_id: string | null; created_at: string }[]
  users: Map<string, string>
  timeZone: string
  title?: string
}) =>
  rows.length ? (
    <Card>
      <CardHeader>
        <CardTitle className='text-lg'>{title}</CardTitle>
      </CardHeader>
      <CardContent>
        <ul className='flex flex-col gap-1 text-sm' data-history>
          {rows.map(row => (
            <li key={row.id}>
              <span className='text-textSecondary'>
                {new Date(row.created_at).toLocaleString('en-US', {
                  timeZone,
                  dateStyle: 'medium',
                  timeStyle: 'short'
                })}
              </span>{' '}
              · {row.message}
              {row.actor_user_id ? <span className='text-textSecondary'> · {users.get(row.actor_user_id)}</span> : null}
            </li>
          ))}
        </ul>
      </CardContent>
    </Card>
  ) : null
