import type { Metadata } from 'next'
import { Button } from '@repo/ui/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@repo/ui/components/ui/card'

import { appPath } from '@/lib/appPath'
import { loadJsaOptions, requireJsaPageActor } from '@/lib/forgeJsaPageData'

export const metadata: Metadata = { title: 'JSA reports' }

const select = 'h-9 rounded-md border px-2 text-sm'

const ReportsPage = async () => {
  const actor = await requireJsaPageActor('jsa_jha.export')
  const options = await loadJsaOptions(actor.organizationId)

  
return (
    <div className='flex flex-col gap-4'>
      <h1 className='text-2xl font-semibold'>JSA reports and documents</h1>
      <Card>
        <CardHeader>
          <CardTitle>Excel master register</CardTitle>
          <CardDescription>Every current JSA revision in your scope with status, validation, risk and review dates, plus a steps and hazards sheet.</CardDescription>
        </CardHeader>
        <CardContent>
          <form action={appPath('/api/jsa/export')} method='get' className='flex flex-wrap gap-2'>
            <input type='hidden' name='type' value='register' />
            <select name='locationId' className={select} defaultValue=''>
              <option value=''>All facilities</option>
              {options.locations.map(o => (
                <option key={o.id} value={o.id}>
                  {o.label}
                </option>
              ))}
            </select>
            <Button type='submit'>Download register (.xlsx)</Button>
          </form>
        </CardContent>
      </Card>
      <Card>
        <CardHeader>
          <CardTitle>Facility JSA manual</CardTitle>
          <CardDescription>PDF of the revisions currently in effect at a facility.</CardDescription>
        </CardHeader>
        <CardContent>
          <form action={appPath('/api/jsa/export')} method='get' className='flex flex-wrap gap-2'>
            <input type='hidden' name='type' value='manual' />
            <select name='locationId' className={select} required defaultValue=''>
              <option value='' disabled>
                Facility...
              </option>
              {options.locations.map(o => (
                <option key={o.id} value={o.id}>
                  {o.label}
                </option>
              ))}
            </select>
            <Button type='submit'>Download manual (PDF)</Button>
          </form>
        </CardContent>
      </Card>
      <Card>
        <CardHeader>
          <CardTitle>Department export</CardTitle>
          <CardDescription>PDF of the effective JSAs for one department.</CardDescription>
        </CardHeader>
        <CardContent>
          <form action={appPath('/api/jsa/export')} method='get' className='flex flex-wrap gap-2'>
            <input type='hidden' name='type' value='department' />
            <select name='departmentId' className={select} required defaultValue=''>
              <option value='' disabled>
                Department...
              </option>
              {options.departments.map(o => (
                <option key={o.id} value={o.id}>
                  {o.label}
                </option>
              ))}
            </select>
            <Button type='submit'>Download (PDF)</Button>
          </form>
        </CardContent>
      </Card>
      <p className='text-sm text-slate-600'>
        A single JSA or a specific revision is downloaded from its builder page (Approvals section). Revisions that are not authorized for field use print with a banner such as
        &quot;DRAFT - NOT APPROVED FOR OPERATIONAL USE&quot; on every page.
      </p>
    </div>
  )
}

export default ReportsPage
