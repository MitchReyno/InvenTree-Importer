import { PDF_SOURCE_MAX_PAGES, type PdfExtractFailureDto } from '@invimport/contracts/media'
import { LimitError, pdfPages, rendered } from './decode.ts'
import {
  checkedExtractInput,
  MEDIA_LIMITS,
  PDF_EXTRACT_TOOLCHAIN,
  type DecodedPage,
  type ExtractInput,
  type ExtractResult,
} from './decoder-protocol.ts'
import { withQpdf, type QpdfWorkspace } from './qpdf.ts'

class ExtractRefusal extends Error {
  readonly reason: PdfExtractFailureDto

  constructor(reason: PdfExtractFailureDto) {
    super(reason)
    this.reason = reason
  }
}

const [SOURCE, CUT, UPDATE, EXTRACT] = ['source.pdf', 'cut.pdf', 'update.json', 'extract.pdf']

/** `qpdf` exits 3 for a file it could read despite damage, as most viewers can. */
const READ = [0, 3]
/** `--requires-password` exits 0 when a password is needed, 3 when encrypted without one, else 2. */
const NOT_ENCRYPTED = 2

/**
 * What a page needs to draw. Everything else is left behind: annotations and form fields, actions,
 * and links to other pages.
 */
const PAGE_KEYS = new Set([
  '/Type',
  '/Parent',
  '/Resources',
  '/Contents',
  '/MediaBox',
  '/CropBox',
  '/BleedBox',
  '/TrimBox',
  '/ArtBox',
  '/Rotate',
  '/UserUnit',
  '/Group',
])
const CATALOGUE_KEYS = new Set(['/Type', '/Pages'])

type QpdfObjects = Record<string, { value?: Record<string, unknown> }>
type QpdfJson = { qpdf: [header: object, objects: QpdfObjects] }

function kept(object: { value?: Record<string, unknown> }, keys: ReadonlySet<string>) {
  return {
    value: Object.fromEntries(Object.entries(object.value ?? {}).filter(([key]) => keys.has(key))),
  }
}

/** The `--json-object` form of a reference such as `12 0 R`. */
function objectArgument(reference: string) {
  const [id, generation] = reference.split(' ')
  return `--json-object=${id},${generation}`
}

/** Rewrites the pages and the catalogue with only the entries drawing needs. */
async function drawingOnly(qpdf: QpdfWorkspace) {
  const json = ['--json=2', '--json-stream-data=none']
  const pages = await required(qpdf, [...json, '--json-key=pages', CUT])
  const references = (JSON.parse(pages) as { pages: { object: string }[] }).pages.map(
    (page) => page.object,
  )
  const trailer = JSON.parse(
    await required(qpdf, [...json, '--json-key=qpdf', '--json-object=trailer', CUT]),
  ) as QpdfJson
  const root = trailer.qpdf[1].trailer.value?.['/Root'] as string
  const objects = JSON.parse(
    await required(qpdf, [
      ...json,
      '--json-key=qpdf',
      ...[root, ...references].map(objectArgument),
      CUT,
    ]),
  ) as QpdfJson
  const [header, found] = objects.qpdf
  const replaced = Object.fromEntries(
    Object.entries(found).map(([name, object]) => [
      name,
      kept(object, name === `obj:${root}` ? CATALOGUE_KEYS : PAGE_KEYS),
    ]),
  )
  await qpdf.write(UPDATE, JSON.stringify({ qpdf: [header, replaced] }))
  await required(qpdf, [CUT, `--update-from-json=${UPDATE}`, '--deterministic-id', EXTRACT])
}

async function required(qpdf: QpdfWorkspace, args: readonly string[]) {
  const { code, stdout } = await qpdf.run(args)
  if (!READ.includes(code)) {
    throw new ExtractRefusal('pdf_malformed')
  }
  return stdout
}

async function cutPages(qpdf: QpdfWorkspace, input: ExtractInput) {
  await qpdf.write(SOURCE, input.bytes)
  if ((await qpdf.run(['--requires-password', SOURCE])).code !== NOT_ENCRYPTED) {
    throw new ExtractRefusal('pdf_encrypted')
  }
  const count = Number((await required(qpdf, ['--show-npages', SOURCE])).trim())
  if (!Number.isInteger(count) || count < 1) {
    throw new ExtractRefusal('pdf_malformed')
  }
  if (count > PDF_SOURCE_MAX_PAGES) {
    throw new ExtractRefusal('pdf_too_many_pages')
  }
  if (input.last_page > count) {
    throw new ExtractRefusal('page_range_out_of_bounds')
  }
  const range = `${input.first_page}-${input.last_page}`
  await required(qpdf, ['--empty', '--deterministic-id', '--pages', SOURCE, range, '--', CUT])
  await drawingOnly(qpdf)
  if ((await qpdf.size(EXTRACT)) > MEDIA_LIMITS.sourceBytes) {
    throw new ExtractRefusal('extract_too_large')
  }
  return qpdf.read(EXTRACT)
}

/** The extract's pages, which also proves that a second reader opens what `qpdf` wrote. */
async function reopened(extract: Buffer): Promise<DecodedPage[]> {
  try {
    return await pdfPages(extract)
  } catch (error) {
    if (error instanceof LimitError) {
      throw new ExtractRefusal('extract_too_large')
    }
    const pdf = await import('pdfjs-dist/legacy/build/pdf.mjs')
    if (error instanceof pdf.InvalidPDFException) {
      throw new ExtractRefusal('pdf_malformed')
    }
    throw error
  }
}

/**
 * One run of a PDF's pages as a PDF of its own. Nothing of the source is rendered or run to make
 * it; only the finished extract is rendered, for its previews.
 */
export async function extractPages(
  input: ExtractInput,
  workspace: typeof withQpdf = withQpdf,
): Promise<ExtractResult> {
  checkedExtractInput(input)
  try {
    if (input.bytes.subarray(0, 5).toString('ascii') !== '%PDF-') {
      throw new ExtractRefusal('pdf_malformed')
    }
    const extract = await workspace((qpdf) => cutPages(qpdf, input))
    const pages = await reopened(extract)
    if (pages.length !== input.last_page - input.first_page + 1) {
      throw new ExtractRefusal('pdf_malformed')
    }
    const budget = MEDIA_LIMITS.totalOutputBytes - extract.length
    const output = await rendered(pages, budget).catch((error: unknown) => {
      throw error instanceof LimitError ? new ExtractRefusal('extract_too_large') : error
    })
    return { state: 'ready', toolchain: PDF_EXTRACT_TOOLCHAIN, extract, pages: output }
  } catch (error) {
    if (error instanceof ExtractRefusal) {
      return { state: 'refused', toolchain: PDF_EXTRACT_TOOLCHAIN, reason: error.reason }
    }
    throw error
  }
}
