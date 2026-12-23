import { sha256Hex, testCleanup, type TestHooks } from '@invimport/test-kit'
import { createServer, type IncomingHttpHeaders } from 'node:http'
import type { AddressInfo } from 'node:net'

/** One request as it arrived. */
export interface StockRequest {
  method: string
  url: string
  body: string
  bytes: Buffer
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
  const attachments = new Map<string, { receipt: Record<string, unknown>; bytes: Buffer }>()

  const attachment = ({ method, url, bytes: sent, headers }: StockRequest): StockAnswer => {
    if (method === 'POST' && url === '/api/stock/attachment/') {
      const same =
        headers['x-bench-sha256'] === sha256Hex(sent) &&
        headers['x-bench-byte-size'] === String(sent.length)
      if (!same) {
        return { status: 400, body: {} }
      }
      // The fixture's table refers to its stock items, so an unknown one fails the request.
      if (!items.has(String(headers['x-bench-stock']))) {
        return { status: 500, body: {} }
      }
      const pk = String(8101 + attachments.size)
      const receipt = {
        capability: 'owned-fake-media/1',
        pk,
        artifact: headers['x-bench-artifact'],
        stock: headers['x-bench-stock'],
        sha256: sha256Hex(sent),
        byte_size: String(sent.length),
        media_type: headers['x-bench-media-type'],
      }
      attachments.set(pk, { receipt, bytes: sent })
      return { status: 201, body: receipt }
    }
    if (method !== 'GET') {
      return { status: 404, body: {} }
    }
    const [, artifact] = /^\/api\/stock\/attachment\/artifact\/([a-f0-9-]+)\/$/.exec(url) ?? []
    const [, pk, download] = /^\/api\/stock\/attachment\/([1-9]\d*)\/(download\/)?$/.exec(url) ?? []
    const found = [...attachments.values()].filter(({ receipt }) =>
      artifact ? receipt.artifact === artifact : receipt.pk === pk,
    )
    if (found.length !== 1) {
      return { status: found.length ? 409 : 404, body: {} }
    }
    const { receipt, bytes } = found[0]!
    const frame = Buffer.concat([Buffer.from(`${JSON.stringify(receipt)}\n`), bytes])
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
    return found && method === 'GET' ? { status: 200, body: found } : { status: 404, body: {} }
  }
  const server = createServer((incoming, response) => {
    const chunks: Buffer[] = []
    incoming.on('data', (chunk: Buffer) => chunks.push(chunk))
    incoming.on('end', () => {
      const bytes = Buffer.concat(chunks)
      const request = {
        method: incoming.method!,
        url: incoming.url!,
        body: bytes.toString(),
        bytes,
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
      const file = Buffer.isBuffer(reply.body)
      const type = file ? 'application/octet-stream' : 'application/json'
      response.writeHead(reply.status, { 'content-type': type })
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
