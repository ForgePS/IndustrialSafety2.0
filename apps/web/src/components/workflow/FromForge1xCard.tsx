import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@repo/ui/components/ui/card'

/**
 * What Forge 1.0 recorded on a copied record that 2.0 has no field for (names, 1.0's own words), shown only when the
 * record came from the 1.0 copy (custom_data.source = 'forge_1x') and has something to show.
 */
const FromForge1xCard = ({ customData, fields, testId }: { customData: unknown; fields: [string, unknown][]; testId: string }) => {
  const data = customData && typeof customData === 'object' ? (customData as Record<string, unknown>) : null

  if (data?.source !== 'forge_1x') return null
  const shown = fields.filter((field): field is [string, string] => typeof field[1] === 'string' && field[1].trim() !== '')

  if (!shown.length) return null

  return (
    <Card data-testid={testId}>
      <CardHeader>
        <CardTitle>From Forge 1.0</CardTitle>
        <CardDescription>This record was copied from Forge 1.0, which recorded these.</CardDescription>
      </CardHeader>
      <CardContent>
        <dl className='grid gap-2 text-sm sm:grid-cols-2'>
          {shown.map(([label, value]) => (
            <div key={label}>
              <dt className='text-textSecondary'>{label}</dt>
              <dd className='font-medium whitespace-pre-line'>{value}</dd>
            </div>
          ))}
        </dl>
      </CardContent>
    </Card>
  )
}

export default FromForge1xCard
