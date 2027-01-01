import { randomUUID } from 'node:crypto'
import {
  CLIENT_LEVEL,
  CLIENT_LEVEL_HEADER,
  HISTORY_HEADER,
  READ_LEVEL,
  READ_LEVEL_HEADER,
  type BootstrapDto,
} from '@invimport/contracts'
import { IntakeError } from '#/errors/intake-error.ts'

/** A request the app refused, with the status and code it gave. */
export class AppRefusal extends IntakeError {
  readonly code: string

  constructor(
    request: string,
    readonly status: number,
    answer: string,
  ) {
    super(`${request} answered ${status}: ${answer.slice(0, 500)}`)
    this.code = refusalCode(answer)
  }
}

function refusalCode(answer: string): string {
  try {
    return (JSON.parse(answer) as { code?: string } | null)?.code ?? 'app_refusal'
  } catch {
    return 'app_refusal'
  }
}

const ATTEMPTS = 5

/**
 * Sends an edit at the revision just read. Match's sweep and the media worker edit a batch too, so
 * one that lands in between has it read and sent again. Never for an approval, or to start or resume
 * a run: those are of what was seen.
 */
export async function atRevision<T>(
  read: () => Promise<{ revision: string }>,
  send: (revision: string) => Promise<T>,
): Promise<T> {
  for (let attempt = 1; ; attempt += 1) {
    const { revision } = await read()
    try {
      return await send(revision)
    } catch (error) {
      const moved =
        error instanceof AppRefusal && error.status === 412 && error.code === 'revision_conflict'
      if (!moved || attempt === ATTEMPTS) {
        throw error
      }
    }
  }
}

/** The app's public API, as its own pages use it. */
export interface AppApi {
  get<T>(path: string): Promise<T>
  send<T>(path: string, body: unknown, method?: 'POST' | 'PUT'): Promise<T>
  /** Uploads an original to a batch whose media are at `revision`. */
  upload<T>(batchId: string, revision: string, label: string, bytes: Buffer): Promise<T>
}

/** Opens a session with the running app, which must be in development-key mode. */
export async function appApi(origin: string, send: typeof fetch = fetch): Promise<AppApi> {
  let session: Partial<BootstrapDto> = {}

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
        [HISTORY_HEADER]: session.history_id ?? '',
        'x-intake-csrf': session.csrf_token ?? '',
        'idempotency-key': randomUUID(),
        ...headers,
      },
      body,
    })
    const text = await response.text()
    if (!response.ok) {
      throw new AppRefusal(`${method} ${path}`, response.status, text)
    }
    return JSON.parse(text) as T
  }

  session = await request<BootstrapDto>('GET', '/bootstrap')
  // Signing in takes a person at InvenTree's own page, and nothing here goes round it.
  if (session.mode !== 'development-key') {
    throw new Error('qualification_needs_development_key')
  }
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
