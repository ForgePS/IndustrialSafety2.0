import { randomUUID } from 'node:crypto'

import { NextResponse } from 'next/server'

import {
  type Applicant,
  canHire,
  canWorkCase,
  db,
  HR_BUCKET,
  hrSession,
  type Journey,
  type JourneyStep,
  loadCase,
  loadJob,
  one,
  rpc
} from '@/lib/forgeHr'
import { EMPLOYEE_UPLOAD_CATEGORIES, FILE_CATEGORIES, isDay } from '@/lib/forgeHrRules'
import { FORM_OVERHEAD_BYTES, readFormCapped } from '@/lib/forgeUploadBody'
import { storage } from '@/lib/platform/storage'

export const dynamic = 'force-dynamic'

const MAX_BYTES = 15 * 1024 * 1024
const DOCX = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'

/** The file's kind from its first bytes, so a renamed file can't pose as something else. */
const sniff = (bytes: Uint8Array, name: string) => {
  const head = String.fromCharCode(...bytes.slice(0, 12))

  if (head.startsWith('%PDF-')) return 'application/pdf'
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'image/jpeg'
  if (head.startsWith('\x89PNG')) return 'image/png'
  if (head.startsWith('RIFF') && head.slice(8) === 'WEBP') return 'image/webp'
  if (head.startsWith('PK\x03\x04') && /\.docx$/i.test(name)) return DOCX

  return null
}

const refuse = (error: string, status = 400) => NextResponse.json({ error }, { status })

/** Slice 49: adds a file to an employee (by HR, or by the employee for themselves), an applicant or a case. */
export const POST = async (request: Request) => {
  const session = await hrSession()

  if (!session) return refuse('Not found.', 404)
  const read = await readFormCapped(request, MAX_BYTES + FORM_OVERHEAD_BYTES)

  if ('tooBig' in read) return refuse('Files must be under 15 MB.', 413)
  const form = 'form' in read ? read.form : null
  const file = form?.get('file')
  const value = (name: string) => String(form?.get(name) || '').trim()

  if (!file || typeof file === 'string' || !file.size) return refuse('Choose a file.')
  if (file.size > MAX_BYTES) return refuse('Files must be under 15 MB.', 413)
  const category = value('category')
  const expires = value('expires_on')

  if (!FILE_CATEGORIES.some(item => item.key === category)) return refuse('Choose what kind of file it is.')
  if (expires && !isDay(expires)) return refuse('Enter the date it expires.')
  const { organizationId } = session
  const owner: Record<string, string> = {}
  let mine = false
  let step: JourneyStep | null = null

  if (value('personnel_id')) {
    const person = session.person(value('personnel_id'))
    const manage = session.can('manage', person)

    mine = Boolean(person) && !manage && session.rights.self && session.me?.id === person!.id

    if (value('step_id')) {
      step = await one<JourneyStep>('forge_hr_journey_steps', organizationId, value('step_id'))
      const journey = step && (await one<Journey>('forge_hr_journeys', organizationId, step.journey_id))

      if (!step || step.step_kind !== 'upload' || step.status !== 'open' || journey?.personnel_id !== person?.id)
        return refuse('That step is not open.', 404)
      if (mine && step.owner !== 'employee') return refuse('That step belongs to someone else.', 403)
    }

    // On their own, employees add licenses and the like. A step HR gave them can ask for any kind.
    if (
      !person ||
      !(manage || (mine && (EMPLOYEE_UPLOAD_CATEGORIES.includes(category) || step?.upload_category === category)))
    )
      return refuse("You can't add that file.", 403)
    owner.personnel_id = person.id
  } else if (value('applicant_id')) {
    const applicant = await one<Applicant>('forge_hr_applicants', organizationId, value('applicant_id'))
    const job = applicant && (await loadJob(organizationId, applicant.job_id))

    if (!applicant || !canHire(session, job)) return refuse('Not found.', 404)
    owner.applicant_id = applicant.id
  } else if (value('case_id')) {
    const item = await loadCase(organizationId, value('case_id'))

    if (!item || !session.rights.cases || !canWorkCase(session, item)) return refuse('Not found.', 404)
    if (item.status === 'closed') return refuse('This case is closed.')
    owner.case_id = item.id
  } else return refuse('Not found.', 404)

  const bytes = new Uint8Array(await file.arrayBuffer())
  const type = sniff(bytes, file.name)

  if (!type) return refuse('Use a PDF, a Word document (.docx) or a photo (JPG, PNG, WebP).')
  const path = `${organizationId}/${Object.values(owner)[0]}/${randomUUID()}`
  const upload = await storage().upload(HR_BUCKET, path, bytes, type)

  if (upload.error) return refuse('The file could not be uploaded. Try again.', 500)

  const { data, error } = await db()
    .from('forge_hr_files')
    .insert({
      organization_id: organizationId,
      ...owner,
      step_id: step?.id || null,
      category,
      name:
        file.name
          .replace(/[\u0000-\u001f\\/]/g, ' ')
          .trim()
          .slice(0, 200) || 'File',
      storage_path: path,
      content_type: type,
      size_bytes: bytes.byteLength,
      expires_on: expires || null,
      employee_can_see: mine || (Boolean(owner.personnel_id) && value('employee_can_see') === '1'),
      uploaded_by: session.userId
    })
    .select('id')
    .single()

  if (error) {
    await storage().remove(HR_BUCKET, [path])
    console.error('[hr] file', error.message)

    return refuse('The file could not be saved. Try again.', 500)
  }

  await session.audit('file.added', 'hr_file', data.id, { category })
  if (step)
    await rpc('forge_hr_finish_step', {
      p_org: organizationId,
      p_actor: session.userId,
      p_step: step.id,
      p_status: 'done',
      p_done_on: session.today,
      p_note: null
    }).catch(() => null)

  return NextResponse.json({ id: data.id })
}
