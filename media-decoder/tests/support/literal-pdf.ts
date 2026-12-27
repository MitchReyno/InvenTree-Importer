/** A PDF of these numbered objects, the first of them its catalogue. */
export function literalPdf(objects: readonly string[]) {
  let bytes = '%PDF-1.7\n'
  const offsets: number[] = []
  for (const [index, object] of objects.entries()) {
    offsets.push(bytes.length)
    bytes += `${index + 1} 0 obj\n${object}\nendobj\n`
  }
  const xref = bytes.length
  bytes += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`
  for (const offset of offsets) {
    bytes += `${String(offset).padStart(10, '0')} 00000 n \n`
  }
  bytes += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`
  return Buffer.from(bytes, 'latin1')
}

/** Page widths tell a document's pages apart once they are cut: page 1 is 101 points wide. */
export function pageWidth(page: number) {
  return 100 + page
}

/**
 * A document of numbered pages. With `active`, it runs scripts when opened and each page has a
 * link, an action and a script of its own.
 */
export function numberedPdf(pages: readonly number[], options: { active?: boolean } = {}) {
  const objects = [
    options.active
      ? '<< /Type /Catalog /Pages 2 0 R /OpenAction << /S /JavaScript /JS (app.alert\\(1\\)) >> >>'
      : '<< /Type /Catalog /Pages 2 0 R >>',
    '',
  ]
  const kids: string[] = []
  for (const page of pages) {
    const id = objects.length + 1
    kids.push(`${id} 0 R`)
    const content = '0 0 1 rg 0 0 50 60 re f\n'
    const active = options.active
      ? `/AA << /O << /S /JavaScript /JS (y) >> >> /Annots [${id + 2} 0 R] `
      : ''
    objects.push(
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${pageWidth(page)} 60] /Resources << >> ${active}/Contents ${id + 1} 0 R >>`,
      `<< /Length ${content.length} >>\nstream\n${content}endstream`,
      '<< /Type /Annot /Subtype /Link /Rect [0 0 5 5] /A << /S /URI /URI (https://example.com/) >> >>',
    )
  }
  objects[1] = `<< /Type /Pages /Count ${pages.length} /Kids [${kids.join(' ')}] >>`
  return literalPdf(objects)
}
