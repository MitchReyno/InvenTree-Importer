import { assert, describe, test } from 'vitest'
import { sha256Hex } from '@invimport/test-kit'
import { numberedPdf, pageWidth } from '../tests/support/literal-pdf.ts'
import { MEDIA_LIMITS, PDF_EXTRACT_TOOLCHAIN } from './decoder-protocol.ts'
import { extractPages } from './extract.ts'
import type { QpdfWorkspace, withQpdf } from './qpdf.ts'

/** How `qpdf` 12.4.4 answers about one document; the real program runs in the image's tests. */
interface FakeDocument {
  /** `--requires-password`: 0 needs one, 3 is encrypted without one, 2 is not encrypted. */
  password?: number
  /** `--show-npages`, or the exit code of a document it can't read. */
  pages?: number | { exit: number }
  /** The exit code of the cut: 3 when `qpdf` repaired the source, 2 when it couldn't. */
  cut?: number
  /** The bytes `qpdf` writes in the end. By default the pages that were asked for. */
  extract?: Buffer
}

const PAGE_JSON = {
  '/Type': '/Page',
  '/Parent': '2 0 R',
  '/MediaBox': [0, 0, 100, 60],
  '/Resources': {},
  '/Contents': '7 0 R',
  '/Rotate': 90,
  '/Annots': ['6 0 R'],
  '/AA': { '/O': { '/S': '/JavaScript', '/JS': 'u:y' } },
  '/B': ['9 0 R'],
  '/StructParents': 4,
}
const HEADER = { jsonversion: 2, pdfversion: '1.7', maxobjectid: 9 }

function fakeQpdf(document: FakeDocument) {
  const calls: string[][] = []
  const files = new Map<string, Buffer>()
  let extract = document.extract ?? Buffer.alloc(0)
  const run: QpdfWorkspace['run'] = async (args) => {
    calls.push([...args])
    const has = (option: string) => args.includes(option)
    if (has('--requires-password')) {
      return { code: document.password ?? 2, stdout: '' }
    }
    if (has('--show-npages')) {
      const pages = document.pages ?? 12
      return typeof pages === 'number'
        ? { code: 0, stdout: `${pages}\n` }
        : { code: pages.exit, stdout: '' }
    }
    if (has('--empty')) {
      const [first, last] = args[args.indexOf('--') - 1].split('-').map(Number)
      const asked = Array.from({ length: last - first + 1 }, (_, index) => first + index)
      extract = document.extract ?? numberedPdf(asked)
      return { code: document.cut ?? 0, stdout: '' }
    }
    if (has('--json-key=pages')) {
      return { code: 0, stdout: JSON.stringify({ pages: [{ object: '3 0 R' }] }) }
    }
    if (has('--json-object=trailer')) {
      const trailer = { trailer: { value: { '/Root': '1 0 R' } } }
      return { code: 0, stdout: JSON.stringify({ qpdf: [HEADER, trailer] }) }
    }
    if (has('--json=2')) {
      const root = { '/Type': '/Catalog', '/Pages': '2 0 R', '/AcroForm': '8 0 R' }
      const objects = { 'obj:1 0 R': { value: root }, 'obj:3 0 R': { value: PAGE_JSON } }
      return { code: 0, stdout: JSON.stringify({ qpdf: [HEADER, objects] }) }
    }
    files.set(args.at(-1)!, extract)
    return { code: 0, stdout: '' }
  }
  const workspace: typeof withQpdf = (use) =>
    use({
      run,
      write: async (name, content) => void files.set(name, Buffer.from(content)),
      read: async (name) => files.get(name)!,
      size: async (name) => files.get(name)!.length,
    })
  return {
    workspace,
    calls,
    updated: () => JSON.parse(files.get('update.json')!.toString('utf8')) as unknown,
  }
}

function request(bytes: Buffer, first: number, last: number) {
  return {
    version: 'media-extract/1' as const,
    digest: sha256Hex(bytes),
    bytes,
    first_page: first,
    last_page: last,
  }
}

