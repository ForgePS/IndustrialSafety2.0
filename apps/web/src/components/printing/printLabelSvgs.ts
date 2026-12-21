/**
 * Port slice 32a (shared in 32c): prints labels from a hidden frame holding only them, one a page at the label's
 * size. Each SVG is one printed label, so copies and batches are just more entries.
 */
export const printLabelSvgs = (svgs: string[], widthIn: number, heightIn: number) => {
  const frame = document.createElement('iframe')

  frame.setAttribute('aria-hidden', 'true')
  frame.style.cssText = 'position:fixed;right:0;bottom:0;width:0;height:0;border:0;visibility:hidden'
  document.body.appendChild(frame)
  const doc = frame.contentDocument!

  doc.open()
  doc.write(
    '<!doctype html><html><head><title>Labels</title><style>' +
      `@page{size:${widthIn}in ${heightIn}in;margin:0}html,body{margin:0;padding:0;background:#fff}` +
      `.label{width:${widthIn}in;height:${heightIn}in;overflow:hidden;break-after:page}.label:last-child{break-after:auto}` +
      `.label svg{display:block;width:${widthIn}in;height:${heightIn}in}` +
      '</style></head><body>' +
      svgs.map(svg => '<div class="label">' + svg + '</div>').join('') +
      '</body></html>'
  )
  doc.close()
  const win = frame.contentWindow!

  win.addEventListener('afterprint', () => setTimeout(() => frame.remove(), 0))
  setTimeout(() => {
    win.focus()
    win.print()

    // Browsers without afterprint in frames still clean up.
    setTimeout(() => frame.remove(), 60_000)
  }, 50)
}
