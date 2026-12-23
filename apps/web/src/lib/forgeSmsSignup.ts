import { createServiceRoleClient } from '@repo/supabase/server'

import { SMS_CONSENTS } from '@/lib/forgeMessagingRules'
import type { ScanQr } from '@/lib/forgeScanContext'
import { clientIp, recordScanEvent } from '@/lib/forgeScanContext'
import { SMS_SIGNUP_NO_MATCH, cleanSmsSignup, lastNameMatches, maskUsMobile } from '@/lib/forgeSmsSignupRules'

/**
 * Emergency text alert sign-up from the company's sign-up sticker (Forge 1.0 industrial-public-qr.service.ts
 * submitSmsSignup). Server only. No Forge sign-in: the employee number and last name must match one active employee.
 * Failures count against the same limits as typing an employee number on a scan page (8 in 15 minutes per device and
 * per number). The consent itself is signed in the database by forge_sms_qr_signup.
 */

export type SmsSignupResult =
  | { ok: true; firstName: string | null; phoneMasked: string; phoneChanged: boolean; alreadyEnrolled: boolean; signedAt: string }
  | { ok: false; error: string }

const db = () => createServiceRoleClient() as any

const TOO_MANY = 'Too many attempts. Wait 15 minutes and try again, or ask your supervisor.'

export const signUpForEmergencyTexts = async (qr: ScanQr, raw: Record<string, unknown>): Promise<SmsSignupResult> => {
  if (qr.targetType !== 'sms_signup' || qr.targetId !== qr.organizationId) return { ok: false, error: 'This QR code is no longer active.' }

  const input = cleanSmsSignup(raw)

  if ('error' in input) return { ok: false, error: input.error }

  const supabase = db()
  const ip = await clientIp()
  const { data: key } = await supabase.rpc('forge_employee_number_key', { raw: input.employeeNumber })
  const buckets = [`ip:${ip}`, `emp:${key || input.employeeNumber.toLowerCase()}`]
  const { data: limits } = await supabase.from('forge_qr_scan_rate_limits').select('blocked_until').eq('qr_code_id', qr.id).in('bucket_key', buckets)

  if ((limits || []).some((row: any) => row.blocked_until && Date.parse(row.blocked_until) > Date.now())) return { ok: false, error: TOO_MANY }

  const { data: matches } = await supabase.rpc('forge_find_personnel_by_employee_number', { p_organization_id: qr.organizationId, p_employee_number: input.employeeNumber })
  const person = (matches || [])[0]

  if (!person || person.employment_status === 'terminated' || !lastNameMatches(input.lastName, { last_name: person.last_name })) {
    for (const bucket of buckets) await supabase.rpc('forge_qr_scan_register_failure', { p_qr_code_id: qr.id, p_bucket_key: bucket })
    await recordScanEvent({ qr, action: 'sms_signup', result: 'denied', viewer: { kind: 'anonymous' } })

    return { ok: false, error: SMS_SIGNUP_NO_MATCH }
  }

  const consent = SMS_CONSENTS.emergency

  const { data, error } = await supabase.rpc('forge_sms_qr_signup', {
    p_qr_code_id: qr.id,
    p_personnel_id: person.id,
    p_data: { phone: input.phone, signature_name: input.signatureName, consent_text: consent.text, consent_version: consent.version, client: ip === 'unknown' ? null : ip }
  })

  const row = (data || [])[0]

  if (error || !row) {
    // The database's own messages (a number it won't take, a QR that was just turned off) are meant for the person.
    const message = error?.code === '22023' || error?.code === 'P0002' ? error.message : 'Unable to sign you up right now. Try again, or ask your supervisor.'

    await recordScanEvent({ qr, action: 'sms_signup', result: 'failed', viewer: { kind: 'anonymous' } })

    return { ok: false, error: message }
  }

  await supabase.from('forge_qr_scan_rate_limits').delete().eq('qr_code_id', qr.id).eq('bucket_key', buckets[1])

  const name = String(person.preferred_name || person.first_name || '').trim()

  await recordScanEvent({
    qr,
    action: 'sms_signup',

    // The person who signed, as 1.0 logged them (they are not signed in to anything afterwards).
    viewer: { kind: 'employee', personnelId: person.id, name: name || 'Employee' },
    recordType: 'sms_consent',
    recordId: row.consent_id,
    metadata: { phone_changed: row.phone_changed }
  })

  return {
    ok: true,
    firstName: name || null,
    phoneMasked: maskUsMobile(input.phone),
    phoneChanged: Boolean(row.phone_changed),
    alreadyEnrolled: Boolean(row.already_enrolled),
    signedAt: new Date().toISOString()
  }
}
