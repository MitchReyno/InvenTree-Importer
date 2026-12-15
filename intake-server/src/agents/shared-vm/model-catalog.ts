// The model catalogue endpoint of a guest credential process, and the protocol the coordinator
// reads it with. It reads the provider's models without a turn and changes no sign-in. It has a
// connection of its own beside the status endpoint, because a read may take seconds.
import { once } from 'node:events'
import { mkdir, rm } from 'node:fs/promises'
import { createServer, type Server, type Socket } from 'node:net'
import { dirname } from 'node:path'
import { connect, type ConnectionOptions } from 'node:tls'

import { CATALOG_FAILURES, type AgentCatalogFailure } from '@invimport/contracts'

import { CatalogReadError, isProviderAnswer } from '#/agents/model-catalog/normalise.ts'
import { failureRun, type FailureRun } from '#/events/failure-run.ts'
import { discardLog, type EventLog } from '#/events/log.ts'
import { settled } from '#/events/settled.ts'
import { ResearchReapPendingError } from '#/research/errors.ts'

import { VERSION_ID_PATTERN } from './credential-versions.ts'
import { Frames } from './frames.ts'
import type { StatusProvider } from './provider-status.ts'

export const CATALOG_PROTOCOL = 'bench-model-catalog/2'
/** The protocol an outdated guest greets with; the coordinator refuses it and reports it outdated. */
export const LEGACY_CATALOG_PROTOCOL = 'bench-model-catalog/1'
/** Beside the status socket, in the credential container's private `/tmp`. */
export const CATALOG_SOCKET = '/tmp/bench-status/catalog.sock'
/** The coordinator's whole budget for one read. */
export const CATALOG_READ_MS = 20_000
/** A catalogue frame: a provider's raw list fits several times over. */
export const CATALOG_FRAME_BYTES = 64 * 1024
/**
 * Part of a read's time kept for an abandoned reader to stop: SIGKILL follows SIGTERM after
 * 250 ms, and its process group is confirmed gone within 2 s.
 */
export const CATALOG_CLEANUP_MS = 2_500
const MAX_CATALOG_CONNECTIONS = 2
export type CatalogMethod = 'subscription' | 'api_key'
type CatalogSource = 'api' | 'cli'

/**
 * What a guest reader answered: the version it read with, where the list came from (the provider's
 * models endpoint, or its CLI), and the raw list.
 */
export interface GuestCatalogRead {
  versionId: string
  source: CatalogSource
  cliVersion: string | null
  raw: unknown
}

export interface GuestCatalogReader {
  /**
   * Reads with the named version, which a read never changes; `signed_out` when it doesn't exist.
   * Must stop its process and reap it when `signal` aborts; throws `CatalogReadError`.
   */
  read(signal: AbortSignal, versionId: string, method?: CatalogMethod): Promise<GuestCatalogRead>
}

export type GuestCatalogAnswer =
  { kind: 'read'; read: GuestCatalogRead } | { kind: 'failure'; failure: AgentCatalogFailure }

function hasExactly(value: Record<string, unknown>, keys: string[]) {
  const present = Object.keys(value).sort()
  return present.length === keys.length && [...keys].sort().every((key, i) => present[i] === key)
}

/** A guest's failure code. `not_listed` is the worker's own finding from a read, never the guest's. */
function isFailure(value: unknown): value is AgentCatalogFailure {
  return value !== 'not_listed' && CATALOG_FAILURES.includes(value as AgentCatalogFailure)
}

function isSource(value: unknown): value is CatalogSource {
  return value === 'api' || value === 'cli'
}

/** The coordinator's view of a guest answer; anything outside these shapes is refused. */
export function guestCatalogAnswer(value: Record<string, unknown>): GuestCatalogAnswer {
  if (hasExactly(value, ['model_catalog_failure']) && isFailure(value.model_catalog_failure)) {
    return { kind: 'failure', failure: value.model_catalog_failure }
  }
  const read = value.model_catalog
  if (
    hasExactly(value, ['model_catalog']) &&
    read &&
    typeof read === 'object' &&
    !Array.isArray(read)
  ) {
    const answer = read as Record<string, unknown>
    const versionId = answer.version_id
    const version = answer.cli_version
    if (
      hasExactly(answer, ['version_id', 'source', 'cli_version', 'raw']) &&
      typeof versionId === 'string' &&
      VERSION_ID_PATTERN.test(versionId) &&
      isSource(answer.source) &&
      (version === null || (typeof version === 'string' && version.length <= 16))
    ) {
      return {
        kind: 'read',
        read: { versionId, source: answer.source, cliVersion: version, raw: answer.raw },
      }
    }
  }
  throw new Error('invalid_model_catalog')
}

/** One catalogue request: how long the guest may take, and the version to read with. */
export interface CatalogRequest {
  withinMs: number
  method: CatalogMethod
  versionId: string
}

