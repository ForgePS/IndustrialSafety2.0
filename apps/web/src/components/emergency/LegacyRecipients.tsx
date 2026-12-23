import { Card, CardContent, CardHeader, CardTitle } from '@repo/ui/components/ui/card'

import type { LegacyRecipient } from '@/lib/forgeEmergency'

const TEXT: Record<string, string> = { delivered: 'Text delivered', sent: 'Text sent', failed: 'Text failed', not_sent: 'No text' }

const reached = (person: LegacyRecipient) =>
  [person.in_app ? 'In the app' : null, person.text_status ? TEXT[person.text_status] + (person.text_note ? ` (${person.text_note.charAt(0).toLowerCase()}${person.text_note.slice(1)})` : '') : null].filter(Boolean).join(' · ') || 'Not notified'

/**
 * Port slice 41: who an alert copied from Forge 1.0 was for, how each was notified, and who acknowledged it. It takes
 * the roll call's place: 1.0 recorded that somebody saw the alert, not that they were safe.
 */
const LegacyRecipients = ({ people, asked }: { people: LegacyRecipient[]; asked: boolean }) => {
  const acknowledged = people.filter(person => person.acknowledged_at).length

  return (
    <Card data-emergency-legacy-people>
      <CardHeader>
        <CardTitle className='text-base'>Who it was for in Forge 1.0</CardTitle>
      </CardHeader>
      <CardContent className='flex flex-col gap-3'>
        <p className='text-sm' data-emergency-legacy-counts>
          {asked || acknowledged ? `${acknowledged} of ${people.length} acknowledged it. ` : ''}
          Forge 1.0 recorded that people saw the alert, not whether they were safe.
        </p>
        <div className='overflow-x-auto'>
          <table className='w-full text-sm'>
            <thead>
              <tr className='border-b text-left'>
                <th className='py-2 pe-4 font-semibold'>Person</th>
                <th className='py-2 pe-4 font-semibold'>Notified</th>
                <th className='py-2 pe-4 font-semibold'>Acknowledged</th>
                <th className='py-2 font-semibold'>Note</th>
              </tr>
            </thead>
            <tbody>
              {people.map(person => (
                <tr key={person.id} className='border-b last:border-0' data-legacy-person={person.name}>
                  <td className='py-2 pe-4'>{person.name}</td>
                  <td className='py-2 pe-4'>{reached(person)}</td>
                  <td className='py-2 pe-4'>{person.acknowledged_at ? new Date(person.acknowledged_at).toLocaleString() : 'No'}</td>
                  <td className='py-2'>{person.acknowledgment_note || ''}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </CardContent>
    </Card>
  )
}

export default LegacyRecipients
