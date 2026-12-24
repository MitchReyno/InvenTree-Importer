import { request as httpRequest, type IncomingMessage, type RequestOptions } from 'node:http'
import { request as httpsRequest } from 'node:https'
import { MEDIA_SOURCE_MAX_BYTES } from '@invimport/contracts/media'
import { timeoutSignal } from '#/time/clock.ts'
import { FetchRefusal, refuseFetch } from './fetch-refusal.ts'
import { pinSource, type PinnedSource, type SourceResolver } from './source-policy.ts'

/** Long enough for 20 MiB from an ordinary site, and short enough to wait for. */
export const FETCH_MILLISECONDS = 30_000
const PDF_START = Buffer.from('%PDF-')
const WEB_PAGE_TYPES = ['text/html', 'application/xhtml+xml']

export type SourceTransport = (source: PinnedSource, signal: AbortSignal) => Promise<Buffer>

/** The headers a reply is judged by, before any of its body is read. */
export function requirePdfReply(status: number, headers: IncomingMessage['headers']) {
  if (status >= 300 && status < 400) {
    refuseFetch('datasheet_redirected')
  }
  const encoding = headers['content-encoding']
  if (status !== 200 || (encoding && encoding !== 'identity')) {
    refuseFetch('datasheet_unreachable')
  }
  // Many sites serve a PDF as another type or none, so past a web page only its bytes decide.
  const type = headers['content-type']?.split(';', 1)[0].trim().toLowerCase()
  if (type && WEB_PAGE_TYPES.includes(type)) {
    refuseFetch('datasheet_not_pdf')
  }
  if (Number(headers['content-length'] ?? 0) > MEDIA_SOURCE_MAX_BYTES) {
    refuseFetch('datasheet_too_large')
  }
}

/** The body, given up as soon as it passes the limit or shows it isn't a PDF. */
export async function readPdfBody(body: AsyncIterable<Buffer>) {
  const chunks: Buffer[] = []
  let size = 0
  let started = false
  for await (const chunk of body) {
    size += chunk.length
    if (size > MEDIA_SOURCE_MAX_BYTES) {
      refuseFetch('datasheet_too_large')
    }
    chunks.push(chunk)
    if (!started && size >= PDF_START.length) {
      started = Buffer.concat(chunks).subarray(0, PDF_START.length).equals(PDF_START)
      if (!started) {
        break
      }
    }
  }
  if (!started) {
    refuseFetch('datasheet_not_pdf')
  }
  return Buffer.concat(chunks)
}

/** One request to the pinned IP address; the host name goes only in `Host` and TLS. */
export function pinnedRequest({ url, address }: PinnedSource): RequestOptions & {
  servername: string
} {
  return {
    protocol: url.protocol,
    hostname: address.address,
    family: address.family,
    // Empty for every address the policy admits.
    port: url.port ? Number(url.port) : url.protocol === 'https:' ? 443 : 80,
    method: 'GET',
    path: `${url.pathname}${url.search}`,
    servername: url.hostname.replace(/^\[|\]$/g, ''),
    agent: false,
    maxHeaderSize: 16 * 1024,
    headers: {
      host: url.host,
      accept: 'application/pdf',
      'accept-encoding': 'identity',
      'user-agent': 'BenchIntake/1',
    },
  }
}

export const requestPinnedSource: SourceTransport = (source, signal) => {
  const request = source.url.protocol === 'https:' ? httpsRequest : httpRequest
  return new Promise((resolve, reject) => {
    const outgoing = request({ ...pinnedRequest(source), signal }, (response) => {
      const read = async () => {
        requirePdfReply(response.statusCode ?? 0, response.headers)
        return readPdfBody(response)
      }

      read()
        .then(resolve, reject)
        .finally(() => response.destroy())
    })
    // Stays on: an error after the first would otherwise be unhandled, and end the process.
    outgoing.on('error', reject)
    outgoing.end()
  })
}

/** Waits for `operation` no longer than the signal, since a DNS lookup can't be cancelled. */
function until<T>(operation: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise((resolve, reject) => {
    const abort = () => reject(new FetchRefusal('datasheet_timed_out'))

    if (signal.aborted) {
      abort()
      return
    }
    signal.addEventListener('abort', abort, { once: true })
    operation.then(resolve, reject).finally(() => signal.removeEventListener('abort', abort))
  })
}

export interface FetchedPdf {
  url: string
  bytes: Buffer
}
export type PdfFetcher = (url: string) => Promise<FetchedPdf>

/**
 * Fetches one PDF within the policy: a public address on no protected server, no redirect, one
 * request, 20 MiB and 30 seconds, name lookups included. Every failure is a `FetchRefusal`.
 */
export function pdfFetcher(
  protectedOrigins: readonly string[],
  { resolve, transport }: { resolve?: SourceResolver; transport?: SourceTransport } = {},
): PdfFetcher {
  return async (value) => {
    const deadline = timeoutSignal(FETCH_MILLISECONDS)

    const fetched = async () => {
      const source = await pinSource(value, protectedOrigins, resolve)
      const bytes = await (transport ?? requestPinnedSource)(source, deadline.signal)
      return { url: source.url.href, bytes }
    }

    try {
      return await until(fetched(), deadline.signal)
    } catch (error) {
      if (deadline.signal.aborted) {
        throw new FetchRefusal('datasheet_timed_out', { cause: error })
      }
      throw error instanceof FetchRefusal
        ? error
        : new FetchRefusal('datasheet_unreachable', { cause: error })
    } finally {
      deadline.cancel()
    }
  }
}
