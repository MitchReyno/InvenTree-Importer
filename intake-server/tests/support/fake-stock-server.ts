import { sha256Hex, testCleanup, type TestHooks } from '@invimport/test-kit'
import { createServer, type IncomingHttpHeaders } from 'node:http'
import type { AddressInfo } from 'node:net'

/** One request as it arrived. */
export interface StockRequest {
  method: string
  url: string
  body: string
  headers: IncomingHttpHeaders
}
/** A reply: a buffer as it is, anything else as JSON. */
export type StockAnswer = { status: number; body: unknown } | 'drop'
/** Replies to a request in place of the server, after it was carried out, or leaves it be. */
export type AnswerInstead = (request: StockRequest) => StockAnswer | undefined

/**
 * An owned stock server on loopback, answering as `tests/fixtures/inventory-fake.ts` and
 * `attachment-fake.ts` do: every Part and location exists, and a created item or attachment reads
 * back as it was sent. `answer` may give another reply once the request has been carried out, or
 * `drop` the connection; `refuse` replies without carrying it out.
 */
export async function fakeStockServer(
  t: TestHooks,
  answer: AnswerInstead = () => undefined,
  refuse: AnswerInstead = () => undefined,
) {
  const requests: StockRequest[] = []
  const items = new Map<string, object>()
  const attachments = new Map<string, { receipt: Record<string, unknown>; bytes: string }>()

  const attachment = ({ method, url, body, headers }: StockRequest): StockAnswer => {
    if (method === 'POST') {
      const pk = String(8101 + attachments.size)
      const receipt = {
        capability: 'owned-fake-media/1',
        pk,
        artifact: headers['x-bench-artifact'],
        stock: headers['x-bench-stock'],
        sha256: sha256Hex(body),
        byte_size: String(body.length),
        media_type: headers['x-bench-media-type'],
      }
      attachments.set(pk, { receipt, bytes: body })
      return { status: 201, body: receipt }
    }
    const [, , named, download] =
      /^\/api\/stock\/attachment\/(artifact\/)?([^/]+)\/(download\/)?$/.exec(url) ?? []
    const found = [...attachments.values()].filter(({ receipt }) =>
      [receipt.pk, receipt.artifact].includes(named),
    )
    if (found.length !== 1) {
      return { status: found.length ? 409 : 404, body: {} }
    }
    const { receipt, bytes } = found[0]!
    const frame = Buffer.from(`${JSON.stringify(receipt)}\n${bytes}`)
    return { status: 200, body: download ? frame : receipt }
  }

  const usual = (request: StockRequest): StockAnswer => {
    const { method, url, body } = request
    if (url.startsWith('/api/stock/attachment/')) {
      return attachment(request)
    }
    if (method === 'POST' && url === '/api/stock/') {
      const pk = String(7101 + items.size)
      items.set(pk, { pk, ...JSON.parse(body) })
      return { status: 201, body: items.get(pk) }
    }
    const [, kind, pk] = /^\/api\/(part|stock\/location|stock)\/(\d+)\/$/.exec(url) ?? []
    const found = kind === 'stock' ? items.get(pk!) : kind && { pk }
    return found ? { status: 200, body: found } : { status: 404, body: {} }
  }
  const server = createServer((incoming, response) => {
    const chunks: Buffer[] = []
    incoming.on('data', (chunk: Buffer) => chunks.push(chunk))
    incoming.on('end', () => {
      const request = {
        method: incoming.method!,
        url: incoming.url!,
        body: Buffer.concat(chunks).toString(),
        headers: incoming.headers,
      }
      requests.push(request)
      const refused = refuse(request)
      const carried = refused ?? usual(request)
      const reply = refused ?? answer(request) ?? carried
      if (reply === 'drop') {
        response.destroy()
        return
      }
      response.writeHead(reply.status, { 'content-type': 'application/json' })
      response.end(Buffer.isBuffer(reply.body) ? reply.body : JSON.stringify(reply.body))
    })
  })
  testCleanup(t).after(async () => {
    server.closeAllConnections()
    await new Promise((resolve) => server.close(resolve))
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address() as AddressInfo
  return {
    origin: `http://127.0.0.1:${port}`,
    requests,
    items,
    attachments,
    /** The requests that would have written something. */
    writes: () => requests.filter(({ method }) => method !== 'GET'),
  }
}
