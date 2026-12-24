import { createServer, type RequestListener } from 'node:http'
import { once } from 'node:events'
import type { AddressInfo } from 'node:net'
import { DATASHEET_FETCH_BUDGET_MS, MEDIA_SOURCE_MAX_BYTES } from '@invimport/contracts/media'
import { testCleanup, type TestHooks } from '@invimport/test-kit'
import { assert, describe, expect, test } from 'vitest'
import { manualClock, useClock, useSystemClock } from '#test/support/clocks.ts'
import {
  pdfFetcher,
  pinnedRequest,
  readPdfBody,
  requestPinnedSource,
  requirePdfReply,
} from './source-fetch.ts'

const URL_ = 'https://maker.example/datasheet.pdf'
const PDF = Buffer.from('%PDF-1.7\nliteral\n')
const resolve = async () => [{ address: '8.8.8.8', family: 4 as const }]
const code = (value: string) => expect.objectContaining({ code: value }) as Error

/** Asks a local server directly: the policy, which refuses loopback, is tested on its own. */
async function served(t: TestHooks, listener: RequestListener) {
  const server = createServer(listener)
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  testCleanup(t).after(() => {
    server.closeAllConnections()
    server.close()
  })
  const { port } = server.address() as AddressInfo
  return {
    url: new URL(`http://maker.example:${port}/a.pdf?rev=2`),
    address: { address: '127.0.0.1', family: 4 as const },
  }
}

describe('source-fetch', () => {
  describe('the reply', () => {
    const pdf = { 'content-type': 'application/pdf' }

    test('any reply but a refused one or a web page is read', () => {
      requirePdfReply(200, pdf)
      requirePdfReply(200, { 'content-type': 'Application/PDF; charset=binary' })
      requirePdfReply(200, { 'content-type': 'application/octet-stream' })
      requirePdfReply(200, {})

      for (const [status, headers, reason] of [
        [301, pdf, 'datasheet_redirected'],
        [302, { ...pdf, location: 'http://127.0.0.1/' }, 'datasheet_redirected'],
        [404, pdf, 'datasheet_unreachable'],
        [206, pdf, 'datasheet_unreachable'],
        [200, { ...pdf, 'content-encoding': 'gzip' }, 'datasheet_unreachable'],
        [200, { 'content-type': 'text/html' }, 'datasheet_not_pdf'],
        [200, { 'content-type': 'Text/HTML; charset=utf-8' }, 'datasheet_not_pdf'],
        [200, { 'content-type': 'application/xhtml+xml' }, 'datasheet_not_pdf'],
        [
          200,
          { ...pdf, 'content-length': String(MEDIA_SOURCE_MAX_BYTES + 1) },
          'datasheet_too_large',
        ],
      ] as const) {
        assert.throws(() => requirePdfReply(status, headers), reason)
      }
    })

    test('a body over the limit is given up without reading the rest', async () => {
      let sent = 0
      async function* endless() {
        for (;;) {
          sent += 1
          yield Buffer.alloc(1024 * 1024, '%PDF-')
        }
      }

      await expect(readPdfBody(endless())).rejects.toEqual(code('datasheet_too_large'))
      assert.strictEqual(sent, MEDIA_SOURCE_MAX_BYTES / 1024 / 1024 + 1)
    })

    test('a file is a PDF by its first bytes, however they arrive, and no more of another is read', async () => {
      let sent = 0
      async function* chunks(...parts: string[]) {
        for (const part of parts) {
          sent += 1
          yield Buffer.from(part)
        }
      }

      assert.deepEqual(await readPdfBody(chunks('%P', 'D', 'F-1.7\nlit', 'eral\n')), PDF)
      sent = 0
      await expect(readPdfBody(chunks('<!', 'doctype html>', 'more'))).rejects.toEqual(
        code('datasheet_not_pdf'),
      )
      assert.strictEqual(sent, 2)
      for (const short of [[], ['%PDF']]) {
        await expect(readPdfBody(chunks(...short))).rejects.toEqual(code('datasheet_not_pdf'))
      }
    })
  })

  describe('the request', () => {
    useSystemClock()

    test('goes to the pinned address, naming the host and nothing of this app', () => {
      const options = pinnedRequest({
        url: new URL(`${URL_}?rev=2`),
        address: { address: '8.8.8.8', family: 4 },
      })

      assert.deepInclude(options, {
        hostname: '8.8.8.8',
        port: 443,
        path: '/datasheet.pdf?rev=2',
        servername: 'maker.example',
      })
      assert.deepEqual(options.headers, {
        host: 'maker.example',
        accept: 'application/pdf',
        'accept-encoding': 'identity',
        'user-agent': 'BenchIntake/1',
      })
    })
  })

  describe('a fetch', () => {
    test('keeps the exact bytes, under the address without its fragment', async () => {
      const fetch = pdfFetcher([], { resolve, transport: async () => PDF })

      assert.deepEqual(await fetch(`${URL_}#page=2`), { url: URL_, bytes: PDF })
    })

    test('an address the policy refuses is never requested', async () => {
      let sends = 0
      const transport = async () => {
        sends += 1
        return PDF
      }

      await expect(
        pdfFetcher([], { resolve, transport })('http://127.0.0.1/a.pdf'),
      ).rejects.toEqual(code('datasheet_address_refused'))
      assert.strictEqual(sends, 0)
    })

    test('a broken connection is unreachable', async () => {
      const transport = () => Promise.reject(new Error('ECONNRESET'))

      await expect(pdfFetcher([], { resolve, transport })(URL_)).rejects.toEqual(
        code('datasheet_unreachable'),
      )
    })

    test('a slow server or name lookup is given up at the deadline', async (t) => {
      const time = manualClock()
      useClock(t, time.clock)
      const never = () => new Promise<never>(() => undefined)

      for (const slow of [
        { resolve, transport: never },
        { resolve: never, transport: async () => PDF },
      ]) {
        const fetched = expect(pdfFetcher([], slow)(URL_)).rejects.toEqual(
          code('datasheet_timed_out'),
        )
        time.advance(DATASHEET_FETCH_BUDGET_MS)
        await fetched
      }
    })
  })

  describe('over a real connection', () => {
    test('the reply’s checks apply, and a redirect is not followed', async (t) => {
      const asked: (string | undefined)[] = []
      const source = await served(t, (request, response) => {
        asked.push(request.url, request.headers.host, request.headers.cookie)
        response.writeHead(302, { location: '/elsewhere', 'content-type': 'application/pdf' })
        response.end()
      })

      await expect(requestPinnedSource(source, new AbortController().signal)).rejects.toEqual(
        code('datasheet_redirected'),
      )
      assert.deepEqual(asked, ['/a.pdf?rev=2', source.url.host, undefined])
    })

    test('a PDF comes back whole', async (t) => {
      const source = await served(t, (_request, response) => {
        response.writeHead(200, { 'content-type': 'application/pdf' })
        response.write(PDF.subarray(0, 4))
        response.end(PDF.subarray(4))
      })

      assert.deepEqual(await requestPinnedSource(source, new AbortController().signal), PDF)
    })
  })
})