function catalogRequest(request: Record<string, unknown>): CatalogRequest {
  const withinMs = request.within_ms
  const versionId = request.version_id
  if (
    hasExactly(request, ['catalog', 'within_ms', 'method', 'version_id']) &&
    request.catalog === 'read' &&
    (request.method === 'subscription' || request.method === 'api_key') &&
    typeof versionId === 'string' &&
    VERSION_ID_PATTERN.test(versionId) &&
    typeof withinMs === 'number' &&
    Number.isSafeInteger(withinMs) &&
    withinMs >= 0
  ) {
    return {
      withinMs: Math.min(withinMs, CATALOG_READ_MS),
      method: request.method,
      versionId,
    }
  }
  throw new Error('invalid_catalog_request')
}

export interface CatalogServiceOptions {
  provider: StatusProvider
  /** The guest pairing identity: the coordinator is the TLS server on this connection. */
  pairing: ConnectionOptions
  socketPath: string
  reader: GuestCatalogReader
  /** Where an unexpected read failure is recorded before it is answered `unavailable`. */
  log?: EventLog
}

/**
 * Listens on a private Unix socket. Each connection is TLS to the paired coordinator, which asks
 * for one read at a time; a read is abandoned when its time runs out or the connection closes.
 */
export async function serveModelCatalog(options: CatalogServiceOptions): Promise<Server> {
  const { provider, socketPath } = options
  const reads = failureRun(options.log ?? discardLog(), {
    failed: 'guest_catalog_read_retrying',
    recovered: 'guest_catalog_read_recovered',
  })
  await mkdir(dirname(socketPath), { recursive: true, mode: 0o700 })
  await rm(socketPath, { force: true })
  const server = createServer(
    settled(
      async (connection: Socket) => {
        connection.on('error', () => connection.destroy())
        const socket = connect({
          ...options.pairing,
          socket: connection,
          servername: 'bench-coordinator',
        })
        const closed = new AbortController()
        socket.once('close', () => {
          closed.abort()
          connection.destroy()
        })
        await once(socket, 'secureConnect')
        socket.on('error', () => socket.destroy())
        const frames = new Frames(socket)
        await frames.send({ ready: CATALOG_PROTOCOL, provider })
        for (;;) {
          const request = catalogRequest(await frames.read(CATALOG_FRAME_BYTES))
          const answer = await answerRequest(options.reader, request, closed.signal, reads)
          await sendAnswer(frames, answer)
        }
      },
      // A refused peer, a closed connection, a bad request or an unreaped reader ends this
      // connection only.
      (_error, connection) => connection.destroy(),
    ),
  )
  server.maxConnections = MAX_CATALOG_CONNECTIONS
  server.listen(socketPath)
  await once(server, 'listening')
  return server
}

/** An answer too large for the frame is sent as `malformed`, never cut. */
// TODO(#844): an oversized reply is answered `malformed` after its read logged recovery.
async function sendAnswer(frames: Frames, answer: Record<string, unknown>) {
  const bytes = Buffer.byteLength(JSON.stringify(answer))
  if (bytes > CATALOG_FRAME_BYTES - 4) {
    await frames.send({ model_catalog_failure: 'malformed' }, CATALOG_FRAME_BYTES)
    return
  }
  await frames.send(answer, CATALOG_FRAME_BYTES)
}

async function answerRequest(
  reader: GuestCatalogReader,
  request: CatalogRequest,
  closed: AbortSignal,
  reads: CatalogReadRun,
): Promise<Record<string, unknown>> {
  const outcome = await readWithin(reader, request, closed, reads)
  if ('failure' in outcome) {
    return { model_catalog_failure: outcome.failure }
  }
  const { versionId, source, cliVersion, raw } = outcome.read
  // A reader answers only for the version it was asked to read with.
  if (versionId !== request.versionId) {
    return { model_catalog_failure: 'unavailable' }
  }
  return { model_catalog: { version_id: versionId, source, cli_version: cliVersion, raw } }
}

type ReadOutcome = { read: GuestCatalogRead } | { failure: AgentCatalogFailure }
type CatalogReadRun = FailureRun<'guest_catalog_read_retrying', 'guest_catalog_read_recovered'>

/**
 * Answers `timeout` only once the abandoned reader is confirmed reaped; a budget with no room for
 * that starts no read. An unconfirmed reap throws, which closes the connection unanswered.
 */
async function readWithin(
  reader: GuestCatalogReader,
  request: CatalogRequest,
  closed: AbortSignal,
  reads: CatalogReadRun,
): Promise<ReadOutcome> {
  const withinMs = request.withinMs
  if (withinMs <= CATALOG_CLEANUP_MS) {
    return { failure: 'timeout' }
  }
  const deadline = AbortSignal.timeout(withinMs - CATALOG_CLEANUP_MS)
  const signal = AbortSignal.any([closed, deadline])
  try {
    const read = await reader.read(signal, request.versionId, request.method)
    reads.succeeded()
    return { read }
  } catch (error) {
    if (error instanceof ResearchReapPendingError) {
      throw new Error('catalog_reap_unconfirmed', { cause: error })
    }
    closed.throwIfAborted()
    // TODO(#841): a read past the deadline, or an unconfirmed reap above, loses its cause here.
    if (deadline.aborted) {
      return { failure: 'timeout' }
    }
    // A provider's own answer is its code; anything unexpected is kept before it becomes one.
    if (!isProviderAnswer(error)) {
      reads.failed({ error })
    }
    return { failure: error instanceof CatalogReadError ? error.code : 'unavailable' }
  }
}
