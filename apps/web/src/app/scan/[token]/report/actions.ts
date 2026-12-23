'use server'

import { fileIssueReport, type IssueReportResult } from '@/lib/forgeScanIssueReport'

import { loadReportContext } from './reportContext'

/**
 * Port slice 10: submit a scan issue report (1.0 reportIssue). Re-resolves the QR, target and viewer from the token and
 * checks report_issue; lib/forgeScanIssueReport does the rest.
 * Port slice 11: vehicle QRs set vehicle_id, link the CAPA to the vehicle (fleet_vehicle), tag the vehicle out
 * of service through forge_fleet_set_status (source qr_issue) and also notify fleet.edit holders. The CAPA is
 * left unassigned for vehicles.
 */

export const submitIssueReport = async (token: string, input: Record<string, unknown>): Promise<IssueReportResult> => {
  const context = await loadReportContext(String(token || ''))

  if (!context) return { ok: false, error: 'This QR code is not active.' }
  if (!context.canReport) return { ok: false, error: 'Enter your employee number or sign in to report an issue here.' }

  return fileIssueReport(context, input)
}
