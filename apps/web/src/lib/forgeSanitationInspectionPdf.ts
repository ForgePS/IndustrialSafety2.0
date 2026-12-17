import { loadCompanyLogo } from '@/lib/forgeCompanyLogo'
import type { Inspection } from '@/lib/forgeSanitation'
import { companyTimeZone, legacyPhoto, listDust, listFindings, loadArea, locationNames, SANITATION_BUCKET, userNameMap } from '@/lib/forgeSanitation'
import type { PdfPhoto } from '@/lib/forgeSanitationPdf'
import { renderSanitationInspectionPdf } from '@/lib/forgeSanitationPdf'
import { inspectionPdfFileName, reportDateTime } from '@/lib/forgeSanitationReportRules'
import { COMPLIANCE_LABELS, FINDING_STATUS_LABELS, formatInches, SEVERITY_LABELS } from '@/lib/forgeSanitationRules'
import { storage } from '@/lib/platform/storage'

/** The most photos one PDF carries; the rest are counted as not included. */
const MAX_PDF_PHOTOS = 40

const photoType = (bytes: Uint8Array): PdfPhoto['type'] | null =>
  bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47 ? 'image/png' : bytes[0] === 0xff && bytes[1] === 0xd8 ? 'image/jpeg' : null

/**
 * Port slice 30d: a completed inspection's PDF, its file name and the facts the email repeats. The caller has checked
 * that the person may see the inspection. Photos are read from storage (PNG and JPEG; WebP can't go in a PDF and is
 * listed as not included).
 */
export const inspectionPdf = async ({ organizationId, organizationName, inspection }: { organizationId: string; organizationName: string; inspection: Inspection }) => {
  const everywhere = { locations: null }

  const [timeZone, locations, area, findings, dust, logo, names] = await Promise.all([
    companyTimeZone(organizationId),
    locationNames(organizationId),
    inspection.area_id ? loadArea(organizationId, inspection.area_id) : null,
    listFindings({ organizationId, grant: everywhere, inspectionId: inspection.id }),
    listDust({ organizationId, grant: everywhere, inspectionId: inspection.id }),
    loadCompanyLogo(organizationId),
    userNameMap([inspection.inspector_user_id])
  ])

  const at = (value: string | null | undefined) => reportDateTime(value, timeZone)
  const place = [locations.get(inspection.location_id), area?.name].filter(Boolean).join(' - ')
  const compliance = inspection.compliance_status ? COMPLIANCE_LABELS[inspection.compliance_status as keyof typeof COMPLIANCE_LABELS] || inspection.compliance_status : ''

  const failNotes: Record<string, string> = {}

  for (const question of inspection.sections.flatMap(section => section.questions)) {
    failNotes[question.id] = [SEVERITY_LABELS[question.autoFail ? 'critical' : question.riskLevel], question.regulationRef].filter(Boolean).join(' - ')
  }

  const paths = inspection.sections
    .flatMap(section => section.questions)
    .flatMap(question => inspection.responses?.[question.id]?.photos || [])
    .slice(0, MAX_PDF_PHOTOS)

  const photos = new Map<string, PdfPhoto>()

  await Promise.all(
    paths.map(async path => {
      // A photo copied from 1.0 is read where it is stored, and only when it is this inspection's own.
      const legacy = path.startsWith('1x:') ? await legacyPhoto(organizationId, path) : null

      if (path.startsWith('1x:') && !(legacy?.resourceType === 'sanitation_inspection' && legacy.resourceId === inspection.id)) return
      const { bytes } = legacy ? await storage().download(legacy.bucket, legacy.path) : await storage().download(SANITATION_BUCKET, path)
      const type = bytes ? photoType(bytes) : null

      if (bytes && type) photos.set(path, { bytes, type })
    })
  )

  const pdf = await renderSanitationInspectionPdf({
    organizationName,
    logo,
    inspectionNumber: inspection.inspection_number,
    title: inspection.title,
    facts: [
      ['Location', place],
      ['Checklist', `${inspection.template_name} (version ${inspection.template_version})`],
      ['Type', inspection.is_preop ? 'Pre-operational' : ''],
      ['Inspector', names.get(inspection.inspector_user_id || '') || ''],
      ['Started', at(inspection.started_at)],
      ['Completed', at(inspection.completed_at)],
      ['Shift', inspection.shift || ''],
      ['Line', inspection.product_line || ''],
      ['Order', inspection.production_order || ''],
      ['Result', compliance],
      ['Score', inspection.score_percent === null ? '' : `${inspection.score_percent}%`],
      ['Failed items', String(inspection.failed_count ?? 0)]
    ],
    sections: inspection.sections,
    responses: inspection.responses || {},
    failNotes,
    photos,
    signature: inspection.signature
      ? {
          name: inspection.signature.name,
          typed: inspection.signature.kind === 'typed',
          signedAt: at(inspection.signature.signed_at),
          image: inspection.signature.kind === 'drawn' ? inspection.signature.value || null : null
        }
      : null,
    notes: inspection.notes,
    findings: findings.map(finding => ({
      number: finding.finding_number,
      title: finding.title,
      severity: SEVERITY_LABELS[finding.severity as keyof typeof SEVERITY_LABELS] || finding.severity,
      status: FINDING_STATUS_LABELS[finding.status as keyof typeof FINDING_STATUS_LABELS] || finding.status
    })),
    dust: dust.map(row => ({
      number: row.measurement_number,
      depth: formatInches(row.depth_in),
      where: [row.surface, row.measurement_point].filter(Boolean).join(', '),
      result: row.exceeds ? 'Over the action level' : 'Within the action level'
    })),
    generatedAt: `${at(new Date().toISOString())} (${timeZone})`
  })

  return { pdf, fileName: inspectionPdfFileName(inspection.inspection_number), place, compliance }
}
