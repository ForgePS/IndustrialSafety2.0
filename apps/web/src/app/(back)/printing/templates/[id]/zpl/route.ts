import { NextResponse } from 'next/server'

import { labelZpl, sampleValues } from '@/lib/forgeLabelRender'
import { isUuid } from '@/lib/forgeLabelRules'
import { loadTemplate, pickVersion, PRINTING_KEYS, printingSession } from '@/lib/forgeLabels'

/**
 * Port slice 32a: a template version as ZPL II, for Zebra printers (1.0's "Export ZPL"). ?version= picks the version
 * (default: published, else the draft); field values come from the query (?v.title=...), else the samples.
 */
export const GET = async (request: Request, { params }: { params: Promise<{ id: string }> }) => {
  const who = await printingSession(PRINTING_KEYS.view)

  if (!who) return NextResponse.json({ error: 'Not allowed.' }, { status: 403 })
  const { id } = await params

  if (!isUuid(id)) return NextResponse.json({ error: 'Not found.' }, { status: 404 })
  const loaded = await loadTemplate(who.organizationId, id)
  const url = new URL(request.url)
  const version = loaded ? pickVersion(loaded, url.searchParams.get('version')) : null

  if (!loaded || !version) return NextResponse.json({ error: 'Not found.' }, { status: 404 })
  const values = sampleValues(version.fields)

  for (const [key, value] of url.searchParams) if (key.startsWith('v.') && value) values[key.slice(2)] = value.slice(0, 4000)

  const zpl = labelZpl(version.layout, { widthIn: version.width_in, heightIn: version.height_in, dpi: version.dpi }, values)
  const name = (loaded.template.code + '-v' + version.version).replace(/[^A-Za-z0-9._-]/g, '_')

  return new NextResponse(zpl, {
    headers: {
      'Content-Type': 'text/plain; charset=utf-8',
      'Content-Disposition': `attachment; filename="${name}.zpl"`,
      'Cache-Control': 'no-store'
    }
  })
}
