import { once } from 'node:events'
import { mkdir } from 'node:fs/promises'
import type { Server } from 'node:net'
import { join } from 'node:path'
import type { Duplex } from 'node:stream'
import type { ProcessingInputV6Dto } from '@invimport/contracts'
import { validate } from '@invimport/contracts'
import type { SessionTurn } from '#/agents/session/session-adapters.ts'
import type { SessionDriverContext } from '#/agents/session/session-runner.ts'
import { ResearchReapPendingError } from '#/research/errors.ts'
import { evidenceRequest } from './evidence-request.ts'
import { Frames, guestEvidenceReplyLimit } from './frames.ts'
import { nativeTurn } from './native-turn.ts'
import type { EvidenceDelivery } from './stage-evidence.ts'
import { workerFailure, workerFrame } from './turn-end.ts'

export interface ToolWorkerOptions {
  provider: 'claude' | 'codex'
  delivery: EvidenceDelivery
  /** Listening for the supervisor's one connection. */
  server: Server
  /** The provider proxy the turn reaches its provider through; closed after the turn. */
  proxy: { close(): unknown }
  sessionsRoot: string
  runNative?: typeof nativeTurn
}

/**
 * The tool worker's whole life: take the supervisor's connection, run its turn, send how it
 * ended, end the connection, then close the provider proxy.
 */
export async function runToolWorker(options: ToolWorkerOptions) {
  const [socket] = (await once(options.server, 'connection')) as [Duplex]
  options.server.close()
  const abort = new AbortController()
  socket.once('close', () => abort.abort())
  try {
    await serveWorkerTurn(socket, (frames) => workerTurn(frames, options, abort.signal))
  } finally {
    options.proxy.close()
  }
}

async function workerTurn(frames: Frames, options: ToolWorkerOptions, signal: AbortSignal) {
  const message = await frames.read()
  validate('ProcessingInputV6', message.manifest)
  const manifest = message.manifest as ProcessingInputV6Dto
  const identity = message.identity as SessionDriverContext['identity']
  if (
    manifest.profile_id !== 'shared-vm-agent/3' ||
    manifest.agent?.provider !== options.provider ||
    manifest.agent.authentication !== 'subscription' ||
    !/^[0-9a-f-]{36}$/.test(identity.lineage)
  ) {
    throw new Error('invalid_tool_worker_route')
  }
  const cwd = join(options.sessionsRoot, identity.lineage)
  await mkdir(cwd, { recursive: true, mode: 0o700 })
  let pending = Promise.resolve()

  const request = (body: Record<string, unknown>) => {
    const result = pending.then(async () => {
      await frames.send({ request: body })
      return frames.read(evidenceRequest(body.mcp) ? guestEvidenceReplyLimit : undefined)
    })
    pending = result.then(
      () => {},
      () => {},
    )
    return result
  }

  await (options.runNative ?? nativeTurn)(
    { manifest, identity, cwd, signal },
    message.opening as SessionTurn,
    request,
    true,
    options.delivery,
  )
}

/**
 * Runs the tool worker's turn on its supervisor's connection, sends the frame for how the turn
 * ended and ends the connection. A pending reap sends nothing, so the supervisor confirms it.
 */
export async function serveWorkerTurn(socket: Duplex, turn: (frames: Frames) => Promise<void>) {
  const frames = new Frames(socket)
  try {
    await turn(frames)
    await frames.send(workerFrame({ outcome: 'done' }))
  } catch (error) {
    if (!(error instanceof ResearchReapPendingError)) {
      await frames.send(workerFailure(error)).catch(() => {})
    }
  } finally {
    socket.end()
  }
}
