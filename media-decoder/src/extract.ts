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

const [SOURCE, CUT, EXTRACT] = ['source.pdf', 'cut.pdf', 'extract.pdf']
const [DOCUMENT_UPDATE, PAGES_UPDATE] = ['document.json', 'pages.json']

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
const PAGE_TREE_KEYS = new Set(['/Type', '/Kids', '/Count'])
/** What decides which layers show; without it a layer that is off would be drawn. */
const LAYERS = '/OCProperties'
const LAYERS_KEYS = new Set(['/OCGs'])
const LAYERS_DEFAULT = '/D'
const LAYERS_DEFAULT_KEYS = new Set(['/BaseState', '/ON', '/OFF', '/AS', '/Intent'])

type Dictionary = Record<string, unknown>
type QpdfObjects = Record<string, { value?: unknown }>
type QpdfJson = { qpdf: [header: object, objects: QpdfObjects] }

const JSON_ARGUMENTS = ['--json=2', '--json-stream-data=none']
const REFERENCE = /^\d+ \d+ R$/

function isReference(value: unknown): value is string {
  return typeof value === 'string' && REFERENCE.test(value)
}

function kept(value: unknown, keys: ReadonlySet<string>): Dictionary {
  return Object.fromEntries(Object.entries(value as Dictionary).filter(([key]) => keys.has(key)))
}

/** Reads objects of `file` by name: `trailer`, or a reference such as `12 0 R`. */
async function readObjects(qpdf: QpdfWorkspace, file: string, names: readonly string[]) {
  const asked = names.map((name) => {
    const [id, generation] = name.split(' ')
    return `--json-object=${generation ? `${id},${generation}` : id}`
  })
  const reply = await required(qpdf, [...JSON_ARGUMENTS, '--json-key=qpdf', ...asked, file])
  const [header, objects] = (JSON.parse(reply) as QpdfJson).qpdf

  const value = (name: string) => objects[name.includes(' ') ? `obj:${name}` : name]?.value

  return { header, value }
}

/** The document's catalogue, which it has, since `qpdf` has counted its pages by now. */
async function readCatalogue(qpdf: QpdfWorkspace, file: string) {
  const trailer = (await readObjects(qpdf, file, ['trailer'])).value('trailer') as Dictionary
  const root = trailer['/Root'] as string
  const { header, value } = await readObjects(qpdf, file, [root])
  return { header, root, catalogue: value(root) as Dictionary }
}

/** The source's dictionary at `entry`, direct or referred to. */
async function dictionary(qpdf: QpdfWorkspace, entry: unknown) {
  const value = isReference(entry) ? (await readObjects(qpdf, SOURCE, [entry])).value(entry) : entry
  return value as Dictionary | null | undefined
}

/** Which layers show by default, or nothing when the source doesn't say. */
async function layers(qpdf: QpdfWorkspace, catalogue: Dictionary): Promise<Dictionary> {
  const properties = await dictionary(qpdf, catalogue[LAYERS])
  const defaults = await dictionary(qpdf, properties?.[LAYERS_DEFAULT])
  if (!defaults) {
    return {}
  }
  return {
    [LAYERS]: {
      ...kept(properties, LAYERS_KEYS),
      [LAYERS_DEFAULT]: kept(defaults, LAYERS_DEFAULT_KEYS),
    },
  }
}

/** Copies the pages, with a trailer and a catalogue that hold only what drawing needs. */
async function cutRange(qpdf: QpdfWorkspace, range: string) {
  const { header, root, catalogue } = await readCatalogue(qpdf, SOURCE)
  const replaced = {
    // `qpdf` writes the real size, but only where there is one.
    trailer: { value: { '/Root': root, '/Size': 1 } },
    [`obj:${root}`]: {
      value: { ...kept(catalogue, CATALOGUE_KEYS), ...(await layers(qpdf, catalogue)) },
    },
  }
  await qpdf.write(DOCUMENT_UPDATE, JSON.stringify({ qpdf: [header, replaced] }))
  // Cut from the source rather than into an empty file, which would lose the layers' references.
  const update = `--update-from-json=${DOCUMENT_UPDATE}`
  await required(qpdf, [SOURCE, update, '--deterministic-id', '--pages', '.', range, '--', CUT])
}

/** Rewrites the copied pages with only the entries drawing needs. */
async function drawingOnly(qpdf: QpdfWorkspace) {
  const listed = await required(qpdf, [...JSON_ARGUMENTS, '--json-key=pages', CUT])
  const pages = (JSON.parse(listed) as { pages: { object: string }[] }).pages.map(
    (page) => page.object,
  )
  const tree = (await readCatalogue(qpdf, CUT)).catalogue['/Pages'] as string
  const { header, value } = await readObjects(qpdf, CUT, [tree, ...pages])
  const replaced = Object.fromEntries([
    [`obj:${tree}`, { value: kept(value(tree), PAGE_TREE_KEYS) }],
    ...pages.map((page) => [`obj:${page}`, { value: kept(value(page), PAGE_KEYS) }]),
  ])
  await qpdf.write(PAGES_UPDATE, JSON.stringify({ qpdf: [header, replaced] }))
  await required(qpdf, [CUT, `--update-from-json=${PAGES_UPDATE}`, '--deterministic-id', EXTRACT])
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
  await cutRange(qpdf, `${input.first_page}-${input.last_page}`)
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