describe('extract', () => {
  const book = numberedPdf([1, 2, 3])

  async function refusal(document: FakeDocument, first = 1, last = 3, bytes = book) {
    const result = await extractPages(request(bytes, first, last), fakeQpdf(document).workspace)
    assert.strictEqual(result.state, 'refused')
    assert.strictEqual(result.toolchain, PDF_EXTRACT_TOOLCHAIN)
    return 'reason' in result && result.reason
  }

  test('copies one run of pages and renders them as previews', async () => {
    const qpdf = fakeQpdf({ pages: 190 })
    const result = await extractPages(request(book, 140, 142), qpdf.workspace)

    assert.ok(result.state === 'ready')
    assert.deepEqual(result.extract, numberedPdf([140, 141, 142]))
    assert.deepEqual(
      result.pages.map((page) => [page.page, page.width]),
      [140, 141, 142].map((page, index) => [index + 1, pageWidth(page)]),
    )
    const cut = qpdf.calls.find((args) => args.includes('--empty'))!
    assert.strictEqual(cut[cut.indexOf('--') - 1], '140-142')
  })

  test('keeps only what a page needs to draw', async () => {
    const qpdf = fakeQpdf({})
    await extractPages(request(book, 1, 1), qpdf.workspace)
    const { '/Annots': _links, '/AA': _actions, '/B': _beads, ...rest } = PAGE_JSON
    const { '/StructParents': _structure, ...drawn } = rest
    assert.deepEqual(qpdf.updated(), {
      qpdf: [
        HEADER,
        {
          'obj:1 0 R': { value: { '/Type': '/Catalog', '/Pages': '2 0 R' } },
          'obj:3 0 R': { value: drawn },
        },
      ],
    })
  })

  test('refuses an encrypted PDF, with or without a password to open it', async () => {
    assert.strictEqual(await refusal({ password: 0 }), 'pdf_encrypted')
    assert.strictEqual(await refusal({ password: 3 }), 'pdf_encrypted')
  })

  test('refuses a range past the last page and never cuts it', async () => {
    const qpdf = fakeQpdf({ pages: 12 })
    const result = await extractPages(request(book, 10, 14), qpdf.workspace)
    assert.deepEqual(result, {
      state: 'refused',
      toolchain: PDF_EXTRACT_TOOLCHAIN,
      reason: 'page_range_out_of_bounds',
    })
    assert.notOk(qpdf.calls.some((args) => args.includes('--empty')))
  })

  test('refuses a document with more pages than it will search', async () => {
    assert.strictEqual(await refusal({ pages: 5001 }), 'pdf_too_many_pages')
    assert.strictEqual(await refusal({ pages: 4_000_000_000 }), 'pdf_too_many_pages')
  })

  test('refuses what qpdf cannot read, count or cut', async () => {
    assert.strictEqual(await refusal({ pages: { exit: 2 } }), 'pdf_malformed')
    assert.strictEqual(await refusal({ pages: 0 }), 'pdf_malformed')
    assert.strictEqual(await refusal({ cut: 2 }), 'pdf_malformed')
    assert.strictEqual(await refusal({}, 1, 3, Buffer.from('not a PDF')), 'pdf_malformed')
  })

  test('accepts a source qpdf repaired', async () => {
    const result = await extractPages(request(book, 1, 2), fakeQpdf({ cut: 3 }).workspace)
    assert.strictEqual(result.state, 'ready')
  })

  test('refuses an extract that a second reader cannot open or counts differently', async () => {
    assert.strictEqual(await refusal({ extract: Buffer.from('%PDF-1.7\n') }), 'pdf_malformed')
    assert.strictEqual(await refusal({ extract: numberedPdf([1, 2]) }), 'pdf_malformed')
  })

  test('refuses an extract too large to keep or to preview', async () => {
    const heavy = Buffer.concat([book, Buffer.alloc(MEDIA_LIMITS.sourceBytes)])
    assert.strictEqual(await refusal({ extract: heavy }), 'extract_too_large')
    const many = numberedPdf(Array.from({ length: MEDIA_LIMITS.pages + 1 }, (_, index) => index))
    assert.strictEqual(await refusal({ extract: many }), 'extract_too_large')
  })

  test('claims nothing about the PDF when qpdf did not finish', async () => {
    const killed: typeof withQpdf = async () => {
      throw new Error('qpdf_interrupted')
    }
    await assertRejects(extractPages(request(book, 1, 2), killed), 'qpdf_interrupted')
  })

  test('rejects a request the server should never send', async () => {
    const { workspace } = fakeQpdf({})
    await assertRejects(extractPages(request(book, 3, 2), workspace), 'invalid_decode_input')
    await assertRejects(extractPages(request(book, 1, 31), workspace), 'invalid_decode_input')
    await assertRejects(extractPages(request(book, 0, 1), workspace), 'invalid_decoder_input')
    const other = { ...request(book, 1, 1), digest: sha256Hex(Buffer.from('other')) }
    await assertRejects(extractPages(other, workspace), 'invalid_decode_input')
  })
})

async function assertRejects(promise: Promise<unknown>, message: string) {
  const error = await promise.then(
    () => undefined,
    (reason: unknown) => reason,
  )
  assert.instanceOf(error, Error)
  assert.strictEqual((error as Error).message, message)
}
