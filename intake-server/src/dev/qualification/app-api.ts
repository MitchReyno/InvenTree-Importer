import { randomUUID } from 'node:crypto'
import {
  CLIENT_LEVEL,
  CLIENT_LEVEL_HEADER,
  HISTORY_HEADER,
  READ_LEVEL,
  READ_LEVEL_HEADER,
} from '@invimport/contracts'

/** The app's public API, as its own pages use it. */
export interface AppApi {
  get<T>(path: string): Promise<T>
  send<T>(path: string, body: unknown, method?: 'POST' | 'PUT'): Promise<T>
  /** Uploads an original to a batch whose media are at `revision`. */
  upload<T>(batchId: string, revision: string, label: string, bytes: Buffer): Promise<T>
}

/** Opens a session with the running app. */
export async function appApi(origin: string, send: typeof fetch = fetch): Promise<AppApi> {
  let session = { csrf_token: '', history_id: '' }

  async function request<T>(
    method: string,
    path: string,
    body?: string | Uint8Array<ArrayBuffer>,
    headers: Record<string, string> = {},
  ): Promise<T> {
    const response = await send(`${origin}/api/v1${path}`, {
      method,
      headers: {
        origin,
        'content-type': 'application/json',
        [CLIENT_LEVEL_HEADER]: String(CLIENT_LEVEL),
        [READ_LEVEL_HEADER]: String(READ_LEVEL),
        [HISTORY_HEADER]: session.history_id,
        'x-intake-csrf': session.csrf_token,
        'idempotency-key': randomUUID(),
        ...headers,
      },
      body,
    })
    const text = await response.text()
    if (!response.ok) {
      throw new Error(`${method} ${path} answered ${response.status}: ${text.slice(0, 500)}`)
    }
    return JSON.parse(text) as T
  }

  session = await request('GET', '/bootstrap')
  return {
    get: (path) => request('GET', path),
    send: (path, body, method = 'POST') => request(method, path, JSON.stringify(body)),
    upload: (batchId, revision, label, bytes) =>
      request('POST', `/batches/${batchId}/media/originals`, new Uint8Array(bytes), {
        'content-type': 'application/octet-stream',
        'x-intake-media-revision': revision,
        'x-intake-media-label': encodeURIComponent(label),
      }),
  }
}
